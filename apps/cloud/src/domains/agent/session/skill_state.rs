//! 一轮里的技能执行顺序。
//!
//! Harness 要求「一次只执行一个技能」：加载 → 执行 → `complete_skill` 结算 → 下一个。
//! 顺序来自 TURN_BRIEF（见 `agenda.rs`）；本模块只负责状态机，不读文件、不发事件。
//!
//! 三个保证：
//! 1. 已有技能未结算时，加载另一个技能会被拒绝（`request` 返回当前 active）。
//! 2. `finish` 自动把下一个待执行技能设为 active，调用方据此把技能正文直接回灌给模型。
//! 3. 失败/阻塞/跳过都算结算，自动继续下一个，不会卡住整轮。

use std::collections::HashMap;
use std::sync::Mutex;

use tinyiothub_agent::harness::{AgendaItem, AgendaStatus};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillEntry {
    pub key: String,
    pub title: String,
}

impl SkillEntry {
    pub fn new(key: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            title: title.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillOutcome {
    Completed,
    Skipped,
    Blocked,
}

impl SkillOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Skipped => "skipped",
            Self::Blocked => "blocked",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "skipped" | "skip" => Self::Skipped,
            "blocked" | "block" => Self::Blocked,
            _ => Self::Completed,
        }
    }
}

#[derive(Debug, Clone)]
pub struct FinishedSkill {
    pub entry: SkillEntry,
    pub outcome: SkillOutcome,
    pub summary: String,
}

#[derive(Debug, Clone, Default)]
pub struct FinishResult {
    pub finished: Option<FinishedSkill>,
    pub next: Option<SkillEntry>,
}

/// Why a load request was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestBlock {
    /// Another skill is still active; it must be settled first.
    Active(SkillEntry),
    /// Agenda order: the returned skill must run first.
    OutOfOrder(SkillEntry),
}

#[derive(Debug, Default)]
struct TurnSkills {
    order: Vec<SkillEntry>,
    active: Option<SkillEntry>,
    finished: Vec<FinishedSkill>,
    /// The active skill produced at least one real tool result.
    work: bool,
    /// Wake turns load agenda skills in order; chat turns do not.
    enforce_order: bool,
    /// Tools the active skill declared in `tools:`; `None` = no declaration.
    active_tools: Option<Vec<String>>,
    /// A device write happened and has not been read back yet.
    pending_write: Option<PendingWrite>,
    /// Approval ids the active skill's writes were approved under.
    approvals: Vec<String>,
    /// Effect ids the active skill's writes produced.
    effects: Vec<String>,
}

/// Evidence bound to a settled skill, emitted with `skill/completed`.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct SkillEvidence {
    pub approvals: Vec<String>,
    pub effects: Vec<String>,
}

/// The write still owes a read of the same device; `None` when the write
/// named no single device.
#[derive(Debug, Clone)]
struct PendingWrite {
    device: Option<String>,
}

impl TurnSkills {
    fn next_pending(&self) -> Option<SkillEntry> {
        let active = self.active.as_ref().map(|entry| &entry.key);
        self.order
            .iter()
            .find(|entry| Some(&entry.key) != active && !self.finished.iter().any(|done| done.entry.key == entry.key))
            .cloned()
    }

    fn is_finished(&self, key: &str) -> bool {
        self.finished.iter().any(|done| done.entry.key == key)
    }
}

/// 按 session 保存的技能状态机。进程内共享，工具层和 runner 都拿同一个实例。
///
/// 状态是「每轮」的：runner 在 turn 开始重置、结束清理。进程重启会中断该轮，
/// 新轮次从 TURN_BRIEF 重新开始，所以这里不做持久化。
#[derive(Debug, Default)]
pub struct SkillState {
    turns: Mutex<HashMap<String, TurnSkills>>,
}

impl SkillState {
    pub fn new() -> Self {
        Self::default()
    }

    fn with_turn<T>(&self, session_key: &str, f: impl FnOnce(&mut TurnSkills) -> T) -> T {
        let mut guard = self.turns.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = guard.entry(session_key.to_string()).or_default();
        f(entry)
    }

