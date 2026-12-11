// Alarm service — AlarmService, RuleEngine, AlarmSpecifications, AlarmEventHandler

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};

use chrono::{DateTime, Duration, Utc};
use dashmap::DashMap;
use tinyiothub_core::models::event::AlarmEvent;
use tinyiothub_storage::Db;
use tinyiothub_storage::cache::ThingCache;

use crate::domains::alarm::{
    dto::*,
    notification::{AlarmTransitionKind, NotificationDispatcher},
};
use crate::domains::event::sse_manager::SseConnectionManager;
use crate::domains::event::{aggregates::NotificationChannelType, entities::Event, value_objects::EventType};
use crate::domains::notify::channels::sse_channel::SseMessage;

/// 告警确认的结果：重复确认是幂等的，调用方据此如实回报，
/// 而不是把"已经确认过"变成一次状态机错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcknowledgeOutcome {
    Acknowledged,
    AlreadyAcknowledged,
}

/// 确认告警的 actor。人工确认带 `user_id` 并因此认领告警；
/// AI / API Key 只有标签（`agent:main`、`api_key:xxx`），不占认领位。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcknowledgeActor {
    pub user_id: Option<String>,
    pub label: String,
}

impl AcknowledgeActor {
    pub fn user(user_id: impl Into<String>) -> Self {
        let user_id = user_id.into();
        Self {
            label: user_id.clone(),
            user_id: Some(user_id),
        }
    }

    pub fn system(label: impl Into<String>) -> Self {
        Self {
            user_id: None,
            label: label.into(),
        }
    }
}

/// 认领后的处理时限：按等级固定，不引入配置项。
pub fn acknowledge_sla(level: &AlarmLevel) -> Duration {
    match level {
        AlarmLevel::Critical | AlarmLevel::Error => Duration::minutes(15),
        AlarmLevel::Warning => Duration::hours(1),
        AlarmLevel::Info => Duration::hours(4),
    }
}

/// 报警业务服务
pub struct AlarmService {
    db: Arc<Db>,
    rule_engine: Arc<RuleEngine>,
    event_publisher: Mutex<Option<Arc<crate::shared::ai_adapter::AlarmAiPublisherAdapter>>>,
    device_cache: std::sync::OnceLock<Arc<ThingCache>>,
    /// T4：alarm → ticket 单向端口（Critical/Error 直达工单）。未注入时直达
    /// 路径降级为只建 judgment（仍走 AI 分诊）。
    escalation: Mutex<Option<Arc<dyn crate::domains::ticket::AlarmEscalation>>>,
    /// 状态迁移的 SSE 广播（确认/解决/抑制/超时升级）。未注入时跳过。
    sse: Mutex<Option<Arc<SseConnectionManager>>>,
    /// 状态迁移的渠道通知；与触发通知共用同一个 dispatcher。
    notifier: Mutex<Option<Arc<NotificationDispatcher>>>,
}

impl AlarmService {
    pub fn new(db: Arc<Db>) -> Self {
        let rule_engine = Arc::new(RuleEngine::new(db.clone()));
        Self {
            db,
            rule_engine,
            event_publisher: Mutex::new(None),
            device_cache: std::sync::OnceLock::new(),
            escalation: Mutex::new(None),
            sse: Mutex::new(None),
            notifier: Mutex::new(None),
        }
    }

    pub fn set_event_publisher(&self, publisher: Arc<crate::shared::ai_adapter::AlarmAiPublisherAdapter>) {
        *self.event_publisher.lock().unwrap() = Some(publisher);
    }

    pub fn set_escalation(&self, escalation: Arc<dyn crate::domains::ticket::AlarmEscalation>) {
        *self.escalation.lock().unwrap() = Some(escalation);
    }

    /// 状态迁移广播句柄（③）。未注入时状态变化仍落库，只是不推送。
    pub fn set_sse_manager(&self, sse: Arc<SseConnectionManager>) {
        *self.sse.lock().unwrap() = Some(sse);
    }

    /// 状态迁移通知 dispatcher（③）。与触发通知共用同一实例。
    pub fn set_notification_dispatcher(&self, notifier: Arc<NotificationDispatcher>) {
        *self.notifier.lock().unwrap() = Some(notifier);
    }

    pub fn set_device_cache(&self, dc: Arc<ThingCache>) {
        let _ = self.device_cache.set(dc);
    }

    /// 发布 AlarmCreated 到 AI 总线（investigation dispatch 的触发信号）。
    /// workspace_id 由调用方解析（含 thing 回填），保证下游 dispatch/dedup
    /// 与 judgment 行同 workspace。condition_desc 随事件携带——调查指令直接
    /// 拿到规则条件，AI 不用猜阈值（2026-09-16 实测三个 run 因缺阈值全
    /// no_action_needed）。
    fn publish_alarm_created(&self, alarm: &Alarm, workspace_id: &str, condition_desc: Option<String>) {
        let severity = match alarm.alarm_level {
            AlarmLevel::Critical => "critical",
            AlarmLevel::Error => "error",
            AlarmLevel::Warning => "warning",
            AlarmLevel::Info => "info",
        };
        let ai_alarm = AlarmEvent {
            id: alarm.id.clone(),
            workspace_id: workspace_id.to_string(),
            thing_id: alarm.thing_id.clone(),
            alarm_type: format!("{}", alarm.alarm_type),
            severity: severity.to_string(),
            message: alarm.message.clone(),
            rule_id: alarm.rule_id.clone(),
            condition_desc,
            resolved: matches!(alarm.status, AlarmStatus::Resolved),
            created_at: alarm.alarm_time,
        };
        if let Some(ref publisher) = *self.event_publisher.lock().unwrap() {
            publisher.publish_alarm_created(ai_alarm);
        } else {
            // 启动竞态可观测化：驱动连接触发的早期报警会赶在 AI 总线接线前
            // 到达（2026-09-16 实测：报警比 Orchestrator 就绪早 9ms，事件
            // 静默丢失 → judgment 永久 investigating）。
            tracing::warn!(alarm_id = %ai_alarm.id, thing_id = %ai_alarm.thing_id,
                "AlarmCreated dropped: AI event publisher not wired yet (boot race)");
        }
    }

    /// 装载报警规则的条件描述（调查指令用）；规则缺失/查询失败 → None，
    /// 不阻断发布。
    async fn load_condition_desc(&self, alarm: &Alarm) -> Option<String> {
        let rule_id = alarm.rule_id.as_deref()?;
        match self.db.find_alarm_rule_by_id(rule_id).await {
            Ok(Some(rule)) => Some(describe_condition(&rule.condition)),
            Ok(None) => None,
            Err(e) => {
                tracing::warn!(rule_id, error = %e, "rule condition load failed");
                None
            }
        }
    }

    /// 解析报警所属 workspace：优先报警自带；缺失时从 thing 行回填（历史
    /// 规则/报警缺 workspace_id 的兼容路径——2026-09-16 实测：老库规则
    /// workspace_id 全 NULL，处置流曾因此整体静默空转）。
    async fn resolve_workspace(&self, alarm: &Alarm) -> Option<String> {
        if let Some(ws) = &alarm.workspace_id {
            return Some(ws.clone());
        }
        match self.db.find_thing_row_by_id(&alarm.thing_id).await {
            Ok(Some(thing)) => match thing.workspace_id {
                Some(ws) => Some(ws),
                None => {
                    tracing::warn!(alarm_id = %alarm.id, thing_id = %alarm.thing_id, "alarm and thing both lack workspace_id");
                    None
                }
            },
            Ok(None) => {
                tracing::warn!(alarm_id = %alarm.id, thing_id = %alarm.thing_id, "alarm lacks workspace_id and thing not found");
                None
            }
            Err(e) => {
                tracing::warn!(alarm_id = %alarm.id, thing_id = %alarm.thing_id, error = %e, "workspace fallback lookup failed");
                None
            }
        }
    }

    /// 启动恢复（boot race 兜底）：AI 子系统接线前创建的报警，其
    /// AlarmCreated 会被静默丢弃（publisher 未接线），judgment 永久卡在
    /// investigating。AI 就绪后对 investigating 且无 run 挂接的判断重发
    /// AlarmCreated——subscriber 按 thing+rule 匹配既有 judgment 不重复
    /// 建行；重启后 O11 dedup 内存为空，不会误拦。
    pub async fn redispatch_pending_investigations(&self, workspace_id: &str) {
        let pending = match self
            .db
            .list_judgments_feed(
                workspace_id,
                Some(&[tinyiothub_storage::judgment::JudgmentStatus::Investigating]),
                None,
                50,
            )
            .await
        {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(workspace_id, error = %e, "pending investigation scan failed");
                return;
            }
        };
        for j in pending.into_iter().filter(|j| j.run_id.is_none()) {
            self.redispatch_judgment_investigation(&j).await;
        }
    }

    /// 单判断重派调查（X5 dismissed 重浮复用 boot race 同机制）：对指定
    /// investigating 判断重发 AlarmCreated——subscriber 按 thing+rule 匹配
    /// 既有 judgment 不重复建行；原报警的 O11 dedup 窗口早已过期（3 天级）。
    pub async fn redispatch_judgment_investigation(&self, judgment: &tinyiothub_storage::judgment::Judgment) {
        let Some(alarm_id) = judgment.alarm_id.clone() else {
            tracing::warn!(judgment_id = %judgment.id, "redispatch skipped: judgment lacks alarm context");
            return;
        };
        match self.get_alarm_by_id(&alarm_id, None).await {
            Ok(Some(alarm)) => {
                if let Some(ws) = self.resolve_workspace(&alarm).await {
                    tracing::info!(judgment_id = %judgment.id, alarm_id, "redispatching alarm investigation");
                    let condition_desc = self.load_condition_desc(&alarm).await;
                    self.publish_alarm_created(&alarm, &ws, condition_desc);
                }
            }
            Ok(None) => {
                tracing::warn!(judgment_id = %judgment.id, alarm_id, "alarm row missing for redispatch");
            }
            Err(e) => {
                tracing::warn!(judgment_id = %judgment.id, error = %e, "redispatch alarm load failed");
            }
        }
    }

    /// T3/T7：报警进入 AI 处置流（取代原 wake_heartbeat 的心跳唤醒）。
    ///
    /// 判定序（eng-review 2026-09-14 锁定）：
    ///   1. kill switch（fail-closed，T-2）：关闭或配置读失败 → 人工路径 +
    ///      审计日志（ai_triage_skipped，T-11/L5）。
    ///   2. 严重级切分（F-B）：Critical/Error 先直达工单——先于预算/防抖
    ///      （工单风暴由 tickets_active_dedup 折叠兜底，不由这两道闸代劳）。
    ///   3. 预算闸（T8，fail-closed T-11）：超日预算或计数查询失败 → judgment
    ///      落 budget_skipped 标记（不开票不计额度），报警保持 Active。
    ///   4. flapping 防抖（T-9/L3）：仅当同 thing+rule 有 investigating 判断
    ///      时跳过——「正在查就别重查」；等审批/执行中不防抖。
    ///   5. judgment 落库（triage_mode 创建时快照，T-20/S4）→ AlarmCreated
    ///      发布 → callbacks 直达 thing-agent dispatch。
    ///
    /// 失败方向约定：闸门（kill switch/预算）fail toward 人工路径（安全）；
    /// 防抖查询失败 fail toward 继续调查（只费额度不漏报警）。
    async fn enter_disposition(&self, alarm: &Alarm) {
        // workspace 无法解析 = 放弃分诊（resolve_workspace 内部已按场景 warn；
        // 此前这里静默 return，处置流整体空转——2026-09-16 实测 17 报警 0 判断）。
        let Some(workspace_id) = self.resolve_workspace(alarm).await else {
            return;
        };
        // 回填后归一化：下游（严重级直达工单/事件发布）统一看到带 workspace
        // 的报警——此前 escalation 拿到原始 None 直接拒绝，Critical 报警
        // 既无调查也无工单（2026-09-16 日志实证）。
        let alarm_owned;
        let alarm = if alarm.workspace_id.is_some() {
            alarm
        } else {
            alarm_owned = Alarm {
                workspace_id: Some(workspace_id.clone()),
                ..alarm.clone()
            };
            &alarm_owned
        };

        // 1. kill switch（fail-closed + 审计）
        let triage_mode = match self.db.load_heartbeat_config(&workspace_id).await {
            Ok(Some(config)) if !config.ai_triage_enabled => {
                tracing::info!(workspace_id, alarm_id = %alarm.id, "AI triage disabled by kill switch, alarm stays on manual path");
                self.audit_triage_skip(&workspace_id, alarm, "kill_switch_off").await;
                return;
            }
            Ok(Some(config)) => config.triage_mode.clone(),
            Ok(None) => "annotate".to_string(), // 未配置 = 影子期保守默认
            Err(e) => {
                tracing::error!(workspace_id, alarm_id = %alarm.id, error = %e, "read heartbeat config failed — fail-closed to manual path");
                self.audit_triage_skip(&workspace_id, alarm, "config_read_failed").await;
                return;
            }
        };

        // 2. 严重级切分（F-B）：Critical/Error 直达工单，先于预算/防抖。
        let is_severe = matches!(alarm.alarm_level, AlarmLevel::Critical | AlarmLevel::Error);
        let ticket_id = if is_severe {
            let sink = self.escalation.lock().unwrap().clone();
            match sink {
                Some(s) => s.escalate_alarm(alarm).await,
                None => {
                    tracing::error!(alarm_id = %alarm.id, "no escalation sink wired — severe alarm has NO ticket path");
                    None
                }
            }
        } else {
            None
        };

        // 3. 预算闸（fail-closed：计数查询失败视同超预算——DB 抖动与报警风暴
        // 正相关，正是预算闸存在的场景，T-11/L5）
        const DAILY_JUDGMENT_BUDGET: i64 = 100;
        let over_budget = match self.db.count_judgments_today(&workspace_id).await {
            Ok(n) => n >= DAILY_JUDGMENT_BUDGET,
            Err(e) => {
                tracing::error!(workspace_id, error = %e, "budget check failed — fail-closed (treat as over budget)");
                true
            }
        };
        if over_budget {
            tracing::warn!(workspace_id, alarm_id = %alarm.id, "daily judgment budget exhausted, alarm stays on manual path");
            if let Ok(jid) = self
                .db
                .insert_judgment(
                    &workspace_id,
                    Some(&alarm.id),
                    None,
                    Some(&alarm.thing_id),
                    &triage_mode,
                )
                .await
            {
                let _ = self
                    .db
                    .fail_judgment(
                        &jid,
                        tinyiothub_storage::judgment::JudgmentStatus::BudgetSkipped,
                        "超日预算，未调查",
                    )
                    .await;
            }
            return;
        }

        // 4. flapping 防抖（T-9/L3：只对 investigating——正在查就别重查）
        match self
            .db
            .find_investigating_judgment_by_thing_rule(&workspace_id, &alarm.thing_id, alarm.rule_id.as_deref())
            .await
        {
            Ok(Some(existing)) => {
                tracing::debug!(
                    alarm_id = %alarm.id,
                    judgment_id = %existing.id,
                    "investigating judgment exists for thing+rule, skipping duplicate investigation"
                );
                return;
            }
            Ok(None) => {}
            Err(e) => {
                // 防抖是省额度机制，失败方向 = 继续调查（宁可多查不漏查）
                tracing::warn!(alarm_id = %alarm.id, error = %e, "judgment dedup check failed, proceeding");
            }
        }

        // 5. judgment 落库（triage_mode 快照）+ 严重级关联工单
        match self
            .db
            .insert_judgment(
                &workspace_id,
                Some(&alarm.id),
                None,
                Some(&alarm.thing_id),
                &triage_mode,
            )
            .await
        {
            Ok(judgment_id) => {
                if let Some(tid) = ticket_id
                    && let Err(e) = self.db.link_judgment_ticket(&judgment_id, tid).await
                {
                    tracing::warn!(judgment_id, ticket_id = tid, error = %e, "link judgment ticket failed");
                }
            }
            Err(e) => tracing::error!(alarm_id = %alarm.id, error = %e, "insert judgment failed"),
        }

        // 发布给 AI 总线 → callbacks 直达 thing-agent dispatch（调查）；
        // 规则条件随事件携带（调查指令直接引用，AI 不猜阈值）
        let condition_desc = self.load_condition_desc(alarm).await;
        self.publish_alarm_created(alarm, &workspace_id, condition_desc);
    }

    /// 审计：kill switch / fail-closed 跳过的报警（T-11/L5——「哪些报警没被
    /// 分诊」必须事后可查）。
    async fn audit_triage_skip(&self, workspace_id: &str, alarm: &Alarm, reason: &str) {
        let entry = tinyiothub_storage::audit_log::AuditLogEntry::new("ai_triage_skipped".to_string(), None)
            .with_event_id(alarm.id.clone())
            .with_event_type("alarm".to_string());
        let entry = tinyiothub_storage::audit_log::AuditLogEntry {
            details: Some(format!(
                "workspace={} thing={} rule={:?} level={} reason={}",
                workspace_id,
                alarm.thing_id,
                alarm.rule_id,
                alarm.alarm_level.as_str(),
                reason
            )),
            ..entry
        };
        if let Err(e) = self.db.insert_audit_log(&entry).await {
            tracing::warn!(alarm_id = %alarm.id, error = %e, "triage-skip audit log write failed");
        }
    }

    pub async fn create_alarm(&self, mut alarm: Alarm) -> AlarmResult<Alarm> {
        if alarm.workspace_id.is_none() {
            alarm.workspace_id = self.resolve_workspace(&alarm).await;
        }
        self.db.insert_alarm(&alarm).await?;
        self.enter_disposition(&alarm).await;
        Ok(alarm)
    }

    pub async fn get_alarm_by_id(&self, id: &str, workspace_id: Option<&str>) -> AlarmResult<Option<Alarm>> {
        let direct = self.db.find_alarm_by_id(id, workspace_id).await?;
        if direct.is_some() || workspace_id.is_none() {
            return Ok(direct);
        }
        // Legacy rows created before workspace_id was persisted: resolve the
        // workspace from the owning thing, then enforce the same scope.
        let Some(alarm) = self.db.find_alarm_by_id(id, None).await? else {
            return Ok(None);
        };
        if self.resolve_workspace(&alarm).await.as_deref() == workspace_id {
            Ok(Some(alarm))
        } else {
            Ok(None)
        }
    }

    /// 确认告警。人工确认即认领（`assignee_id` + 处理时限）；AI / API Key
    /// 确认只标记已知晓，不占认领位，时限仍照走——没人接手就会超时升级。
    pub async fn acknowledge_alarm(
        &self,
        alarm_id: &str,
        actor: AcknowledgeActor,
        workspace_id: &str,
        note: Option<String>,
    ) -> AlarmResult<AcknowledgeOutcome> {
        let mut alarm = self.find_scoped_alarm(alarm_id, workspace_id).await?;
        let now = Utc::now();

        match alarm.status {
            AlarmStatus::Acknowledged => {
                // 已确认且无人认领时，人工确认把这次确认升级为认领。
                let Some(user_id) = actor.user_id.clone().filter(|_| alarm.acknowledged_actor.is_some()) else {
                    return Ok(AcknowledgeOutcome::AlreadyAcknowledged);
                };
                let note = note.or_else(|| alarm.acknowledgement.as_ref().and_then(|ack| ack.note.clone()));
                alarm.acknowledgement = Some(Acknowledgement::new(user_id.clone(), note));
                alarm.acknowledged_actor = None;
                alarm.assignee_id = Some(user_id);
                alarm.ack_deadline_at = Some(now + acknowledge_sla(&alarm.alarm_level));
                self.db.update_alarm(&alarm).await?;
                self.notify_transition(&alarm, AlarmTransitionKind::Claimed, &actor.label)
                    .await;
                return Ok(AcknowledgeOutcome::Acknowledged);
            }
            AlarmStatus::Active => {}
            _ => {
                return Err(AlarmError::InvalidStatusTransition {
                    from: alarm.status.as_str().to_string(),
                    to: AlarmStatus::Acknowledged.as_str().to_string(),
                });
            }
        }

        alarm.acknowledgement = Some(Acknowledgement::new(actor.label.clone(), note));
        alarm.assignee_id = actor.user_id.clone();
        alarm.acknowledged_actor = actor.user_id.is_none().then(|| actor.label.clone());
        alarm.ack_deadline_at = Some(now + acknowledge_sla(&alarm.alarm_level));
        alarm.escalated_at = None;
        self.db.update_alarm(&alarm).await?;
        self.notify_transition(&alarm, AlarmTransitionKind::Acknowledged, &actor.label)
            .await;
        Ok(AcknowledgeOutcome::Acknowledged)
    }

    /// 已确认但超过处理时限的告警：标记升级、开票、通知。只升级一次。
    /// 由组合层的巡检循环周期调用；返回本次升级的条数。
    pub async fn escalate_breached_acknowledgements(&self) -> usize {
        let now = Utc::now();
        let breaches = match self.db.find_ack_deadline_breaches(now, 100).await {
            Ok(rows) => rows,
            Err(e) => {
                tracing::error!(error = %e, "load acknowledge deadline breaches failed");
                return 0;
            }
        };

        let mut escalated = 0;
        for mut alarm in breaches {
            alarm.escalated_at = Some(now);
            if let Err(e) = self.db.update_alarm(&alarm).await {
                tracing::warn!(alarm_id = %alarm.id, error = %e, "mark alarm escalated failed");
                continue;
            }

            let sink = self.escalation.lock().unwrap().clone();
            if let Some(sink) = sink
                && sink.escalate_alarm(&alarm).await.is_none()
            {
                tracing::warn!(alarm_id = %alarm.id, "escalating acknowledged alarm produced no ticket");
            }

            self.notify_transition(&alarm, AlarmTransitionKind::Escalated, "ack_sla")
                .await;
            escalated += 1;
        }

        if escalated > 0 {
            tracing::info!(escalated, "acknowledge SLA breaches escalated");
        }
        escalated
    }

    /// 状态迁移的两条出口：SSE 实时推送（真实）+ 规则渠道（与触发同一套）。
    async fn notify_transition(&self, alarm: &Alarm, kind: AlarmTransitionKind, actor: &str) {
        let Some(workspace_id) = alarm.workspace_id.clone() else {
            return;
        };

        let sse = self.sse.lock().unwrap().clone();
        if let Some(sse) = sse {
            let message = SseMessage::new(
                format!("alarm_{}", kind.as_str()),
                serde_json::json!({
                    "workspaceId": workspace_id,
                    "alarmId": alarm.id,
                    "thingId": alarm.thing_id,
                    "level": alarm.alarm_level.as_str(),
                    "status": alarm.status.as_str(),
                    "transition": kind.as_str(),
                    "actor": actor,
                }),
            );
            sse.broadcast_message(message).await;
        }

        let notifier = self.notifier.lock().unwrap().clone();
        let Some(notifier) = notifier else {
            return;
        };
        let rule = match &alarm.rule_id {
            Some(rule_id) => self.db.find_alarm_rule_by_id(rule_id).await.ok().flatten(),
            None => None,
        };
        notifier
            .dispatch_transition(alarm, rule.as_ref(), &workspace_id, kind, actor)
            .await;
    }

    /// Workspace-scoped alarm lookup for the lifecycle writers. Reads already
    /// resolve legacy rows (workspace_id NULL) through the owning thing; writes
    /// must use the same rule, otherwise an alarm is listed but cannot be
    /// transitioned.
    async fn find_scoped_alarm(&self, alarm_id: &str, workspace_id: &str) -> AlarmResult<Alarm> {
        self.get_alarm_by_id(alarm_id, Some(workspace_id))
            .await?
            .ok_or_else(|| AlarmError::NotFound(alarm_id.to_string()))
    }

    pub async fn resolve_alarm(
        &self,
        alarm_id: &str,
        user_id: String,
        workspace_id: &str,
        resolution_type: ResolutionType,
        note: Option<String>,
    ) -> AlarmResult<()> {
        let mut alarm = self.find_scoped_alarm(alarm_id, workspace_id).await?;

        if !AlarmSpecifications::can_resolve(&alarm) {
            return Err(AlarmError::InvalidStatusTransition {
                from: alarm.status.as_str().to_string(),
                to: AlarmStatus::Resolved.as_str().to_string(),
            });
        }

        let actor = user_id.clone();
        alarm.resolve(user_id, resolution_type, note)?;
        self.db.update_alarm(&alarm).await?;
        self.notify_transition(&alarm, AlarmTransitionKind::Resolved, &actor)
            .await;
        Ok(())
    }

    /// 抑制报警（AI 判噪声的终态；仅 Active → Suppressed）。
    /// 无人工 actor——suppress 的调用方是 judgment subscriber（T5）。
    pub async fn suppress_alarm(&self, alarm_id: &str, workspace_id: &str) -> AlarmResult<()> {
        let mut alarm = self.find_scoped_alarm(alarm_id, workspace_id).await?;

        if alarm.status != AlarmStatus::Active {
            return Err(AlarmError::InvalidStatusTransition {
                from: alarm.status.as_str().to_string(),
                to: AlarmStatus::Suppressed.as_str().to_string(),
            });
        }

        alarm.suppress()?;
        self.db.update_alarm(&alarm).await?;
        self.notify_transition(&alarm, AlarmTransitionKind::Suppressed, "ai_judgment")
            .await;
        Ok(())
    }

    /// 解除抑制（F-C/T-17：✕ 反馈「判错了」的恢复路径；仅 Suppressed → Active）。
    /// 调用方：judgment feedback handler（误判噪声的人工纠正）。
    pub async fn unsuppress_alarm(&self, alarm_id: &str, workspace_id: &str) -> AlarmResult<()> {
        let mut alarm = self.find_scoped_alarm(alarm_id, workspace_id).await?;

        if alarm.status != AlarmStatus::Suppressed {
            return Err(AlarmError::InvalidStatusTransition {
                from: alarm.status.as_str().to_string(),
                to: AlarmStatus::Active.as_str().to_string(),
            });
        }

        alarm.unsuppress()?;
        self.db.update_alarm(&alarm).await?;
        self.notify_transition(&alarm, AlarmTransitionKind::Unsuppressed, "judgment_feedback")
            .await;
        Ok(())
    }

    pub async fn batch_acknowledge(
        &self,
        alarm_ids: Vec<String>,
        user_id: String,
        workspace_id: &str,
    ) -> AlarmResult<usize> {
        let mut count = 0;
        for alarm_id in alarm_ids {
            if self
                .acknowledge_alarm(&alarm_id, AcknowledgeActor::user(user_id.clone()), workspace_id, None)
                .await
                .is_ok()
            {
                count += 1;
            }
        }
        Ok(count)
    }

    pub async fn batch_resolve(
        &self,
        alarm_ids: Vec<String>,
        user_id: String,
        workspace_id: &str,
        resolution_type: ResolutionType,
    ) -> AlarmResult<usize> {
        let mut count = 0;
        for alarm_id in alarm_ids {
            if let Ok(()) = self
                .resolve_alarm(&alarm_id, user_id.clone(), workspace_id, resolution_type, None)
                .await
            {
                count += 1;
            }
        }
        Ok(count)
    }

    pub async fn get_active_alarms(&self, thing_id: Option<&str>) -> AlarmResult<Vec<Alarm>> {
        self.db.list_active_alarms(thing_id).await.map_err(AlarmError::from)
    }

    pub async fn get_alarm_history(&self, criteria: AlarmQueryCriteria) -> AlarmResult<Vec<Alarm>> {
        self.db
            .find_alarms_by_criteria(&criteria)
            .await
            .map_err(AlarmError::from)
    }

    pub async fn count_alarms(&self, criteria: AlarmQueryCriteria) -> AlarmResult<u64> {
        self.db
            .count_alarms_by_criteria(&criteria)
            .await
            .map_err(AlarmError::from)
    }

    pub async fn get_alarm_statistics(
        &self,
        time_range: TimeRange,
        workspace_id: &str,
    ) -> AlarmResult<AlarmStatistics> {
        let criteria = AlarmQueryCriteria {
            time_range: Some(time_range),
            workspace_id: Some(workspace_id.to_string()),
            ..Default::default()
        };

        let base_criteria = criteria.clone();
        let total_count = self.db.count_alarms_by_criteria(&base_criteria).await?;

        let active_criteria = AlarmQueryCriteria {
            statuses: Some(vec![AlarmStatus::Active]),
            ..base_criteria.clone()
        };
        let active_count = self.db.count_alarms_by_criteria(&active_criteria).await?;

        let acknowledged_criteria = AlarmQueryCriteria {
            statuses: Some(vec![AlarmStatus::Acknowledged]),
            ..base_criteria.clone()
        };
        let acknowledged_count = self.db.count_alarms_by_criteria(&acknowledged_criteria).await?;

        let resolved_criteria = AlarmQueryCriteria {
            statuses: Some(vec![AlarmStatus::Resolved]),
            ..base_criteria
        };
        let resolved_count = self.db.count_alarms_by_criteria(&resolved_criteria).await?;

        Ok(AlarmStatistics {
            total_count,
            active_count,
            acknowledged_count,
            resolved_count,
        })
    }

    pub async fn auto_resolve_alarm(&self, alarm_id: &str, workspace_id: &str) -> AlarmResult<()> {
        let count = self
            .db
            .batch_update_alarm_status(&[alarm_id.to_string()], AlarmStatus::Resolved, workspace_id)
            .await?;
        if count > 0 {
            tracing::info!(alarm_id = %alarm_id, "alarm_auto_resolved");
        }
        Ok(())
    }

    // 规则管理方法

    pub async fn create_rule(&self, rule: AlarmRule) -> AlarmResult<AlarmRule> {
        AlarmSpecifications::is_valid_rule(&rule).map_err(AlarmError::InvalidRuleConfig)?;
        self.db.create_alarm_rule(&rule).await?;
        Ok(rule)
    }

    pub async fn get_rule_by_id(&self, id: &str) -> AlarmResult<Option<AlarmRule>> {
        self.db.find_alarm_rule_by_id(id).await.map_err(AlarmError::from)
    }

    pub async fn get_all_rules(&self, workspace_id: &str) -> AlarmResult<Vec<AlarmRule>> {
        self.db
            .find_enabled_alarm_rules(Some(workspace_id))
            .await
            .map_err(AlarmError::from)
    }

    pub async fn get_rules_by_thing(&self, thing_id: &str, workspace_id: &str) -> AlarmResult<Vec<AlarmRule>> {
        self.db
            .find_alarm_rules_by_thing(thing_id, Some(workspace_id))
            .await
            .map_err(AlarmError::from)
    }

    pub async fn update_rule(&self, rule: AlarmRule, workspace_id: Option<&str>) -> AlarmResult<()> {
        AlarmSpecifications::is_valid_rule(&rule).map_err(AlarmError::InvalidRuleConfig)?;
        self.db
            .update_alarm_rule(&rule, workspace_id)
            .await
            .map_err(AlarmError::from)
    }

    pub async fn delete_rule(&self, id: &str, workspace_id: Option<&str>) -> AlarmResult<()> {
        self.db
            .delete_alarm_rule(id, workspace_id)
            .await
            .map_err(AlarmError::from)
    }

    pub async fn set_rule_enabled(&self, id: &str, enabled: bool, workspace_id: Option<&str>) -> AlarmResult<()> {
        self.db
            .set_alarm_rule_enabled(id, enabled, workspace_id)
            .await
            .map_err(AlarmError::from)
    }

    pub fn rule_engine(&self) -> Arc<RuleEngine> {
        self.rule_engine.clone()
    }

    /// Called after a thing event is persisted. Check all alarm rules with
    /// `rule_type='event'` that match this thing/workspace and trigger alarms
    /// when the event name and level satisfy the configured condition.
    ///
    /// Returns the list of created alarm IDs.
    pub async fn check_event_alarms(
        &self,
        workspace_id: &str,
        thing_id: &str,
        event_name: &str,
        event_level: &tinyiothub_core::models::event::EventLevel,
        event_data: &serde_json::Value,
    ) -> AlarmResult<Vec<String>> {
        use super::event_matcher::EventAlarmCondition;

        // 1. Query thing_alarm_rules WHERE workspace_id=? AND rule_type='event'
        //    AND (thing_id=? OR thing_id IS NULL)
        let rules = self.db.find_event_alarm_rules(workspace_id, Some(thing_id)).await?;

        if rules.is_empty() {
            return Ok(Vec::new());
        }

        let mut triggered_ids = Vec::new();

        // 2. For each rule, deserialize condition_config → EventAlarmCondition
        for rule_row in &rules {
            let condition: EventAlarmCondition = match serde_json::from_str(&rule_row.condition_config) {
                Ok(c) => c,
                Err(e) => {
                    tracing::warn!(
                        rule_id = %rule_row.id,
                        condition_config = %rule_row.condition_config,
                        error = %e,
                        "Failed to parse event alarm condition"
                    );
                    continue;
                }
            };

            // 3. If matches(event_name, event_level) → trigger alarm
            if !condition.matches(event_name, event_level) {
                continue;
            }

            let alarm_level = AlarmLevel::parse_str(&rule_row.alarm_level).unwrap_or(AlarmLevel::Warning);

            let message = format!(
                "[{}] Event '{}' at level {}: {}",
                rule_row.rule_name, event_name, event_level, event_data
            );

            let alarm = Alarm::new(
                thing_id.to_string(),
                None, // property_id: not applicable for event rules
                Some(rule_row.id.clone()),
                AlarmType::Custom {
                    name: format!("event_{}", event_name),
                },
                alarm_level,
                message,
                Some(format!("{}", event_level)),
                Some(condition.min_level.clone()),
                rule_row.workspace_id.clone(),
            );

            match self.create_alarm(alarm).await {
                Ok(a) => {
                    tracing::info!(
                        alarm_id = %a.id,
                        thing_id = %thing_id,
                        rule_id = %rule_row.id,
                        event_name = %event_name,
                        level = %event_level,
                        "event_alarm_triggered"
                    );
                    triggered_ids.push(a.id);
                }
                Err(e) => {
                    tracing::error!(
                        rule_id = %rule_row.id,
                        thing_id = %thing_id,
                        error = %e,
                        "Failed to create event alarm"
                    );
                }
            }
        }

        Ok(triggered_ids)
    }
}