    /// 轮次开始：写入 TURN_BRIEF 的技能顺序，清空上一轮状态。
    pub fn begin(&self, session_key: &str, order: Vec<SkillEntry>, enforce_order: bool) {
        if session_key.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            *turn = TurnSkills {
                order,
                enforce_order,
                ..TurnSkills::default()
            };
        });
    }

    /// Resume a carried plan: terminal items start as finished, and every
    /// unfinished item is loaded again by the model (nothing is assumed done).
    pub fn begin_resumed(
        &self,
        session_key: &str,
        order: Vec<SkillEntry>,
        carried: &[AgendaItem],
        enforce_order: bool,
    ) {
        if session_key.is_empty() {
            return;
        }
        let finished: Vec<FinishedSkill> = carried
            .iter()
            .filter_map(|item| {
                let outcome = match item.status {
                    AgendaStatus::Completed => Some(SkillOutcome::Completed),
                    AgendaStatus::Skipped => Some(SkillOutcome::Skipped),
                    AgendaStatus::Blocked => Some(SkillOutcome::Blocked),
                    _ => None,
                }?;
                Some(FinishedSkill {
                    entry: SkillEntry::new(item.key.clone(), item.label.clone()),
                    outcome,
                    summary: String::new(),
                })
            })
            .collect();
        self.with_turn(session_key, |turn| {
            *turn = TurnSkills {
                order,
                active: None,
                finished,
                work: false,
                enforce_order,
                active_tools: None,
                pending_write: None,
                approvals: Vec::new(),
                effects: Vec::new(),
            };
        });
    }

    /// 轮次结束：释放该 session 的状态。
    pub fn end(&self, session_key: &str) {
        let mut guard = self.turns.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(session_key);
    }

    pub fn active(&self, session_key: &str) -> Option<SkillEntry> {
        if session_key.is_empty() {
            return None;
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .and_then(|turn| turn.active.clone())
    }

    pub fn pending(&self, session_key: &str) -> Vec<SkillEntry> {
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .map(|turn| {
                turn.order
                    .iter()
                    .filter(|entry| {
                        Some(&entry.key) != turn.active.as_ref().map(|active| &active.key)
                            && !turn.is_finished(&entry.key)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    /// 申请加载一个技能。
    ///
    /// 已有别的技能在跑 → `RequestBlock::Active`；空闲时，Agenda 里的技能必须
    /// 按 Agenda 顺序加载，抢先加载后面的技能 → `RequestBlock::OutOfOrder`。
    /// Agenda 之外的技能（用户 `/skill-name`、可视化等）不受顺序限制。
    pub fn request(&self, session_key: &str, key: &str, title: &str) -> Result<(), RequestBlock> {
        if session_key.is_empty() {
            return Ok(());
        }
        self.with_turn(session_key, |turn| {
            if let Some(active) = &turn.active {
                if active.key == key {
                    return Ok(());
                }
                return Err(RequestBlock::Active(active.clone()));
            }
            let in_order = turn.order.iter().any(|item| item.key == key);
            if turn.enforce_order
                && in_order
                && let Some(first) = turn.next_pending()
                && first.key != key
            {
                return Err(RequestBlock::OutOfOrder(first));
            }
            let entry = turn
                .order
                .iter()
                .find(|item| item.key == key)
                .cloned()
                .unwrap_or_else(|| SkillEntry::new(key, title));
            turn.active = Some(SkillEntry {
                key: entry.key.clone(),
                title: if entry.title.is_empty() {
                    title.to_string()
                } else {
                    entry.title
                },
            });
            turn.work = false;
            turn.active_tools = None;
            turn.pending_write = None;
            turn.approvals.clear();
            turn.effects.clear();
            Ok(())
        })
    }

    /// Record the tools the active skill declares. Called when the skill body
    /// is loaded; `None` means the skill made no declaration.
    pub fn set_active_tools(&self, session_key: &str, tools: Option<Vec<String>>) {
        if session_key.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            turn.active_tools = tools;
        });
    }

    /// The active skill's declared tools, when it declared any.
    pub fn active_tools(&self, session_key: &str) -> Option<Vec<String>> {
        if session_key.is_empty() {
            return None;
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .and_then(|turn| turn.active_tools.clone())
    }

    /// A device write succeeded; the skill now owes a read-back of that device.
    pub fn mark_write(&self, session_key: &str, device: Option<&str>) {
        if session_key.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            if turn.active.is_some() {
                turn.work = true;
                turn.pending_write = Some(PendingWrite {
                    device: device.map(str::to_string),
                });
            }
        });
    }

    /// A successful read; it clears a pending write only when it targets the
    /// same device (or the write named neither).
    pub fn mark_read(&self, session_key: &str, device: Option<&str>) {
        if session_key.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            if turn.active.is_some() {
                turn.work = true;
                if let Some(pending) = &turn.pending_write {
                    let verified = match (&pending.device, device) {
                        (Some(expected), Some(actual)) => expected == actual,
                        (Some(_), None) => false,
                        (None, _) => true,
                    };
                    if verified {
                        turn.pending_write = None;
                    }
                }
            }
        });
    }

    /// Record that the active skill's write was approved under `approval_id`.
    pub fn record_approval(&self, session_key: &str, approval_id: &str) {
        if session_key.is_empty() || approval_id.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            if turn.active.is_some() && !turn.approvals.iter().any(|id| id == approval_id) {
                turn.approvals.push(approval_id.to_string());
            }
        });
    }

    /// Record an Effect id observed in the tool result of the active skill.
    pub fn record_effect(&self, session_key: &str, effect_id: &str) {
        if session_key.is_empty() || effect_id.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            if turn.active.is_some() && !turn.effects.iter().any(|id| id == effect_id) {
                turn.effects.push(effect_id.to_string());
            }
        });
    }

    /// Approval and Effect references accumulated by the active skill.
    pub fn evidence(&self, session_key: &str) -> SkillEvidence {
        if session_key.is_empty() {
            return SkillEvidence::default();
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .map(|turn| SkillEvidence {
                approvals: turn.approvals.clone(),
                effects: turn.effects.clone(),
            })
            .unwrap_or_default()
    }

    /// A device write is still waiting for a successful read-back.
    pub fn has_pending_write(&self, session_key: &str) -> bool {
        if session_key.is_empty() {
            return false;
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .is_some_and(|turn| turn.pending_write.is_some())
    }

    /// The device the pending write targeted, for the rejection message.
    pub fn pending_write_device(&self, session_key: &str) -> Option<String> {
        if session_key.is_empty() {
            return None;
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .and_then(|turn| turn.pending_write.as_ref())
            .and_then(|pending| pending.device.clone())
    }

    /// Whether the active skill has produced at least one tool result.
    pub fn has_work(&self, session_key: &str) -> bool {
        if session_key.is_empty() {
            return false;
        }
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .is_some_and(|turn| turn.work)
    }

    /// 加载失败时回滚，避免把不存在的技能锁成 active。
    pub fn cancel(&self, session_key: &str, key: &str) {
        if session_key.is_empty() {
            return;
        }
        self.with_turn(session_key, |turn| {
            if turn.active.as_ref().is_some_and(|active| active.key == key) {
                turn.active = None;
            }
        });
    }

    /// The agenda implied by this turn's skill state.
    ///
    /// This is the single source the runner uses for `agenda/set|update` and
    /// for the turn outcome: no second in-memory agenda copy.
    pub fn agenda(&self, session_key: &str) -> Vec<AgendaItem> {
        if session_key.is_empty() {
            return Vec::new();
        }
        let guard = self.turns.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(turn) = guard.get(session_key) else {
            return Vec::new();
        };
        turn.order
            .iter()
            .map(|entry| {
                let status = if turn.active.as_ref().is_some_and(|active| active.key == entry.key) {
                    AgendaStatus::InProgress
                } else if let Some(done) = turn.finished.iter().find(|done| done.entry.key == entry.key) {
                    match done.outcome {
                        SkillOutcome::Completed => AgendaStatus::Completed,
                        SkillOutcome::Skipped => AgendaStatus::Skipped,
                        SkillOutcome::Blocked => AgendaStatus::Blocked,
                    }
                } else {
                    AgendaStatus::Pending
                };
                AgendaItem {
                    key: entry.key.clone(),
                    label: entry.title.clone(),
                    status,
                }
            })
            .collect()
    }

    /// 结算当前技能，并自动把下一个待执行技能设为 active。
    pub fn finish(&self, session_key: &str, outcome: SkillOutcome, summary: &str) -> FinishResult {
        if session_key.is_empty() {
            return FinishResult::default();
        }
        self.with_turn(session_key, |turn| {
            // 没有正在执行的技能时只做无操作结算，绝不能顺手把第一个技能「启动」了：
            // 新轮次开头模型常误调 complete_skill，那会把巡检凭空加载一次。
            let Some(entry) = turn.active.take() else {
                return FinishResult::default();
            };
            let finished = Some(FinishedSkill {
                entry,
                outcome,
                summary: summary.to_string(),
            });
            if let Some(done) = &finished {
                turn.finished.push(done.clone());
            }
            let next = turn.next_pending();
            turn.active = next.clone();
            turn.work = false;
            turn.active_tools = None;
            turn.pending_write = None;
            turn.approvals.clear();
            turn.effects.clear();
            FinishResult { finished, next }
        })
    }

    /// 最近一次结算的技能（runner 用它把 agenda 标完成/跳过/阻塞）。
    pub fn last_finished(&self, session_key: &str) -> Option<FinishedSkill> {
        self.finished(session_key).last().cloned()
    }

    /// 当前轮次里已经结算的技能 key（测试与观测用）。
    pub fn finished(&self, session_key: &str) -> Vec<FinishedSkill> {
        self.turns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(session_key)
            .map(|turn| turn.finished.clone())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order() -> Vec<SkillEntry> {
        vec![
            SkillEntry::new("inspection", "巡检"),
            SkillEntry::new("video-inspection", "视频巡检"),
            SkillEntry::new("alarm-management", "告警管理"),
        ]
    }

    #[test]
    fn one_skill_at_a_time() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        assert!(seq.request("s", "inspection", "巡检").is_ok());
        // 第二个技能必须等结算
        let err = seq.request("s", "video-inspection", "视频巡检").unwrap_err();
        assert_eq!(err, RequestBlock::Active(SkillEntry::new("inspection", "巡检")));
        // 重复加载同一个技能允许
        assert!(seq.request("s", "inspection", "巡检").is_ok());
    }

    #[test]
    fn finish_advances_automatically() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        let result = seq.finish("s", SkillOutcome::Completed, "12 台设备正常");
        assert_eq!(result.finished.unwrap().entry.key, "inspection");
        assert_eq!(result.next.unwrap().key, "video-inspection");
        // 下一个已经是 active，可以直接执行，不需要再 get_skill
        assert_eq!(seq.active("s").unwrap().key, "video-inspection");
        assert!(seq.request("s", "video-inspection", "视频巡检").is_ok());
    }

    #[test]
    fn blocked_and_skipped_continue_to_next() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        let skipped = seq.finish("s", SkillOutcome::Blocked, "逆变器无响应");
        assert_eq!(skipped.next.unwrap().key, "video-inspection");
        let blocked = seq.finish("s", SkillOutcome::Skipped, "跳过");
        assert_eq!(blocked.next.unwrap().key, "alarm-management");
        let last = seq.finish("s", SkillOutcome::Completed, "完成");
        assert!(last.next.is_none());
        assert_eq!(seq.pending("s").len(), 0);
        assert_eq!(seq.finished("s").len(), 3);
    }

    #[test]
    fn out_of_order_agenda_load_is_rejected_when_idle() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        let err = seq.request("s", "alarm-management", "告警管理").unwrap_err();
        assert_eq!(err, RequestBlock::OutOfOrder(SkillEntry::new("inspection", "巡检")));
        // 拒绝不会把任何技能锁成 active
        assert!(seq.active("s").is_none());
        // Agenda 之外的技能不受顺序限制
        assert!(seq.request("s", "visualization", "可视化").is_ok());
    }

    #[test]
    fn begin_resumed_keeps_settled_items_and_restarts_interrupted_work() {
        use tinyiothub_agent::harness::AgendaStatus;

        let seq = SkillState::new();
        let carried = vec![
            AgendaItem {
                key: "inspection".into(),
                label: "设备巡检".into(),
                status: AgendaStatus::Completed,
            },
            AgendaItem {
                key: "video-inspection".into(),
                label: "视频巡检".into(),
                status: AgendaStatus::InProgress,
            },
            AgendaItem {
                key: "energy-saving".into(),
                label: "节能分析".into(),
                status: AgendaStatus::Pending,
            },
        ];
        seq.begin_resumed(
            "s",
            carried
                .iter()
                .map(|item| SkillEntry::new(item.key.clone(), item.label.clone()))
                .collect(),
            &carried,
            true,
        );
        let agenda = seq.agenda("s");
        assert_eq!(agenda[0].status, AgendaStatus::Completed);
        assert_eq!(agenda[1].status, AgendaStatus::Pending, "interrupted work restarts");
        assert_eq!(agenda[2].status, AgendaStatus::Pending);
        assert_eq!(
            seq.request("s", "energy-saving", "节能分析").unwrap_err(),
            RequestBlock::OutOfOrder(SkillEntry::new("video-inspection", "视频巡检"))
        );
        assert!(seq.request("s", "video-inspection", "视频巡检").is_ok());
    }

    #[test]
    fn agenda_reflects_started_settled_and_pending_skills() {
        use tinyiothub_agent::harness::AgendaStatus;

        let seq = SkillState::new();
        seq.begin("s", order(), true);
        assert!(seq.agenda("s").iter().all(|item| item.status == AgendaStatus::Pending));

        seq.request("s", "inspection", "巡检").unwrap();
        assert_eq!(seq.agenda("s")[0].status, AgendaStatus::InProgress);

        seq.finish("s", SkillOutcome::Completed, "完成");
        let agenda = seq.agenda("s");
        assert_eq!(agenda[0].status, AgendaStatus::Completed);
        assert_eq!(agenda[1].status, AgendaStatus::InProgress);
        assert_eq!(agenda[2].status, AgendaStatus::Pending);

        seq.finish("s", SkillOutcome::Blocked, "设备无响应");
        assert_eq!(seq.agenda("s")[1].status, AgendaStatus::Blocked);
        seq.finish("s", SkillOutcome::Skipped, "不需要");
        assert_eq!(seq.agenda("s")[2].status, AgendaStatus::Skipped);
    }

    #[test]
    fn write_requires_a_read_back_before_the_skill_can_settle() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        assert!(!seq.has_pending_write("s"));
        seq.mark_write("s", Some("dev-1"));
        assert!(seq.has_work("s"));
        assert!(seq.has_pending_write("s"));

        // A read of another device, or a read without a device, does not verify.
        seq.mark_read("s", Some("dev-2"));
        assert!(seq.has_pending_write("s"));
        seq.mark_read("s", None);
        assert!(seq.has_pending_write("s"));

        seq.mark_read("s", Some("dev-1"));
        assert!(!seq.has_pending_write("s"));
        seq.finish("s", SkillOutcome::Completed, "回读一致");
    }

    #[test]
    fn a_write_without_a_device_is_cleared_by_any_read() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        seq.mark_write("s", None);
        seq.mark_read("s", Some("dev-1"));
        assert!(!seq.has_pending_write("s"));
    }

    #[test]
    fn evidence_keeps_approvals_and_effects_until_the_skill_settles() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        seq.record_approval("s", "approval-1");
        seq.record_approval("s", "approval-1");
        seq.record_effect("s", "effect-1");
        let evidence = seq.evidence("s");
        assert_eq!(evidence.approvals, vec!["approval-1"]);
        assert_eq!(evidence.effects, vec!["effect-1"]);
        seq.finish("s", SkillOutcome::Completed, "完成");
        let evidence = seq.evidence("s");
        assert!(evidence.approvals.is_empty());
        assert!(evidence.effects.is_empty());
    }

    #[test]
    fn work_is_scoped_to_the_active_skill() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        assert!(!seq.has_work("s"));
        seq.mark_read("s", None);
        assert!(seq.has_work("s"));
        seq.finish("s", SkillOutcome::Completed, "完成");
        assert!(
            !seq.has_work("s"),
            "the next skill starts without the previous skill's evidence"
        );
    }

    #[test]
    fn ad_hoc_skill_outside_brief_is_allowed() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        assert!(seq.request("s", "troubleshooting", "故障排查").is_ok());
    }

    #[test]
    fn finish_without_active_is_a_no_op() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        let result = seq.finish("s", SkillOutcome::Completed, "");
        assert!(result.finished.is_none());
        assert!(result.next.is_none());
        assert!(seq.active("s").is_none());
    }

    #[test]
    fn failed_load_can_be_cancelled() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        seq.cancel("s", "inspection");
        assert!(seq.active("s").is_none());
        assert!(seq.request("s", "inspection", "巡检").is_ok());
    }

    #[test]
    fn end_clears_state() {
        let seq = SkillState::new();
        seq.begin("s", order(), true);
        seq.request("s", "inspection", "巡检").unwrap();
        seq.end("s");
        assert!(seq.active("s").is_none());
        assert!(seq.pending("s").is_empty());
    }
}