/// 报警统计
#[derive(Debug, Clone)]
pub struct AlarmStatistics {
    pub total_count: u64,
    pub active_count: u64,
    pub acknowledged_count: u64,
    pub resolved_count: u64,
}

// ============================================================================
// Rule Engine
// ============================================================================

/// 规则引擎
pub struct RuleEngine {
    db: Arc<Db>,
    throttle: DashMap<(String, String), Instant>,
    /// Tracks the first time a Duration condition started being true.
    /// Key: (thing_id, rule_id), Value: first_seen_instant.
    duration_first_seen: DashMap<(String, String), Instant>,
    /// Tracks the first time a rule's trigger condition became true (for trigger debounce).
    /// Key: (thing_id, rule_id), Value: first_seen_instant.
    trigger_debounce_start: DashMap<(String, String), Instant>,
    /// Tracks the first time a rule's recovery condition became true (for recovery debounce).
    /// Key: (thing_id, rule_id), Value: first_seen_instant.
    recovery_debounce_start: DashMap<(String, String), Instant>,
}

impl RuleEngine {
    pub fn new(db: Arc<Db>) -> Self {
        Self {
            db,
            throttle: DashMap::new(),
            duration_first_seen: DashMap::new(),
            trigger_debounce_start: DashMap::new(),
            recovery_debounce_start: DashMap::new(),
        }
    }

    pub async fn evaluate_event(&self, event: &Event) -> AlarmResult<EvaluationResult> {
        if !matches!(event.event_type(), EventType::Device(_)) {
            return Ok(EvaluationResult::default());
        }

        // Prevent unbounded growth: remove stale tracking entries older than 24h.
        let day = std::time::Duration::from_secs(86400);
        self.duration_first_seen.retain(|_, v| v.elapsed() < day);
        self.trigger_debounce_start.retain(|_, v| v.elapsed() < day);
        self.recovery_debounce_start.retain(|_, v| v.elapsed() < day);

        let thing_id = event.source().thing_id().unwrap_or_else(|| event.source().source_id());
        let property_id = event.content().metadata().get("property_id").and_then(|v| v.as_str());

        let rules = self.load_relevant_rules(thing_id, property_id).await?;

        let mut triggers = Vec::new();
        let mut non_triggered_rule_ids = Vec::new();
        let mut pending_trigger_rule_ids = Vec::new();

        for rule in rules {
            if !rule.is_enabled {
                continue;
            }

            // Skip rules that target a specific property when the event is for a
            // different property. Rules with property_id = None are device-level
            // catch-all rules that apply to all properties.
            if let Some(ref rule_prop_id) = rule.property_id
                && let Some(event_prop_id) = property_id
                && rule_prop_id != event_prop_id
            {
                continue;
            }

            let debounce_key = (thing_id.to_string(), rule.id.clone());
            let context = EvaluationContext::from_event(event);

            // Evaluate whether the alarm condition is currently met
            let condition_met = self.check_condition(&rule.condition, &context, thing_id, &rule.id)?;

            // --- Trigger debounce ---
            let trigger_duration = rule.notification_config.trigger_duration_secs;

            if condition_met {
                // Condition is TRUE: clear recovery tracking, check trigger debounce
                self.recovery_debounce_start.remove(&debounce_key);

                if let Some(dur) = trigger_duration {
                    if dur.as_secs() == 0 {
                        // Zero duration = immediate trigger
                        self.trigger_debounce_start.remove(&debounce_key);
                    } else {
                        let now = Instant::now();
                        // Read the guard into an owned value and drop it BEFORE any
                        // mutation of the same DashMap — holding a `.get()` shard
                        // guard across `remove`/`insert` on the same map deadlocks.
                        let existing_elapsed = self
                            .trigger_debounce_start
                            .get(&debounce_key)
                            .map(|first_seen| first_seen.elapsed());
                        match existing_elapsed {
                            Some(elapsed) => {
                                if elapsed < dur {
                                    // Still within debounce window — pending
                                    pending_trigger_rule_ids.push(rule.id.clone());
                                    continue;
                                }
                                // Debounce duration elapsed — trigger now
                                self.trigger_debounce_start.remove(&debounce_key);
                            }
                            None => {
                                // First time seeing this trigger — start debounce timer
                                self.trigger_debounce_start.insert(debounce_key.clone(), now);
                                pending_trigger_rule_ids.push(rule.id.clone());
                                continue;
                            }
                        }
                    }
                }

                // Throttle check (prevent oscillation storms)
                let suppress_duration = rule
                    .notification_config
                    .suppress_duration
                    .unwrap_or(std::time::Duration::from_secs(60));
                let throttle_key = debounce_key.clone();

                self.throttle
                    .retain(|_, instant| instant.elapsed() < std::time::Duration::from_secs(300));

                // Read the guard into an owned bool and drop it before `insert`
                // on the same DashMap to avoid a same-shard read+write deadlock.
                let throttled = self
                    .throttle
                    .get(&throttle_key)
                    .map(|last| last.elapsed() < suppress_duration)
                    .unwrap_or(false);
                if throttled {
                    // 节流 ≠ 未触发：条件仍满足，只是抑制重复告警。误标
                    // non_triggered 会被 auto-resolve 当成「已恢复」——实测
                    // （2026-09-16）：温度持续超限时每 60s 一条新报警、3s 后
                    // 被节流路径误恢复。
                    pending_trigger_rule_ids.push(rule.id.clone());
                    continue;
                }
                self.throttle.insert(throttle_key, Instant::now());

                // Condition met, debounce elapsed, not throttled → trigger alarm
                if let Some(trigger) = self.evaluate_rule(&rule, event).await? {
                    triggers.push(trigger);
                } else {
                    non_triggered_rule_ids.push(rule.id.clone());
                }
            } else {
                // Condition is FALSE: clear trigger tracking, check recovery
                self.trigger_debounce_start.remove(&debounce_key);

                let recovery_met = self.check_recovery(&rule.condition, &context);

                if recovery_met {
                    let recovery_duration = rule.notification_config.recovery_duration_secs;

                    if let Some(dur) = recovery_duration {
                        if dur.as_secs() == 0 {
                            self.recovery_debounce_start.remove(&debounce_key);
                        } else {
                            let now = Instant::now();
                            // Drop the `.get()` guard before mutating the same
                            // DashMap to avoid a same-shard read+write deadlock.
                            let existing_elapsed = self
                                .recovery_debounce_start
                                .get(&debounce_key)
                                .map(|first_seen| first_seen.elapsed());
                            match existing_elapsed {
                                Some(elapsed) => {
                                    if elapsed < dur {
                                        // Still within recovery debounce — pending
                                        pending_trigger_rule_ids.push(rule.id.clone());
                                        continue;
                                    }
                                    // Recovery debounce elapsed — ready to resolve
                                    self.recovery_debounce_start.remove(&debounce_key);
                                }
                                None => {
                                    // First time seeing recovery — start debounce timer
                                    self.recovery_debounce_start.insert(debounce_key.clone(), now);
                                    pending_trigger_rule_ids.push(rule.id.clone());
                                    continue;
                                }
                            }
                        }
                    }

                    // Recovery condition met and debounce passed → can auto-resolve
                    non_triggered_rule_ids.push(rule.id.clone());
                } else {
                    // Not triggered, but also not recovered (hysteresis zone)
                    // Clear recovery tracking since we're not in recovery state
                    self.recovery_debounce_start.remove(&debounce_key);
                    pending_trigger_rule_ids.push(rule.id.clone());
                }
            }
        }

        Ok(EvaluationResult {
            triggers,
            non_triggered_rule_ids,
            pending_trigger_rule_ids,
        })
    }

    pub async fn evaluate_rule(&self, rule: &AlarmRule, event: &Event) -> AlarmResult<Option<AlarmTrigger>> {
        let context = EvaluationContext::from_event(event);
        let thing_id = event.source().thing_id().unwrap_or_else(|| event.source().source_id());

        let triggered = self.check_condition(&rule.condition, &context, thing_id, &rule.id)?;

        if triggered {
            let trigger = AlarmTrigger {
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
                alarm_level: rule.alarm_level,
                alarm_type: self.determine_alarm_type(event, rule),
                message: self.generate_message(event, rule, &context),
                triggered_value: context.current_value.clone(),
                threshold_value: self.extract_threshold(&rule.condition),
                workspace_id: rule.workspace_id.clone(),
            };

            Ok(Some(trigger))
        } else {
            Ok(None)
        }
    }

    fn check_condition(
        &self,
        condition: &AlarmCondition,
        context: &EvaluationContext,
        thing_id: &str,
        rule_id: &str,
    ) -> AlarmResult<bool> {
        match condition {
            AlarmCondition::Threshold { operator, value, .. } => self.check_threshold(operator, *value, context),
            AlarmCondition::Range { min, max, inclusive } => self.check_range(*min, *max, *inclusive, context),
            AlarmCondition::Change {
                change_type,
                threshold,
                time_window,
            } => self.check_change(change_type, *threshold, *time_window, context),
            AlarmCondition::Duration { condition, duration } => {
                self.check_duration(condition, *duration, context, thing_id, rule_id)
            }
            AlarmCondition::Composite { operator, conditions } => {
                self.check_composite(operator, conditions, context, thing_id, rule_id)
            }
        }
    }

    fn check_threshold(
        &self,
        operator: &ComparisonOperator,
        threshold: f64,
        context: &EvaluationContext,
    ) -> AlarmResult<bool> {
        let Some(value) = context.get_numeric_value() else {
            return Ok(false); // non-numeric property — skip, condition not met
        };
        Ok(operator.evaluate(value, threshold))
    }

    fn check_range(
        &self,
        min: Option<f64>,
        max: Option<f64>,
        inclusive: bool,
        context: &EvaluationContext,
    ) -> AlarmResult<bool> {
        let Some(value) = context.get_numeric_value() else {
            return Ok(false);
        };

        let below_min = if let Some(min_val) = min {
            if inclusive { value < min_val } else { value <= min_val }
        } else {
            false
        };

        let above_max = if let Some(max_val) = max {
            if inclusive { value > max_val } else { value >= max_val }
        } else {
            false
        };

        Ok(below_min || above_max)
    }

    fn check_change(
        &self,
        change_type: &ChangeType,
        threshold: f64,
        time_window: std::time::Duration,
        context: &EvaluationContext,
    ) -> AlarmResult<bool> {
        let Some(current) = context.get_numeric_value() else {
            return Ok(false);
        };

        let Some(previous) = context.previous_value.as_ref().and_then(|v| v.parse::<f64>().ok()) else {
            return Ok(false);
        };

        // time_window semantics: the change must have occurred within this window.
        // Full history-backed evaluation requires an EvaluationContext with a
        // history callback (see EvaluationContext::from_event_with_history).
        // For now, we accept the previous_value from the event as valid; if
        // a time_window is configured, log it for traceability.
        if time_window.as_secs() > 0 {
            tracing::debug!(
                time_window_secs = time_window.as_secs(),
                "change condition with time_window — using event previous_value; history callback not wired"
            );
        }

        let change = current - previous;
        let abs_change = change.abs();

        match change_type {
            ChangeType::Increase => Ok(change > threshold),
            ChangeType::Decrease => Ok(change < -threshold),
            ChangeType::Any => Ok(abs_change > threshold),
        }
    }

    fn check_duration(
        &self,
        condition: &AlarmCondition,
        duration: std::time::Duration,
        context: &EvaluationContext,
        thing_id: &str,
        rule_id: &str,
    ) -> AlarmResult<bool> {
        // The inner condition must be true now.
        if !self.check_condition(condition, context, thing_id, rule_id)? {
            // Condition is no longer true — reset the tracker
            let key = (thing_id.to_string(), rule_id.to_string());
            self.duration_first_seen.remove(&key);
            return Ok(false);
        }

        // If duration is zero, treat as immediate trigger.
        if duration.as_secs() == 0 {
            return Ok(true);
        }

        let key = (thing_id.to_string(), rule_id.to_string());
        let now = Instant::now();

        // Check if condition has been sustained long enough.
        // Read the guard into an owned value and drop it before mutating the
        // same DashMap — a `.get()` shard guard held across `remove` deadlocks.
        let first_seen_elapsed = self
            .duration_first_seen
            .get(&key)
            .map(|first_seen| first_seen.elapsed());
        match first_seen_elapsed {
            Some(elapsed) => {
                if elapsed >= duration {
                    self.duration_first_seen.remove(&key);
                    return Ok(true);
                }
                // Still waiting for duration to elapse
                Ok(false)
            }
            None => {
                // First time seeing this condition — record start time
                self.duration_first_seen.insert(key, now);
                Ok(false)
            }
        }
    }

    fn check_composite(
        &self,
        operator: &LogicalOperator,
        conditions: &[AlarmCondition],
        context: &EvaluationContext,
        thing_id: &str,
        rule_id: &str,
    ) -> AlarmResult<bool> {
        match operator {
            LogicalOperator::And => {
                for condition in conditions {
                    if !self.check_condition(condition, context, thing_id, rule_id)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            LogicalOperator::Or => {
                for condition in conditions {
                    if self.check_condition(condition, context, thing_id, rule_id)? {
                        return Ok(true);
                    }
                }
                Ok(false)
            }
            LogicalOperator::Not => {
                if conditions.len() != 1 {
                    return Err(AlarmError::InvalidCondition("NOT 运算符只能有一个条件".to_string()));
                }
                Ok(!self.check_condition(&conditions[0], context, thing_id, rule_id)?)
            }
        }
    }

    /// Check if a rule's alarm condition has recovered (value is back to normal).
    ///
    /// For `Threshold` conditions with `recovery_threshold` set, this uses the
    /// hysteresis value instead of simply inverting the trigger condition.
    /// For all other conditions, recovery = condition is no longer met.
    fn check_recovery(&self, condition: &AlarmCondition, context: &EvaluationContext) -> bool {
        match condition {
            AlarmCondition::Threshold {
                operator,
                value,
                recovery_threshold,
                ..
            } => {
                let Some(current) = context.get_numeric_value() else {
                    // 读数缺失/非数值 = 无法判定恢复，而不是「已恢复」——
                    // 此前按 recovered 处理，传感器异常读数（"N/A"/"--"）
                    // 会把活跃报警误恢复。
                    return false;
                };
                if let Some(recovery_val) = recovery_threshold {
                    // Hysteresis: use the recovery threshold instead of trigger threshold.
                    // For > / >= operators, recovery means value dropped below recovery_val.
                    // For < / <= operators, recovery means value rose above recovery_val.
                    match operator {
                        ComparisonOperator::GreaterThan | ComparisonOperator::GreaterThanOrEqual => {
                            current < *recovery_val
                        }
                        ComparisonOperator::LessThan | ComparisonOperator::LessThanOrEqual => current > *recovery_val,
                        ComparisonOperator::Equal | ComparisonOperator::NotEqual => {
                            // For equality checks, recovery = value no longer equals trigger value
                            !operator.evaluate(current, *value)
                        }
                    }
                } else {
                    // No hysteresis: recovered = condition no longer met
                    !operator.evaluate(current, *value)
                }
            }
            // For non-Threshold conditions, we need to check the inner condition
            // without Duration/Composite state tracking.
            // If the underlying condition is still true, recovery has NOT happened.
            // If it's false, then recovery has occurred.
            _ => !self.check_condition_strict(condition, context),
        }
    }

    /// Check the "raw" condition without any state tracking (Duration, debounce, etc.).
    /// This is a pure function that only looks at the current value against the condition.
    fn check_condition_strict(&self, condition: &AlarmCondition, context: &EvaluationContext) -> bool {
        match condition {
            AlarmCondition::Threshold { operator, value, .. } => context
                .get_numeric_value()
                .is_some_and(|v| operator.evaluate(v, *value)),
            AlarmCondition::Range { min, max, inclusive } => {
                let Some(val) = context.get_numeric_value() else {
                    return false;
                };
                let below_min = min.is_some_and(|min_val| if *inclusive { val < min_val } else { val <= min_val });
                let above_max = max.is_some_and(|max_val| if *inclusive { val > max_val } else { val >= max_val });
                below_min || above_max
            }
            AlarmCondition::Change {
                change_type, threshold, ..
            } => {
                let Some(current) = context.get_numeric_value() else {
                    return false;
                };
                let Some(previous) = context.previous_value.as_ref().and_then(|v| v.parse::<f64>().ok()) else {
                    return false;
                };
                let delta = current - previous;
                match change_type {
                    ChangeType::Increase => delta > *threshold,
                    ChangeType::Decrease => delta < -(*threshold),
                    ChangeType::Any => delta.abs() > *threshold,
                }
            }
            AlarmCondition::Duration { condition, .. } => self.check_condition_strict(condition, context),
            AlarmCondition::Composite { operator, conditions } => match operator {
                LogicalOperator::And => conditions.iter().all(|c| self.check_condition_strict(c, context)),
                LogicalOperator::Or => conditions.iter().any(|c| self.check_condition_strict(c, context)),
                LogicalOperator::Not => conditions.len() == 1 && !self.check_condition_strict(&conditions[0], context),
            },
        }
    }

    async fn load_relevant_rules(&self, thing_id: &str, property_id: Option<&str>) -> AlarmResult<Vec<AlarmRule>> {
        let mut rules = Vec::new();
        rules.extend(self.db.find_global_alarm_rules().await?);
        rules.extend(self.db.find_alarm_rules_by_thing(thing_id, None).await?);
        if let Some(prop_id) = property_id {
            rules.extend(self.db.find_alarm_rules_by_property(thing_id, prop_id).await?);
        }
        Ok(rules)
    }

    fn determine_alarm_type(&self, _event: &Event, _rule: &AlarmRule) -> AlarmType {
        AlarmType::PropertyThreshold
    }

    /// 报警文案（2026-09-16 修正）：规则名 + 属性名 + 当前值 + 条件描述。
    /// 此前拼接事件英文标题（"Property Changed: dev - temperature"），
    /// 中英混杂且不含报警值——用户看不懂发生了什么。
    fn generate_message(&self, _event: &Event, rule: &AlarmRule, context: &EvaluationContext) -> String {
        let property_name = context
            .metadata
            .get("property_name")
            .and_then(|v| v.as_str())
            .unwrap_or("属性");
        let current = context.current_value.as_deref().unwrap_or("-");
        format!(
            "{}：{} 当前值 {}（{}）",
            rule.name,
            property_name,
            current,
            describe_condition(&rule.condition)
        )
    }

    fn extract_threshold(&self, condition: &AlarmCondition) -> Option<String> {
        match condition {
            AlarmCondition::Threshold { value, .. } => Some(value.to_string()),
            AlarmCondition::Range { min, max, .. } => {
                if let (Some(min_val), Some(max_val)) = (min, max) {
                    Some(format!("{}-{}", min_val, max_val))
                } else if let Some(min_val) = min {
                    Some(format!(">={}", min_val))
                } else {
                    max.as_ref().map(|max_val| format!("<={}", max_val))
                }
            }
            _ => None,
        }
    }

    pub async fn get_rule(&self, rule_id: &str) -> AlarmResult<Option<AlarmRule>> {
        self.db.find_alarm_rule_by_id(rule_id).await.map_err(AlarmError::from)
    }
}

/// 报警文案用的条件描述（中文，面向用户）。
/// 报警文案用的条件描述（中文，面向用户）。pub(crate)：judgment 重派路径
///（handler 点错重开）复用同一描述，保证调查指令口径一致。
pub(crate) fn describe_condition(condition: &AlarmCondition) -> String {
    fn op_symbol(op: ComparisonOperator) -> &'static str {
        match op {
            ComparisonOperator::GreaterThan => ">",
            ComparisonOperator::LessThan => "<",
            ComparisonOperator::GreaterThanOrEqual => "≥",
            ComparisonOperator::LessThanOrEqual => "≤",
            ComparisonOperator::Equal => "=",
            ComparisonOperator::NotEqual => "≠",
        }
    }
    match condition {
        AlarmCondition::Threshold { operator, value, .. } => format!("阈值 {} {}", op_symbol(*operator), value),
        AlarmCondition::Range { min, max, .. } => {
            let lo = min.map(|v| v.to_string()).unwrap_or_else(|| "-∞".into());
            let hi = max.map(|v| v.to_string()).unwrap_or_else(|| "+∞".into());
            format!("超出区间 [{}, {}]", lo, hi)
        }
        AlarmCondition::Change {
            change_type, threshold, ..
        } => {
            let dir = match change_type {
                ChangeType::Increase => "上升",
                ChangeType::Decrease => "下降",
                ChangeType::Any => "变化",
            };
            format!("短时{}超过 {}", dir, threshold)
        }
        AlarmCondition::Duration { condition, duration } => {
            format!("{}，持续 {}s", describe_condition(condition), duration.as_secs())
        }
        AlarmCondition::Composite { .. } => "复合条件触发".to_string(),
    }
}

/// Result of evaluating all rules for one event.
#[derive(Debug, Clone, Default)]
pub struct EvaluationResult {
    pub triggers: Vec<AlarmTrigger>,
    pub non_triggered_rule_ids: Vec<String>,
    /// Rules that are in a debounce/pending state (trigger or recovery debounce not yet elapsed).
    /// These rules are neither triggered nor recovered — they're in a transitional state.
    pub pending_trigger_rule_ids: Vec<String>,
}

/// 报警触发信息
#[derive(Debug, Clone)]
pub struct AlarmTrigger {
    pub rule_id: String,
    pub rule_name: String,
    pub alarm_level: AlarmLevel,
    pub alarm_type: AlarmType,
    pub message: String,
    pub triggered_value: Option<String>,
    pub threshold_value: Option<String>,
    pub workspace_id: Option<String>,
}

/// 评估上下文
#[derive(Debug, Clone)]
pub struct EvaluationContext {
    pub current_value: Option<String>,
    pub previous_value: Option<String>,
    pub metadata: HashMap<String, serde_json::Value>,
}

impl EvaluationContext {
    pub fn from_event(event: &Event) -> Self {
        let metadata = event.content().metadata().clone();
        let current_value = metadata.get("value").and_then(|v| v.as_str()).map(String::from);
        let previous_value = metadata.get("old_value").and_then(|v| v.as_str()).map(String::from);
        Self {
            current_value,
            previous_value,
            metadata,
        }
    }

    pub fn get_numeric_value(&self) -> Option<f64> {
        self.current_value.as_ref()?.parse().ok()
    }
}

// ============================================================================
// Alarm Specifications
// ============================================================================

/// 报警规约
pub struct AlarmSpecifications;

impl AlarmSpecifications {
    pub fn can_acknowledge(alarm: &Alarm) -> bool {
        alarm.status == AlarmStatus::Active
    }

    pub fn can_resolve(alarm: &Alarm) -> bool {
        matches!(alarm.status, AlarmStatus::Active | AlarmStatus::Acknowledged)
    }

    pub fn should_notify(alarm: &Alarm, rule: &AlarmRule) -> bool {
        rule.notification_config.enabled && !matches!(alarm.status, AlarmStatus::Suppressed)
    }

    pub fn should_suppress(
        _alarm: &Alarm,
        last_alarm_time: Option<DateTime<Utc>>,
        suppress_duration: std::time::Duration,
    ) -> bool {
        if let Some(last_time) = last_alarm_time {
            let duration_since_last = Utc::now().signed_duration_since(last_time);
            let suppress_chrono_duration = Duration::seconds(suppress_duration.as_secs() as i64);
            duration_since_last < suppress_chrono_duration
        } else {
            false
        }
    }

    pub fn is_valid_rule(rule: &AlarmRule) -> Result<(), String> {
        if rule.name.is_empty() {
            return Err("规则名称不能为空".to_string());
        }
        if rule.notification_config.enabled {
            if rule.notification_config.channels.is_empty() {
                return Err("启用通知时至少需要配置一个通知渠道".to_string());
            }
            let needs_recipients = rule
                .notification_config
                .channels
                .iter()
                .any(|ch| matches!(ch, NotificationChannelType::Email | NotificationChannelType::Sms));
            if needs_recipients && rule.notification_config.recipients.is_empty() {
                return Err("使用邮件或短信通知时需要配置接收人".to_string());
            }
        }
        Ok(())
    }

    pub fn is_expired(alarm: &Alarm, retention_days: i64) -> bool {
        if !alarm.status.is_resolved() {
            return false;
        }
        let now = Utc::now();
        let age = now.signed_duration_since(alarm.created_at);
        age > Duration::days(retention_days)
    }
}

// ============================================================================
// Alarm Event Handler
// ============================================================================

/// 报警事件处理器
pub struct AlarmEventHandler {
    alarm_service: Arc<AlarmService>,
    rule_engine: Arc<RuleEngine>,
    notification_dispatcher: Arc<NotificationDispatcher>,
}

impl AlarmEventHandler {
    pub fn new(alarm_service: Arc<AlarmService>, notification_dispatcher: Arc<NotificationDispatcher>) -> Self {
        let rule_engine = alarm_service.rule_engine();
        Self {
            alarm_service,
            rule_engine,
            notification_dispatcher,
        }
    }

    #[allow(clippy::collapsible_if)]
    /// Auto-resolve active alarms when property values return to normal.
    async fn auto_resolve_recovered_alarms(&self, event: &Event, non_triggered_rule_ids: &[String]) {
        let thing_id = event.source().thing_id().unwrap_or_else(|| event.source().source_id());
        let event_property_id = event.content().metadata().get("property_id").and_then(|v| v.as_str());

        let active_alarms = match self.alarm_service.get_active_alarms(Some(thing_id)).await {
            Ok(alarms) => alarms,
            Err(e) => {
                tracing::error!("Failed to get active alarms for auto-resolve: {}", e);
                return;
            }
        };

        for alarm in active_alarms {
            // Only resolve alarms whose rule was just evaluated and did NOT trigger
            match alarm.rule_id {
                Some(ref rule_id) if non_triggered_rule_ids.contains(rule_id) => {}
                _ => continue,
            }

            // Only resolve if the alarm's property matches the current event's property.
            // Without this check, a device-level rule that triggered on property A's event
            // would get incorrectly auto-resolved when property B's event doesn't match.
            let property_matches = match (&alarm.property_id, event_property_id) {
                (None, _) | (_, None) => true,
                (Some(alarm_prop), Some(event_prop)) => alarm_prop == event_prop,
            };
            if !property_matches {
                continue;
            }

            let ws_id = alarm.workspace_id.as_deref().unwrap_or("");
            if let Err(e) = self.alarm_service.auto_resolve_alarm(&alarm.id, ws_id).await {
                tracing::error!("Failed to auto-resolve alarm {}: {}", alarm.id, e);
            }
        }
    }
}

#[async_trait::async_trait]
impl tinyiothub_core::event::EventHandler for AlarmEventHandler {
    #[allow(clippy::collapsible_if)]
    async fn handle(&self, event: &Event) -> tinyiothub_core::error::Result<()> {
        let result = self
            .rule_engine
            .evaluate_event(event)
            .await
            .map_err(|e| tinyiothub_core::error::Error::Internal(e.to_string()))?;

        // Auto-resolve alarms for rules that were evaluated but did NOT trigger
        if !result.non_triggered_rule_ids.is_empty() {
            self.auto_resolve_recovered_alarms(event, &result.non_triggered_rule_ids)
                .await;
        }

        if result.triggers.is_empty() {
            return Ok(());
        }

        for trigger in result.triggers {
            let thing_id = event.source().thing_id().unwrap_or_else(|| event.source().source_id());

            // Suppress duplicate: don't create alarm if one is already active for this device+rule
            if let Ok(active) = self.alarm_service.get_active_alarms(Some(thing_id)).await {
                if active.iter().any(|a| a.rule_id.as_deref() == Some(&trigger.rule_id)) {
                    continue; // already triggered, skip
                }
            }

            let alarm = Alarm::new(
                thing_id.to_string(),
                event
                    .content()
                    .metadata()
                    .get("property_id")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                Some(trigger.rule_id.clone()),
                trigger.alarm_type,
                trigger.alarm_level,
                trigger.message,
                trigger.triggered_value,
                trigger.threshold_value,
                trigger.workspace_id.clone(),
            );

            if let Err(e) = self.alarm_service.create_alarm(alarm.clone()).await {
                tracing::error!("Failed to create alarm: {}", e);
                continue;
            }

            tracing::info!(
                alarm_id = %alarm.id,
                thing_id = %alarm.thing_id,
                level = %alarm.alarm_level,
                message = %alarm.message,
                "alarm_created"
            );

            // Dispatch notifications for this alarm
            if let Ok(Some(rule)) = self.rule_engine.get_rule(&trigger.rule_id).await {
                let ws_id = rule.workspace_id.as_deref().unwrap_or("");
                self.notification_dispatcher.dispatch(&alarm, &rule, ws_id).await;
            }
        }

        Ok(())
    }

    fn name(&self) -> &str {
        "AlarmEventHandler"
    }

    fn should_handle(&self, event: &Event) -> bool {
        matches!(event.event_type(), EventType::Device(_))
    }

    fn priority(&self) -> u8 {
        50
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tinyiothub_core::models::event::{
        ContentElement, EventLevel, EventSource, RichContent, TextFormat, ThingEventType,
    };
    use tinyiothub_storage::Db;

    use super::*;

    async fn setup_test_db(pool: &sqlx::SqlitePool) {
        sqlx::query("PRAGMA foreign_keys = OFF").execute(pool).await.unwrap();
        sqlx::query("DROP TABLE IF EXISTS thing_alarm_rules")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE IF EXISTS things").execute(pool).await.unwrap();
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS things (
                id TEXT PRIMARY KEY, name TEXT, workspace_id TEXT
            )",
        )
        .execute(pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE IF NOT EXISTS thing_alarm_rules (
                id TEXT PRIMARY KEY, thing_id TEXT, property_id TEXT,
                rule_name TEXT NOT NULL, rule_type TEXT NOT NULL,
                condition_config TEXT NOT NULL,
                alarm_level TEXT NOT NULL,
                is_enabled BOOLEAN NOT NULL DEFAULT true,
                description TEXT, notification_config TEXT,
                workspace_id TEXT, created_by TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
        )
        .execute(pool)
        .await
        .unwrap();
    }

    fn make_property_change_event(thing_id: &str, property_name: &str, value: f64) -> Event {
        let metadata: std::collections::HashMap<String, serde_json::Value> = [
            (
                "property_id".to_string(),
                serde_json::Value::String(property_name.to_string()),
            ),
            (
                "property_name".to_string(),
                serde_json::Value::String(property_name.to_string()),
            ),
            ("value".to_string(), serde_json::Value::String(value.to_string())),
        ]
        .into();

        let mut content = RichContent::new(
            format!("Property Changed: {}", property_name),
            vec![ContentElement::Text {
                content: format!("Current value: {}", value),
                format: TextFormat::Plain,
            }],
        );

        for (k, v) in metadata {
            content = content.with_metadata(k, v);
        }

        Event::new_device_event(
            ThingEventType::PropertyChange,
            EventLevel::Info,
            EventSource::device_property(thing_id.to_string(), property_name.to_string(), "test".to_string()),
            content,
        )
        .expect("failed to create test event")
    }

    fn make_property_change_event_with_old(thing_id: &str, property_name: &str, value: f64, old_value: f64) -> Event {
        let metadata: std::collections::HashMap<String, serde_json::Value> = [
            (
                "property_id".to_string(),
                serde_json::Value::String(property_name.to_string()),
            ),
            (
                "property_name".to_string(),
                serde_json::Value::String(property_name.to_string()),
            ),
            ("value".to_string(), serde_json::Value::String(value.to_string())),
            (
                "old_value".to_string(),
                serde_json::Value::String(old_value.to_string()),
            ),
        ]
        .into();

        let mut content = RichContent::new(
            format!("Property Changed: {}", property_name),
            vec![ContentElement::Text {
                content: format!("Current value: {}", value),
                format: TextFormat::Plain,
            }],
        );

        for (k, v) in metadata {
            content = content.with_metadata(k, v);
        }

        Event::new_device_event(
            ThingEventType::PropertyChange,
            EventLevel::Info,
            EventSource::device_property(thing_id.to_string(), property_name.to_string(), "test".to_string()),
            content,
        )
        .expect("failed to create test event")
    }

    #[sqlx::test]
    async fn test_evaluate_event_triggers_alarm(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        // Insert a device
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();

        // Insert an alarm rule: temperature > 80 → Warning
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-1', 'dev-1', NULL, 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool)
        .await
        .unwrap();

        let engine = RuleEngine::new(db);

        // Simulate property change event: temperature = 85 (> 80)
        let event = make_property_change_event("dev-1", "temperature", 85.0);

        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;

        assert!(
            !triggers.is_empty(),
            "Should trigger alarm when value exceeds threshold"
        );
        assert_eq!(triggers[0].rule_id, "rule-1");
        assert_eq!(triggers[0].alarm_level, AlarmLevel::Warning);
        assert_eq!(triggers[0].triggered_value.as_deref(), Some("85"));
    }

    #[sqlx::test]
    async fn test_evaluate_event_no_trigger_below_threshold(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-1', 'dev-1', NULL, 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // temperature = 25 (below threshold)
        let event = make_property_change_event("dev-1", "temperature", 25.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(triggers.is_empty(), "Should NOT trigger when value is below threshold");
    }

    /// --- Duration condition tests ---

    #[sqlx::test]
    async fn test_duration_zero_triggers_immediately(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // Duration with 0s = fires immediately when inner condition is true
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-d0', 'dev-1', NULL, 'Duration Zero', 'duration', '{\"type\":\"duration\",\"condition\":{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},\"duration\":0}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // temperature = 85 > 80 → should trigger immediately (0s duration)
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let result = engine.evaluate_event(&event).await.unwrap();
        assert!(
            !result.triggers.is_empty(),
            "Duration with 0s should trigger immediately"
        );
    }

    #[sqlx::test]
    async fn test_duration_sustained_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // Duration with 0s so we can test trigger immediately (real sustained test would require time travel)
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-d1', 'dev-1', NULL, 'Duration Sustained', 'duration', '{\"type\":\"duration\",\"condition\":{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},\"duration\":3600}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // First call: condition is true but not yet sustained
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let result = engine.evaluate_event(&event).await.unwrap();
        // With 50ms, we can check that it doesn't trigger on first call
        assert!(
            !result.triggers.iter().any(|t| t.rule_id == "rule-d1"),
            "Duration should not trigger on first evaluation"
        );
    }

    #[sqlx::test]
    async fn test_duration_clears_on_recovery(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-d2', 'dev-1', NULL, 'Duration Clear', 'duration', '{\"type\":\"duration\",\"condition\":{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},\"duration\":3600}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Trigger → condition true
        engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        // Recovery → value drops below threshold → should clear duration tracker
        let result = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 25.0))
            .await
            .unwrap();
        // Should not trigger (condition is false)
        assert!(
            result.triggers.is_empty(),
            "Should not trigger when condition clears before duration"
        );

        // Now trigger again → should need to restart the duration timer
        let result2 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(
            !result2.triggers.iter().any(|t| t.rule_id == "rule-d2"),
            "Duration tracker should have been reset, not trigger immediately"
        );
    }

    /// --- Range condition tests ---

    #[sqlx::test]
    async fn test_range_in_range_no_trigger(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // Range 20-80, alarm if OUTSIDE range
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-r1', 'dev-1', NULL, 'Temp Range', 'range', '{\"type\":\"range\",\"min\":20.0,\"max\":80.0,\"inclusive\":true}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Value 50 is within [20, 80] → no alarm
        let event = make_property_change_event("dev-1", "temperature", 50.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(triggers.is_empty(), "Value in valid range should not trigger");
    }

    #[sqlx::test]
    async fn test_range_out_of_range_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-r2', 'dev-1', NULL, 'Temp Range', 'range', '{\"type\":\"range\",\"min\":20.0,\"max\":80.0,\"inclusive\":true}', 'critical', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Value 85 is above max 80 → should trigger
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(!triggers.is_empty(), "Value above range should trigger");
        assert_eq!(triggers[0].alarm_level, AlarmLevel::Critical);
    }

    #[sqlx::test]
    async fn test_range_boundary_inclusive_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-r3', 'dev-1', NULL, 'Temp Range', 'range', '{\"type\":\"range\",\"min\":20.0,\"max\":80.0,\"inclusive\":true}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Value exactly at boundary (inclusive) → no alarm
        let event = make_property_change_event("dev-1", "temperature", 80.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(triggers.is_empty(), "Value at inclusive boundary should not trigger");
    }

    /// --- Change condition tests ---

    #[sqlx::test]
    async fn test_change_increase_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // Increase by > 10.0 triggers
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-c1', 'dev-1', NULL, 'Rapid Increase', 'change', '{\"type\":\"change\",\"change_type\":\"increase\",\"threshold\":10.0,\"time_window\":0}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // With time_window=0s, we compare previous_value (old) with current_value
        let event = make_property_change_event_with_old("dev-1", "temperature", 95.0, 80.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(!triggers.is_empty(), "Increase of 15 > threshold 10 should trigger");
    }

    #[sqlx::test]
    async fn test_change_below_threshold_no_trigger(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-c2', 'dev-1', NULL, 'Rapid Increase', 'change', '{\"type\":\"change\",\"change_type\":\"increase\",\"threshold\":10.0,\"time_window\":0}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event_with_old("dev-1", "temperature", 85.0, 80.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(triggers.is_empty(), "Increase of 5 < threshold 10 should not trigger");
    }

    #[sqlx::test]
    async fn test_change_decrease_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-c3', 'dev-1', NULL, 'Rapid Drop', 'change', '{\"type\":\"change\",\"change_type\":\"decrease\",\"threshold\":10.0,\"time_window\":0}', 'critical', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event_with_old("dev-1", "temperature", 65.0, 80.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(!triggers.is_empty(), "Decrease of 15 > threshold 10 should trigger");
    }

    /// --- Composite condition tests ---

    #[sqlx::test]
    async fn test_composite_and_all_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // AND: (temp > 80) AND (humidity > 60) → both must be true
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-and1', 'dev-1', NULL, 'High T&H', 'composite', '{\"type\":\"composite\",\"operator\":\"and\",\"conditions\":[{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":60.0}]}', 'critical', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Value 85 > 80 (first condition true) BUT we can only test one value per event.
        // Composite checks all conditions against the same context value,
        // so 85 > 80 AND 85 > 60 → both true → triggers
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(
            !triggers.is_empty(),
            "AND composite with both conditions true should trigger"
        );
    }

    #[sqlx::test]
    async fn test_composite_and_partial_no_trigger(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-and2', 'dev-1', NULL, 'High T&H', 'composite', '{\"type\":\"composite\",\"operator\":\"and\",\"conditions\":[{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":90.0}]}', 'critical', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // 85 > 80 is true, but 85 is NOT > 90 → AND fails
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(
            triggers.is_empty(),
            "AND composite with partial condition should not trigger"
        );
    }

    #[sqlx::test]
    async fn test_composite_or_any_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // OR: (temp > 80) OR (temp > 90) — first condition true → triggers
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-or1', 'dev-1', NULL, 'High T OR', 'composite', '{\"type\":\"composite\",\"operator\":\"or\",\"conditions\":[{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0},{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":90.0}]}', 'warning', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // 85 > 80 (true) OR 85 > 90 (false) → OR succeeds
        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(
            !triggers.is_empty(),
            "OR composite with one true condition should trigger"
        );
    }

    /// --- Trigger debounce tests ---

    #[sqlx::test]
    async fn test_trigger_debounce_not_immediate(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // trigger_duration_secs=3600: condition must be sustained for 1 hour before triggering
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-tdb1', 'dev-1', NULL, 'High Temp Debounce', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"trigger_duration_secs\":3600}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let result = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(
            result.triggers.is_empty(),
            "Should not trigger immediately with debounce"
        );
        assert!(
            result.pending_trigger_rule_ids.contains(&"rule-tdb1".to_string()),
            "Rule should be pending during debounce"
        );
        assert!(
            result.non_triggered_rule_ids.is_empty(),
            "Pending rule should not be considered non-triggered"
        );
    }

    #[sqlx::test]
    async fn test_trigger_debounce_fires_after_duration(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // trigger_duration_secs=0: immediate trigger (same as backward compat)
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-tdb0', 'dev-1', NULL, 'High Temp No Debounce', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"trigger_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let result = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(
            !result.triggers.is_empty(),
            "Zero-duration debounce should trigger immediately"
        );
    }

    #[sqlx::test]
    async fn test_trigger_debounce_resets_on_clear(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-tdb2', 'dev-1', NULL, 'High Temp Debounce Reset', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"trigger_duration_secs\":3600,\"recovery_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // First call starts debounce
        engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        // Second call drops below threshold -> should reset debounce timer
        let result = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 25.0))
            .await
            .unwrap();
        assert!(
            result.non_triggered_rule_ids.contains(&"rule-tdb2".to_string()),
            "Cleared rule should be non-triggered"
        );

        // Third call above threshold again -> debounce should restart from scratch
        let result2 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(result2.triggers.is_empty(), "Should not trigger after reset");
        assert!(
            result2.pending_trigger_rule_ids.contains(&"rule-tdb2".to_string()),
            "Rule should be pending again after reset"
        );
    }

    /// --- Recovery / hysteresis tests ---

    #[sqlx::test]
    async fn test_hysteresis_recovery_threshold(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // Trigger > 80, recover < 75
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-hys', 'dev-1', NULL, 'High Temp Hysteresis', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0,\"recovery_threshold\":75.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Trigger alarm
        let result1 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(!result1.triggers.is_empty(), "Should trigger above threshold");

        // Value drops but stays above recovery threshold -> still in alarm (hysteresis)
        let result2 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 78.0))
            .await
            .unwrap();
        assert!(result2.triggers.is_empty(), "Should not re-trigger");
        assert!(
            result2.pending_trigger_rule_ids.contains(&"rule-hys".to_string()),
            "Value in hysteresis zone should be pending, not recovered"
        );
        assert!(
            !result2.non_triggered_rule_ids.contains(&"rule-hys".to_string()),
            "Value in hysteresis zone should NOT be non-triggered"
        );

        // Value drops below recovery threshold -> recovered
        let result3 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 72.0))
            .await
            .unwrap();
        assert!(
            result3.non_triggered_rule_ids.contains(&"rule-hys".to_string()),
            "Should be non-triggered below recovery threshold"
        );
    }

    #[sqlx::test]
    async fn test_recovery_debounce(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-rdb', 'dev-1', NULL, 'High Temp Recovery Debounce', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // Trigger alarm
        let result1 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(!result1.triggers.is_empty(), "Should trigger");

        // Recovery duration 0 -> immediate non-triggered when below threshold
        let result2 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 72.0))
            .await
            .unwrap();
        assert!(
            result2.non_triggered_rule_ids.contains(&"rule-rdb".to_string()),
            "Zero recovery debounce should immediately recover"
        );
    }

    /// --- Throttle tests ---

    #[sqlx::test]
    async fn test_throttle_suppresses_repeated(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // suppress_duration 300s (5 minutes)
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-t1', 'dev-1', NULL, 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"suppress_duration\":300}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        // First call → triggers
        let result1 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 85.0))
            .await
            .unwrap();
        assert!(!result1.triggers.is_empty(), "First call should trigger");

        // Second call within suppression window → throttled
        let result2 = engine
            .evaluate_event(&make_property_change_event("dev-1", "temperature", 90.0))
            .await
            .unwrap();
        assert!(
            result2.triggers.is_empty(),
            "Second call within suppression window should be throttled"
        );
    }

    /// --- Disabled rule — no trigger ---

    #[sqlx::test]
    async fn test_disabled_rule_skipped(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-dis', 'dev-1', NULL, 'Disabled Rule', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 0, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(triggers.is_empty(), "Disabled rule should not trigger");
    }

    /// --- Threshold comparison operator tests ---

    #[sqlx::test]
    async fn test_threshold_less_than_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-lt', 'dev-1', NULL, 'Low Battery', 'threshold', '{\"type\":\"threshold\",\"operator\":\"less_than\",\"value\":20.0}', 'critical', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event("dev-1", "battery", 15.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(!triggers.is_empty(), "Value below less_than threshold should trigger");
    }

    #[sqlx::test]
    async fn test_threshold_equal_triggers(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-eq', 'dev-1', NULL, 'Exact Value', 'threshold', '{\"type\":\"threshold\",\"operator\":\"equal\",\"value\":42.0}', 'info', 1, datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event("dev-1", "answer", 42.0);
        let triggers = engine.evaluate_event(&event).await.unwrap().triggers;
        assert!(!triggers.is_empty(), "Equal value should trigger");
    }

    /// --- Non-triggered rule IDs populated ---

    #[sqlx::test]
    async fn test_non_triggered_rule_ids_populated(pool: sqlx::SqlitePool) {
        setup_test_db(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));
        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        // One rule that triggers (value > 80) and one that doesn't (value > 90)
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-nt1', 'dev-1', NULL, 'Triggers', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, created_at, updated_at)
             VALUES ('rule-nt2', 'dev-1', NULL, 'No Trigger', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":90.0}', 'critical', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', datetime('now'), datetime('now'))",
        )
        .execute(&pool).await.unwrap();

        let engine = RuleEngine::new(db);

        let event = make_property_change_event("dev-1", "temperature", 85.0);
        let result = engine.evaluate_event(&event).await.unwrap();
        assert_eq!(result.triggers.len(), 1, "Only one rule should trigger");
        assert!(
            result.non_triggered_rule_ids.contains(&"rule-nt2".to_string()),
            "Non-triggered rule should be in non_triggered_rule_ids"
        );
    }
}

#[cfg(test)]
mod integration_tests {
    use std::sync::Arc;

    use sqlx::Row;
    use tinyiothub_core::{
        event::EventHandler,
        models::event::{ContentElement, EventLevel, EventSource, RichContent, TextFormat, ThingEventType},
    };
    use tinyiothub_storage::Db;

    use super::*;

    async fn setup_full_schema(pool: &sqlx::SqlitePool) {
        sqlx::query("PRAGMA foreign_keys = OFF").execute(pool).await.unwrap();
        sqlx::query("DROP TABLE IF EXISTS thing_alarms")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE IF EXISTS thing_alarm_rules")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE IF EXISTS thing_properties")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE IF EXISTS things").execute(pool).await.unwrap();

        // Match production schema with FK constraints
        sqlx::query(
            "CREATE TABLE things (
            id TEXT PRIMARY KEY, name TEXT, display_name TEXT, workspace_id TEXT,
            driver_name TEXT, category TEXT, protocol_type TEXT, status TEXT DEFAULT 'online',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE thing_properties (
            id TEXT PRIMARY KEY, thing_id TEXT NOT NULL, name TEXT NOT NULL,
            data_type TEXT NOT NULL DEFAULT 'float',
            FOREIGN KEY (thing_id) REFERENCES things(id) ON DELETE CASCADE
        )",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE thing_alarm_rules (
            id TEXT PRIMARY KEY, thing_id TEXT, property_id TEXT,
            rule_name TEXT NOT NULL, rule_type TEXT NOT NULL,
            condition_config TEXT NOT NULL, alarm_level TEXT NOT NULL,
            is_enabled BOOLEAN NOT NULL DEFAULT true, description TEXT,
            notification_config TEXT, workspace_id TEXT, created_by TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (thing_id) REFERENCES things(id) ON DELETE CASCADE,
            FOREIGN KEY (property_id) REFERENCES thing_properties(id) ON DELETE CASCADE
        )",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE thing_alarms (
            id TEXT PRIMARY KEY, thing_id TEXT NOT NULL, property_id TEXT, rule_id TEXT,
            alarm_level TEXT NOT NULL, alarm_message TEXT NOT NULL,
            alarm_value TEXT, threshold_value TEXT, alarm_time TEXT NOT NULL,
            is_acknowledged BOOLEAN NOT NULL DEFAULT false,
            acknowledged_by TEXT, acknowledged_at TEXT, acknowledged_note TEXT,
            is_resolved BOOLEAN NOT NULL DEFAULT false,
            resolved_by TEXT, resolved_at TEXT, resolved_note TEXT,
            resolution_type TEXT, is_suppressed BOOLEAN NOT NULL DEFAULT false, workspace_id TEXT,
            assignee_id TEXT, ack_deadline_at TEXT, escalated_at TEXT, acknowledged_actor TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (thing_id) REFERENCES things(id) ON DELETE CASCADE,
            FOREIGN KEY (property_id) REFERENCES thing_properties(id) ON DELETE SET NULL,
            FOREIGN KEY (rule_id) REFERENCES thing_alarm_rules(id) ON DELETE SET NULL
        )",
        )
        .execute(pool)
        .await
        .unwrap();

        sqlx::query("PRAGMA foreign_keys = ON").execute(pool).await.unwrap();
    }

    fn make_test_event(
        thing_id: &str,
        property_id: &str,
        property_name: &str,
        value: f64,
        old_value: Option<f64>,
    ) -> Event {
        let mut content = RichContent::new(
            format!("Property Changed: {}", property_name),
            vec![ContentElement::Text {
                content: format!("Current value: {}", value),
                format: TextFormat::Plain,
            }],
        )
        .with_metadata(
            "property_id".to_string(),
            serde_json::Value::String(property_id.to_string()),
        )
        .with_metadata(
            "property_name".to_string(),
            serde_json::Value::String(property_name.to_string()),
        )
        .with_metadata("value".to_string(), serde_json::Value::String(value.to_string()));

        if let Some(old) = old_value {
            content = content.with_metadata("old_value".to_string(), serde_json::Value::String(old.to_string()));
        }

        Event::new_device_event(
            ThingEventType::PropertyChange,
            EventLevel::Info,
            EventSource::device_property(thing_id.to_string(), property_id.to_string(), "test".to_string()),
            content,
        )
        .expect("failed to create test event")
    }

    #[sqlx::test]
    async fn test_full_alarm_pipeline_event_to_alarm(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-1', 'dev-1', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-1', 'dev-1', 'prop-1', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service, notification_dispatcher);

        // Value 85 > threshold 80 → should trigger
        let event = make_test_event("dev-1", "prop-1", "temperature", 85.0, Some(70.0));
        handler.handle(&event).await.unwrap();

        let row = sqlx::query("SELECT * FROM thing_alarms WHERE thing_id = 'dev-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(row.get::<String, _>("thing_id"), "dev-1");
        assert_eq!(row.get::<Option<String>, _>("property_id").as_deref(), Some("prop-1"));
        assert_eq!(row.get::<Option<String>, _>("rule_id").as_deref(), Some("rule-1"));
        assert_eq!(row.get::<String, _>("alarm_level"), "warning");
        assert_eq!(row.get::<Option<String>, _>("alarm_value").as_deref(), Some("85"));
        let is_ack: bool = row.get("is_acknowledged");
        let is_res: bool = row.get("is_resolved");
        assert!(!is_ack, "new alarm should not be acknowledged");
        assert!(!is_res, "new alarm should not be resolved");

        // Round-trip test: read back via repo (exercises row_to_alarm datetime parsing)
        let alarm_opt = db
            .find_alarm_by_id(row.get::<String, _>("id").as_str(), None)
            .await
            .unwrap();
        assert!(alarm_opt.is_some(), "Should be able to read alarm back via repo");
        let alarm = alarm_opt.unwrap();
        assert_eq!(alarm.thing_id, "dev-1");
        assert_eq!(alarm.alarm_level, AlarmLevel::Warning);
        assert_eq!(alarm.alarm_value.as_deref(), Some("85"));
    }

    #[sqlx::test]
    async fn test_alarm_pipeline_no_trigger_below_threshold(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-1', 'Test Thing')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-1', 'dev-1', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-1', 'dev-1', 'prop-1', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service, notification_dispatcher);

        // Temperature 25 < threshold 80 → should NOT trigger
        let event = make_test_event("dev-1", "prop-1", "temperature", 25.0, None);
        handler.handle(&event).await.unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "Should not create alarm when value is below threshold");
    }

    /// --- Auto-resolve tests ---

    #[sqlx::test]
    async fn test_auto_resolve_clears_alarm_when_rule_no_longer_triggers(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name, workspace_id) VALUES ('dev-ar', 'AutoResolve Thing', 'ws-ar')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-ar', 'dev-ar', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, workspace_id, created_at, updated_at)
             VALUES ('rule-ar1', 'dev-ar', 'prop-ar', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', 'ws-ar', datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        // Step 1: Trigger alarm (value 85 > 80)
        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "temperature", 85.0, None))
            .await
            .unwrap();
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-ar' AND is_resolved = 0")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 1, "Should have one active alarm");

        // Step 2: Value drops below threshold → auto-resolve
        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "temperature", 25.0, None))
            .await
            .unwrap();

        let active_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-ar' AND is_resolved = 0")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            active_count, 0,
            "Alarm should be auto-resolved when value returns to normal"
        );
    }

    /// 回归（2026-09-16 实测）：节流窗口内的重复上报不得自动恢复报警。
    /// 温度持续超限：首次上报触发报警，60s 抑制窗内的第二次上报被节流——
    /// 此前节流路径把规则错标为 non_triggered，auto-resolve 立刻把仍超限
    /// 的报警「恢复」掉（表现：每分钟一条新报警、3s 后即恢复）。
    #[sqlx::test]
    async fn test_throttled_repeat_report_does_not_auto_resolve(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name, workspace_id) VALUES ('dev-ar', 'AutoResolve Thing', 'ws-ar')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-ar', 'dev-ar', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        // suppress_duration 缺省 → 默认 60s 节流窗
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, workspace_id, created_at, updated_at)
             VALUES ('rule-ar1', 'dev-ar', 'prop-ar', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', 'ws-ar', datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        // Step 1: 触发报警（85 > 80）
        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "temperature", 85.0, None))
            .await
            .unwrap();
        // Step 2: 节流窗内再次上报，仍超限（90 > 80）
        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "temperature", 90.0, None))
            .await
            .unwrap();

        let active_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-ar' AND is_resolved = 0")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(active_count, 1, "节流抑制的新上报不得恢复仍超限的报警");
    }

    /// 回归：非数值读数（传感器异常 "N/A"/"--"）= 无法判定恢复，
    /// 不得当成「已恢复」误恢复活跃报警。
    #[sqlx::test]
    async fn test_non_numeric_report_does_not_auto_resolve(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name, workspace_id) VALUES ('dev-ar', 'AutoResolve Thing', 'ws-ar')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-ar', 'dev-ar', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, workspace_id, created_at, updated_at)
             VALUES ('rule-ar1', 'dev-ar', 'prop-ar', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', 'ws-ar', datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "temperature", 85.0, None))
            .await
            .unwrap();

        // 非数值上报（同属性）：metadata.value = "N/A"
        let content = RichContent::new(
            "Property Changed: temperature".to_string(),
            vec![ContentElement::Text {
                content: "Current value: N/A".to_string(),
                format: TextFormat::Plain,
            }],
        )
        .with_metadata(
            "property_id".to_string(),
            serde_json::Value::String("prop-ar".to_string()),
        )
        .with_metadata("value".to_string(), serde_json::Value::String("N/A".to_string()));
        let event = Event::new_device_event(
            ThingEventType::PropertyChange,
            EventLevel::Info,
            EventSource::device_property(
                "dev-ar".to_string(),
                "prop-ar".to_string(),
                "data_collector".to_string(),
            ),
            content,
        )
        .unwrap();
        handler.handle(&event).await.unwrap();

        let active_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-ar' AND is_resolved = 0")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(active_count, 1, "非数值读数不得误恢复活跃报警");
    }

    /// 报警文案（2026-09-16 修正）：中文统一格式 = 规则名：属性名 当前值 X（条件），
    /// 不再拼接英文事件标题（"Property Changed: dev - temperature"）。
    #[sqlx::test]
    async fn test_alarm_message_shows_rule_value_and_threshold(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name, workspace_id) VALUES ('dev-ar', 'AutoResolve Thing', 'ws-ar')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-ar', 'dev-ar', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, workspace_id, created_at, updated_at)
             VALUES ('rule-ar1', 'dev-ar', 'prop-ar', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', 'ws-ar', datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        handler
            .handle(&make_test_event("dev-ar", "prop-ar", "温度", 85.0, None))
            .await
            .unwrap();

        let msg: String = sqlx::query_scalar("SELECT alarm_message FROM thing_alarms WHERE thing_id = 'dev-ar'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(msg, "High Temp：温度 当前值 85（阈值 > 80）");
    }

    #[sqlx::test]
    async fn test_auto_resolve_sets_resolution_metadata(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name, workspace_id) VALUES ('dev-arm', 'Meta Thing', 'ws-arm')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-arm', 'dev-arm', 'humidity')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, notification_config, workspace_id, created_at, updated_at)
             VALUES ('rule-arm', 'dev-arm', 'prop-arm', 'High Humidity', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":70.0}', 'warning', 1, '{\"enabled\":false,\"channels\":[],\"recipients\":[],\"recovery_duration_secs\":0}', 'ws-arm', datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        // Trigger
        handler
            .handle(&make_test_event("dev-arm", "prop-arm", "humidity", 85.0, None))
            .await
            .unwrap();
        // Auto-resolve
        handler
            .handle(&make_test_event("dev-arm", "prop-arm", "humidity", 50.0, None))
            .await
            .unwrap();

        let row = sqlx::query("SELECT resolved_by, resolved_at, resolution_type FROM thing_alarms WHERE thing_id = 'dev-arm' AND is_resolved = 1")
            .fetch_one(&pool).await.unwrap();
        let resolved_by: Option<String> = row.get("resolved_by");
        let resolution_type: String = row.get("resolution_type");
        assert!(
            resolved_by.is_none(),
            "Auto-resolve should leave resolved_by NULL (no human actor)"
        );
        assert_eq!(
            resolution_type, "auto_resolved",
            "Auto-resolve should set resolution_type"
        );
    }

    /// --- Suppress duplicate test ---

    #[sqlx::test]
    async fn test_suppress_duplicate_no_duplicate_alarm(pool: sqlx::SqlitePool) {
        setup_full_schema(&pool).await;
        let db = Arc::new(Db::new(pool.clone()));

        sqlx::query("INSERT INTO things (id, name) VALUES ('dev-sd', 'Suppress Dev')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO thing_properties (id, thing_id, name) VALUES ('prop-sd', 'dev-sd', 'temperature')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO thing_alarm_rules (id, thing_id, property_id, rule_name, rule_type, condition_config, alarm_level, is_enabled, created_at, updated_at)
             VALUES ('rule-sd', 'dev-sd', 'prop-sd', 'High Temp', 'threshold', '{\"type\":\"threshold\",\"operator\":\"greater_than\",\"value\":80.0}', 'warning', 1, datetime('now'), datetime('now'))",
        ).execute(&pool).await.unwrap();

        let alarm_service = Arc::new(AlarmService::new(db.clone()));
        let notification_dispatcher = Arc::new(NotificationDispatcher::new(db.clone()));
        let handler = AlarmEventHandler::new(alarm_service.clone(), notification_dispatcher);

        // First trigger
        handler
            .handle(&make_test_event("dev-sd", "prop-sd", "temperature", 85.0, None))
            .await
            .unwrap();
        // Second identical trigger should suppress duplicate (same device+rule+level)
        handler
            .handle(&make_test_event("dev-sd", "prop-sd", "temperature", 90.0, None))
            .await
            .unwrap();

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE thing_id = 'dev-sd'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 1, "Should not create duplicate alarm for same device+rule");
    }

    /// thing_alarms.acknowledged_by / resolved_by 外键指向 users，测试要先有这个 actor。
    async fn seed_actor(pool: &sqlx::SqlitePool) -> String {
        sqlx::query("INSERT INTO users (id, username, password_hash) VALUES ('agent-actor', 'agent-actor', 'x')")
            .execute(pool)
            .await
            .unwrap();
        "agent-actor".to_string()
    }

    /// 建一条挂在 ws-default-001 下的告警（things 外键 + 状态按需要写入）。
    async fn seed_alarm(db: &Db, thing_id: &str, level: AlarmLevel, status: AlarmStatus) -> Alarm {
        sqlx::query(
            "INSERT INTO things (id, name, workspace_id, created_at, updated_at) \
             VALUES (?, ?, 'ws-default-001', '2026-01-01', '2026-01-01')",
        )
        .bind(thing_id)
        .bind(thing_id)
        .execute(db.pool())
        .await
        .unwrap();

        let mut alarm = Alarm::new(
            thing_id.to_string(),
            None,
            None,
            AlarmType::PropertyThreshold,
            level,
            format!("{thing_id} alarm"),
            None,
            None,
            Some("ws-default-001".to_string()),
        );
        alarm.status = status;
        db.insert_alarm(&alarm).await.unwrap();
        alarm
    }

    /// Legacy rows (workspace_id NULL) are readable through the thing-based
    /// fallback; writing must use the same resolution or the AI sees an alarm
    /// in `alarm_list` that it can never acknowledge.
    #[tokio::test]
    async fn test_acknowledge_legacy_alarm_resolves_workspace_from_thing() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;
        sqlx::query(
            "INSERT INTO things (id, name, workspace_id, created_at, updated_at) \
             VALUES ('dev-legacy','Legacy Dev','ws-default-001','2026-01-01','2026-01-01')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let alarm = Alarm::new(
            "dev-legacy".to_string(),
            None,
            None,
            AlarmType::PropertyThreshold,
            AlarmLevel::Warning,
            "legacy row".to_string(),
            None,
            None,
            None,
        );
        db.insert_alarm(&alarm).await.unwrap();

        let service = AlarmService::new(db.clone());
        service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor.clone()), "ws-default-001", None)
            .await
            .expect("legacy alarm must be acknowledgeable through its thing's workspace");

        let stored = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(stored.status, AlarmStatus::Acknowledged);
    }

    /// A repeated acknowledge is a no-op, not an error: the model retries after
    /// an interrupted turn and must not get "无效的报警状态转换".
    #[tokio::test]
    async fn test_reacknowledge_is_idempotent() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;
        sqlx::query(
            "INSERT INTO things (id, name, workspace_id, created_at, updated_at) \
             VALUES ('dev-ack','Ack Dev','ws-default-001','2026-01-01','2026-01-01')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let alarm = Alarm::new(
            "dev-ack".to_string(),
            None,
            None,
            AlarmType::PropertyThreshold,
            AlarmLevel::Warning,
            "ack twice".to_string(),
            None,
            None,
            Some("ws-default-001".to_string()),
        );
        db.insert_alarm(&alarm).await.unwrap();

        let service = AlarmService::new(db.clone());
        let first = service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor.clone()), "ws-default-001", None)
            .await
            .expect("first acknowledge");
        assert_eq!(first, AcknowledgeOutcome::Acknowledged);

        let second = service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor.clone()), "ws-default-001", None)
            .await
            .expect("second acknowledge is a no-op");
        assert_eq!(second, AcknowledgeOutcome::AlreadyAcknowledged);
    }

    /// 人工确认 = 认领：写入 assignee + 该等级的处理时限。
    #[tokio::test]
    async fn test_user_acknowledge_claims_alarm_and_sets_deadline() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;
        let alarm = seed_alarm(db.as_ref(), "dev-claim", AlarmLevel::Critical, AlarmStatus::Active).await;

        let service = AlarmService::new(db.clone());
        let before = Utc::now();
        service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor.clone()), "ws-default-001", None)
            .await
            .expect("acknowledge");

        let stored = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(stored.assignee_id.as_deref(), Some(actor.as_str()));
        assert_eq!(stored.acknowledged_actor, None);
        let deadline = stored.ack_deadline_at.expect("acknowledge sets a deadline");
        let expected = before + acknowledge_sla(&AlarmLevel::Critical);
        assert!(
            deadline >= expected && deadline < expected + Duration::seconds(5),
            "deadline {deadline} must sit within 5s of {expected}"
        );
    }

    /// AI / API Key 确认只标记已知晓：不认领，但时限照走——没人接手就会升级。
    #[tokio::test]
    async fn test_system_acknowledge_does_not_claim() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let alarm = seed_alarm(db.as_ref(), "dev-ai-ack", AlarmLevel::Warning, AlarmStatus::Active).await;

        let service = AlarmService::new(db.clone());
        service
            .acknowledge_alarm(
                &alarm.id,
                AcknowledgeActor::system("agent:main"),
                "ws-default-001",
                None,
            )
            .await
            .expect("acknowledge");

        let stored = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(stored.assignee_id, None, "AI acknowledge must not take the claim");
        assert_eq!(stored.acknowledged_actor.as_deref(), Some("agent:main"));
        assert_eq!(
            stored.acknowledgement.as_ref().map(|a| a.acknowledged_by.as_str()),
            Some("agent:main")
        );
        assert!(stored.ack_deadline_at.is_some());

        // users 外键：非用户 actor 不能写进 acknowledged_by。
        let acknowledged_by: Option<String> =
            sqlx::query_scalar("SELECT acknowledged_by FROM thing_alarms WHERE id = ?")
                .bind(&alarm.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(acknowledged_by, None);
    }

    /// AI 已确认、无人认领时，人工确认把这次确认升级为认领。
    #[tokio::test]
    async fn test_human_acknowledge_claims_after_system_acknowledgement() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;
        let alarm = seed_alarm(db.as_ref(), "dev-handover", AlarmLevel::Error, AlarmStatus::Active).await;

        let service = AlarmService::new(db.clone());
        service
            .acknowledge_alarm(
                &alarm.id,
                AcknowledgeActor::system("agent:main"),
                "ws-default-001",
                None,
            )
            .await
            .expect("system acknowledge");
        let outcome = service
            .acknowledge_alarm(
                &alarm.id,
                AcknowledgeActor::user(actor.clone()),
                "ws-default-001",
                Some("我来处理".to_string()),
            )
            .await
            .expect("human claim");

        assert_eq!(outcome, AcknowledgeOutcome::Acknowledged);
        let stored = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(stored.assignee_id.as_deref(), Some(actor.as_str()));
        assert_eq!(stored.acknowledged_actor, None);
        assert_eq!(
            stored.acknowledgement.as_ref().and_then(|a| a.note.as_deref()),
            Some("我来处理")
        );
    }

    /// 超时巡检：升级一次、标记 escalated_at，第二次不再升级。
    #[tokio::test]
    async fn test_breached_acknowledgement_escalates_once() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;

        let mut alarm = seed_alarm(
            db.as_ref(),
            "dev-breach",
            AlarmLevel::Warning,
            AlarmStatus::Acknowledged,
        )
        .await;
        alarm.acknowledgement = Some(Acknowledgement::new(actor.clone(), None));
        alarm.assignee_id = Some(actor.clone());
        alarm.ack_deadline_at = Some(Utc::now() - Duration::minutes(1));
        db.update_alarm(&alarm).await.unwrap();

        let service = AlarmService::new(db.clone());
        assert_eq!(service.escalate_breached_acknowledgements().await, 1);
        let stored = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert!(stored.escalated_at.is_some());
        assert_eq!(stored.assignee_id.as_deref(), Some(actor.as_str()));
        assert_eq!(service.escalate_breached_acknowledgements().await, 0, "只升级一次");
    }

    /// ③ 状态迁移写投递记录（渠道发送器是桩，如实记 Pending）。
    #[tokio::test]
    async fn test_acknowledge_records_transition_notification() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;

        let rule = AlarmRule::new(
            "高温确认通知".to_string(),
            None,
            None,
            None,
            RuleType::Threshold,
            AlarmCondition::Threshold {
                operator: ComparisonOperator::GreaterThan,
                value: 80.0,
                recovery_threshold: None,
            },
            AlarmLevel::Warning,
            NotificationConfig {
                enabled: true,
                channels: vec![NotificationChannelType::Webhook],
                recipients: vec!["ops@example.com".to_string()],
                ..Default::default()
            },
            "ws-default-001".to_string(),
        )
        .expect("rule");
        db.create_alarm_rule(&rule).await.unwrap();

        sqlx::query(
            "INSERT INTO things (id, name, workspace_id, created_at, updated_at) \
             VALUES ('dev-notify','dev-notify','ws-default-001','2026-01-01','2026-01-01')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let mut alarm = Alarm::new(
            "dev-notify".to_string(),
            None,
            Some(rule.id.clone()),
            AlarmType::PropertyThreshold,
            AlarmLevel::Warning,
            "notify me".to_string(),
            None,
            None,
            Some("ws-default-001".to_string()),
        );
        alarm.status = AlarmStatus::Active;
        db.insert_alarm(&alarm).await.unwrap();

        let service = AlarmService::new(db.clone());
        service.set_notification_dispatcher(Arc::new(NotificationDispatcher::new(db.clone())));
        service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor), "ws-default-001", None)
            .await
            .expect("acknowledge");

        let (method, status): (String, String) =
            sqlx::query_as("SELECT notification_method, status FROM notification_history WHERE event_id = ?")
                .bind(&alarm.id)
                .fetch_one(&pool)
                .await
                .expect("transition notification recorded");
        assert_eq!(method.to_lowercase(), "webhook");
        assert_eq!(status.to_lowercase(), "pending");
    }

    /// A resolved alarm cannot be acknowledged; the error stays a state
    /// transition (never masquerades as invalid arguments).
    #[tokio::test]
    async fn test_acknowledge_resolved_alarm_is_a_transition_error() {
        let (pool, db) = tinyiothub_storage::test_helpers::fixture_pool_with_db().await;
        let db = Arc::new(db);
        tinyiothub_storage::seed::seed_system(&db).await.unwrap();
        let actor = seed_actor(&pool).await;
        sqlx::query(
            "INSERT INTO things (id, name, workspace_id, created_at, updated_at) \
             VALUES ('dev-res','Res Dev','ws-default-001','2026-01-01','2026-01-01')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let mut alarm = Alarm::new(
            "dev-res".to_string(),
            None,
            None,
            AlarmType::PropertyThreshold,
            AlarmLevel::Critical,
            "already resolved".to_string(),
            None,
            None,
            Some("ws-default-001".to_string()),
        );
        alarm.resolution = Some(Resolution::new(actor.clone(), ResolutionType::Fixed, None));
        alarm.status = AlarmStatus::Resolved;
        db.insert_alarm(&alarm).await.unwrap();

        let service = AlarmService::new(db.clone());
        let error = service
            .acknowledge_alarm(&alarm.id, AcknowledgeActor::user(actor.clone()), "ws-default-001", None)
            .await
            .expect_err("resolved alarm must not be acknowledged");
        assert!(
            matches!(error, AlarmError::InvalidStatusTransition { .. }),
            "got {error:?}"
        );
    }
}
