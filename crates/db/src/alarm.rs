//! Alarm 持久化：报警记录（P-集中化 E2，自 alarm crate 迁入；Task 11 拆出 alarm_rule.rs）。
//!
//! 类型随 repo 住 db（方案 B）：Alarm 及嵌入枚举为 DB 行类型；规则侧类型
//! （AlarmRule/RuleType/AlarmCondition 等）见 alarm_rule.rs，消费方直接引用该模块路径。

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::database::Db;
use crate::error::{DbError, Result};

// ──────────────────────────────────────────────
// 持久化类型（DB 行）— 自 alarm/types.rs 迁入
// ──────────────────────────────────────────────

/// 报警级别
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlarmLevel {
    Info,
    Warning,
    Error,
    Critical,
}

impl AlarmLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            AlarmLevel::Info => "info",
            AlarmLevel::Warning => "warning",
            AlarmLevel::Error => "error",
            AlarmLevel::Critical => "critical",
        }
    }

    pub fn parse_str(s: &str) -> Option<Self> {
        match s.to_lowercase().as_str() {
            "info" => Some(AlarmLevel::Info),
            "warning" => Some(AlarmLevel::Warning),
            "error" => Some(AlarmLevel::Error),
            "critical" => Some(AlarmLevel::Critical),
            _ => None,
        }
    }

    pub fn to_event_level(&self) -> tinyiothub_core::models::event::EventLevel {
        match self {
            AlarmLevel::Info => tinyiothub_core::models::event::EventLevel::Info,
            AlarmLevel::Warning => tinyiothub_core::models::event::EventLevel::Warning,
            AlarmLevel::Error => tinyiothub_core::models::event::EventLevel::Error,
            AlarmLevel::Critical => tinyiothub_core::models::event::EventLevel::Critical,
        }
    }

    pub fn from_event_level(level: &tinyiothub_core::models::event::EventLevel) -> Self {
        match level {
            tinyiothub_core::models::event::EventLevel::Debug => AlarmLevel::Info,
            tinyiothub_core::models::event::EventLevel::Info => AlarmLevel::Info,
            tinyiothub_core::models::event::EventLevel::Warning => AlarmLevel::Warning,
            tinyiothub_core::models::event::EventLevel::Error => AlarmLevel::Error,
            tinyiothub_core::models::event::EventLevel::Critical => AlarmLevel::Critical,
        }
    }

    pub fn priority(&self) -> u8 {
        match self {
            AlarmLevel::Info => 1,
            AlarmLevel::Warning => 2,
            AlarmLevel::Error => 3,
            AlarmLevel::Critical => 4,
        }
    }
}

impl std::fmt::Display for AlarmLevel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}

/// 报警状态
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlarmStatus {
    Active,
    Acknowledged,
    Resolved,
    Suppressed,
}

impl AlarmStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            AlarmStatus::Active => "active",
            AlarmStatus::Acknowledged => "acknowledged",
            AlarmStatus::Resolved => "resolved",
            AlarmStatus::Suppressed => "suppressed",
        }
    }

    pub fn parse_str(s: &str) -> Option<Self> {
        match s.to_lowercase().as_str() {
            "active" => Some(AlarmStatus::Active),
            "acknowledged" => Some(AlarmStatus::Acknowledged),
            "resolved" => Some(AlarmStatus::Resolved),
            "suppressed" => Some(AlarmStatus::Suppressed),
            _ => None,
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(self, AlarmStatus::Active | AlarmStatus::Acknowledged)
    }

    pub fn is_resolved(&self) -> bool {
        matches!(self, AlarmStatus::Resolved)
    }
}

impl std::fmt::Display for AlarmStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}

/// 报警类型
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AlarmType {
    DeviceOffline,
    DeviceError,
    PropertyThreshold,
    PropertyAnomaly,
    CommandFailed,
    Custom { name: String },
}

impl AlarmType {
    pub fn as_str(&self) -> String {
        match self {
            AlarmType::DeviceOffline => "device_offline".to_string(),
            AlarmType::DeviceError => "device_error".to_string(),
            AlarmType::PropertyThreshold => "property_threshold".to_string(),
            AlarmType::PropertyAnomaly => "property_anomaly".to_string(),
            AlarmType::CommandFailed => "command_failed".to_string(),
            AlarmType::Custom { name } => format!("custom_{}", name),
        }
    }

    pub fn parse_str(s: &str) -> Self {
        match s {
            "device_offline" => AlarmType::DeviceOffline,
            "device_error" => AlarmType::DeviceError,
            "property_threshold" => AlarmType::PropertyThreshold,
            "property_anomaly" => AlarmType::PropertyAnomaly,
            "command_failed" => AlarmType::CommandFailed,
            s if s.starts_with("custom_") => AlarmType::Custom {
                name: s.strip_prefix("custom_").unwrap_or(s).to_string(),
            },
            _ => AlarmType::Custom { name: s.to_string() },
        }
    }
}

impl std::fmt::Display for AlarmType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}

/// 确认信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Acknowledgement {
    pub acknowledged_by: String,
    pub acknowledged_at: DateTime<Utc>,
    pub note: Option<String>,
}

impl Acknowledgement {
    pub fn new(user_id: String, note: Option<String>) -> Self {
        Self {
            acknowledged_by: user_id,
            acknowledged_at: Utc::now(),
            note,
        }
    }
}

/// 解决信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resolution {
    pub resolved_by: String,
    pub resolved_at: DateTime<Utc>,
    pub note: Option<String>,
    pub resolution_type: ResolutionType,
}

impl Resolution {
    pub fn new(user_id: String, resolution_type: ResolutionType, note: Option<String>) -> Self {
        Self {
            resolved_by: user_id,
            resolved_at: Utc::now(),
            note,
            resolution_type,
        }
    }
}

/// 解决方式
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolutionType {
    Fixed,
    FalseAlarm,
    Ignored,
    AutoResolved,
}

impl ResolutionType {
    pub fn as_str(&self) -> &'static str {
        match self {
            ResolutionType::Fixed => "fixed",
            ResolutionType::FalseAlarm => "false_alarm",
            ResolutionType::Ignored => "ignored",
            ResolutionType::AutoResolved => "auto_resolved",
        }
    }
}

impl std::str::FromStr for ResolutionType {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s {
            "Fixed" => Ok(ResolutionType::Fixed),
            "FalseAlarm" => Ok(ResolutionType::FalseAlarm),
            "Ignored" => Ok(ResolutionType::Ignored),
            "AutoResolved" => Ok(ResolutionType::AutoResolved),
            _ => Err(format!("invalid resolution type: {}", s)),
        }
    }
}

// ============================================================================
// Entities
// ============================================================================

/// 报警实例实体
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Alarm {
    pub id: String,
    pub thing_id: String,
    pub property_id: Option<String>,
    pub rule_id: Option<String>,
    pub alarm_type: AlarmType,
    pub alarm_level: AlarmLevel,
    pub message: String,
    pub alarm_value: Option<String>,
    pub threshold_value: Option<String>,
    pub alarm_time: DateTime<Utc>,
    pub status: AlarmStatus,
    pub acknowledgement: Option<Acknowledgement>,
    pub resolution: Option<Resolution>,
    pub workspace_id: Option<String>,
    /// 认领人（users.id）；人工确认即认领，AI/API Key 确认不认领。
    pub assignee_id: Option<String>,
    /// 确认后的处理时限；超时由巡检器升级。
    pub ack_deadline_at: Option<DateTime<Utc>>,
    /// 超时升级发生的时间（只升级一次）。
    pub escalated_at: Option<DateTime<Utc>>,
    /// 非用户 actor（`agent:main` / `api_key:xxx`）。此时数据库里的
    /// `acknowledged_by` 为 NULL，取值为本字段，以保住 users 外键。
    pub acknowledged_actor: Option<String>,
    pub created_at: DateTime<Utc>,
}

impl Alarm {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        thing_id: String,
        property_id: Option<String>,
        rule_id: Option<String>,
        alarm_type: AlarmType,
        alarm_level: AlarmLevel,
        message: String,
        alarm_value: Option<String>,
        threshold_value: Option<String>,
        workspace_id: Option<String>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            thing_id,
            property_id,
            rule_id,
            alarm_type,
            alarm_level,
            message,
            alarm_value,
            threshold_value,
            alarm_time: now,
            status: AlarmStatus::Active,
            acknowledgement: None,
            resolution: None,
            workspace_id,
            assignee_id: None,
            ack_deadline_at: None,
            escalated_at: None,
            acknowledged_actor: None,
            created_at: now,
        }
    }

    pub fn acknowledge(&mut self, user_id: String, note: Option<String>) -> Result<()> {
        if self.status != AlarmStatus::Active {
            return Err(DbError::Validation {
                message: format!("无效的报警状态转换: 从 {} 到 {}", self.status.as_str(), "acknowledged"),
            });
        }
        self.acknowledgement = Some(Acknowledgement::new(user_id, note));
        self.status = AlarmStatus::Acknowledged;
        Ok(())
    }

    pub fn resolve(&mut self, user_id: String, resolution_type: ResolutionType, note: Option<String>) -> Result<()> {
        if !matches!(self.status, AlarmStatus::Active | AlarmStatus::Acknowledged) {
            return Err(DbError::Validation {
                message: format!("无效的报警状态转换: 从 {} 到 {}", self.status.as_str(), "resolved"),
            });
        }
        self.resolution = Some(Resolution::new(user_id, resolution_type, note));
        self.status = AlarmStatus::Resolved;
        Ok(())
    }

    pub fn suppress(&mut self) -> Result<()> {
        if self.status != AlarmStatus::Active {
            return Err(DbError::Validation {
                message: format!("无效的报警状态转换: 从 {} 到 {}", self.status.as_str(), "suppressed"),
            });
        }
        self.status = AlarmStatus::Suppressed;
        Ok(())
    }

    /// 解除抑制（Suppressed → Active）：AI 误判 noise 的人工纠正路径
    ///（F-C/T-17：✕ 反馈后报警必须可恢复）。
    pub fn unsuppress(&mut self) -> Result<()> {
        if self.status != AlarmStatus::Suppressed {
            return Err(DbError::Validation {
                message: format!(
                    "无效的报警状态转换: 从 {} 到 {}",
                    self.status.as_str(),
                    "active(unsuppress)"
                ),
            });
        }
        self.status = AlarmStatus::Active;
        Ok(())
    }

    pub fn can_acknowledge(&self) -> bool {
        self.status == AlarmStatus::Active
    }

    pub fn can_resolve(&self) -> bool {
        matches!(self.status, AlarmStatus::Active | AlarmStatus::Acknowledged)
    }

    pub fn is_active(&self) -> bool {
        self.status.is_active()
    }
}

// ──────────────────────────────────────────────
// Repositories
// ──────────────────────────────────────────────

/// 报警查询条件
#[derive(Debug, Clone, Default)]
pub struct AlarmQueryCriteria {
    pub workspace_id: Option<String>,
    pub thing_ids: Option<Vec<String>>,
    pub property_ids: Option<Vec<String>>,
    pub alarm_levels: Option<Vec<AlarmLevel>>,
    pub alarm_types: Option<Vec<AlarmType>>,
    pub statuses: Option<Vec<AlarmStatus>>,
    pub time_range: Option<TimeRange>,
    pub sort_by: Option<String>,
    pub sort_order: Option<SortOrder>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

/// 时间范围
#[derive(Debug, Clone)]
pub struct TimeRange {
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
}

/// 排序顺序
#[derive(Debug, Clone, Copy)]
pub enum SortOrder {
    Asc,
    Desc,
}

/// Parse a datetime string from the database, handling both RFC3339 and SQLite formats.
pub(crate) fn parse_db_datetime(s: &str) -> std::result::Result<DateTime<Utc>, String> {
    // Try RFC3339 first (format used by new code)
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(dt.with_timezone(&Utc));
    }
    // Try SQLite datetime format: "YYYY-MM-DD HH:MM:SS"
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        return Ok(dt.and_utc());
    }
    // Try ISO 8601 with 'T' separator but no timezone
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S") {
        return Ok(dt.and_utc());
    }
    Err(format!("unrecognized datetime format: {}", s))
}

// ============================================================================
// SQLite 查询函数（pub(crate) 自由函数 + Db 门面委托）
// ============================================================================

fn row_to_alarm(row: sqlx::sqlite::SqliteRow) -> Result<Alarm> {
    use sqlx::Row;

    let id: String = row.get("id");
    let thing_id: String = row.get("thing_id");
    let property_id: Option<String> = row.get("property_id");
    let rule_id: Option<String> = row.get("rule_id");
    let alarm_level_str: String = row.get("alarm_level");
    let message: String = row.get("alarm_message");
    let alarm_value: Option<String> = row.get("alarm_value");
    let threshold_value: Option<String> = row.get("threshold_value");
    let alarm_time_str: String = row.get("alarm_time");
    let is_acknowledged: bool = row.get("is_acknowledged");
    let acknowledged_by: Option<String> = row.get("acknowledged_by");
    let acknowledged_actor: Option<String> = row.get("acknowledged_actor");
    let assignee_id: Option<String> = row.get("assignee_id");
    let ack_deadline_at = row
        .get::<Option<String>, _>("ack_deadline_at")
        .and_then(|value| parse_db_datetime(&value).ok());
    let escalated_at = row
        .get::<Option<String>, _>("escalated_at")
        .and_then(|value| parse_db_datetime(&value).ok());
    let acknowledged_at_str: Option<String> = row.get("acknowledged_at");
    let acknowledged_note: Option<String> = row.get("acknowledged_note");
    let is_resolved: bool = row.get("is_resolved");
    let is_suppressed: bool = row.get("is_suppressed");
    let resolved_by: Option<String> = row.get("resolved_by");
    let resolved_at_str: Option<String> = row.get("resolved_at");
    let resolved_note: Option<String> = row.get("resolved_note");
    let created_at_str: String = row.get("created_at");
    let workspace_id: Option<String> = row.get("workspace_id");

    let alarm_level = AlarmLevel::parse_str(&alarm_level_str).ok_or_else(|| DbError::Validation {
        message: format!("Unknown alarm level: {}", alarm_level_str),
    })?;

    let alarm_type = AlarmType::PropertyThreshold;

    let alarm_time = parse_db_datetime(&alarm_time_str).unwrap_or_else(|e| {
        tracing::warn!(alarm_id = %id, alarm_time = %alarm_time_str, error = %e, "Parse alarm_time failed, using now");
        Utc::now()
    });

    let created_at = parse_db_datetime(&created_at_str).unwrap_or_else(|e| {
        tracing::warn!(alarm_id = %id, created_at = %created_at_str, error = %e, "Parse created_at failed, using now");
        Utc::now()
    });

    let acknowledgement = if is_acknowledged {
        let acknowledged_at = acknowledged_at_str.as_ref().and_then(|s| parse_db_datetime(s).ok());

        Some(Acknowledgement {
            // 非用户 actor 的确认人记在 acknowledged_actor（acknowledged_by 受
            // users 外键约束，写不进去），读出时合成同一个名字。
            acknowledged_by: acknowledged_by
                .or_else(|| acknowledged_actor.clone())
                .unwrap_or_default(),
            acknowledged_at: acknowledged_at.unwrap_or_else(Utc::now),
            note: acknowledged_note,
        })
    } else {
        None
    };

    let resolution_type_str: Option<String> = row.get("resolution_type");

    let resolution = if is_resolved {
        let resolved_at = resolved_at_str.as_ref().and_then(|s| parse_db_datetime(s).ok());

        let resolution_type = resolution_type_str
            .and_then(|s| match s.as_str() {
                "fixed" => Some(ResolutionType::Fixed),
                "false_alarm" => Some(ResolutionType::FalseAlarm),
                "ignored" => Some(ResolutionType::Ignored),
                "auto_resolved" => Some(ResolutionType::AutoResolved),
                _ => None,
            })
            .unwrap_or(ResolutionType::Fixed);

        Some(Resolution {
            resolved_by: resolved_by.unwrap_or_default(),
            resolved_at: resolved_at.unwrap_or_else(Utc::now),
            note: resolved_note,
            resolution_type,
        })
    } else {
        None
    };

    // 状态推导优先级：resolved > suppressed > acknowledged > active。
    // is_suppressed 与 ack/resolved 正交（迁移 20260912000001 补的列）。
    let status = if is_resolved {
        AlarmStatus::Resolved
    } else if is_suppressed {
        AlarmStatus::Suppressed
    } else if is_acknowledged {
        AlarmStatus::Acknowledged
    } else {
        AlarmStatus::Active
    };

    Ok(Alarm {
        id,
        thing_id,
        property_id,
        rule_id,
        alarm_type,
        alarm_level,
        message,
        alarm_value,
        threshold_value,
        alarm_time,
        status,
        acknowledgement,
        resolution,
        workspace_id,
        assignee_id,
        ack_deadline_at,
        escalated_at,
        acknowledged_actor,
        created_at,
    })
}

/// `acknowledged_by` 受 users 外键约束：非用户 actor（AI / API Key）的确认人
/// 只写 `acknowledged_actor`，这一列必须留 NULL，否则整条写入被外键拒绝。
fn acknowledged_by_binding(alarm: &Alarm) -> Option<&String> {
    if alarm.acknowledged_actor.is_some() {
        return None;
    }
    alarm.acknowledgement.as_ref().map(|a| &a.acknowledged_by)
}

/// 已确认但超过处理时限、尚未升级的告警（巡检器输入）。
pub(crate) async fn find_ack_deadline_breaches(
    pool: &SqlitePool,
    now: DateTime<Utc>,
    limit: i64,
) -> Result<Vec<Alarm>> {
    let rows = sqlx::query(
        "SELECT * FROM thing_alarms \
         WHERE is_acknowledged = true AND is_resolved = false AND is_suppressed = false \
           AND escalated_at IS NULL AND ack_deadline_at IS NOT NULL AND ack_deadline_at < ? \
         ORDER BY ack_deadline_at ASC LIMIT ?",
    )
    .bind(now.to_rfc3339())
    .bind(limit)
    .fetch_all(pool)
    .await?;
    rows.into_iter().map(row_to_alarm).collect()
}

pub(crate) async fn insert_alarm(pool: &SqlitePool, alarm: &Alarm) -> Result<()> {
    let query = r#"
            INSERT INTO thing_alarms (
                id, thing_id, property_id, rule_id, alarm_level,
                alarm_message, alarm_value, threshold_value, alarm_time,
                is_acknowledged, acknowledged_by, acknowledged_at, acknowledged_note,
                is_resolved, resolved_by, resolved_at, resolved_note, resolution_type,
                is_suppressed,
                workspace_id, created_at,
                assignee_id, ack_deadline_at, escalated_at, acknowledged_actor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#;

    sqlx::query(query)
        .bind(&alarm.id)
        .bind(&alarm.thing_id)
        .bind(&alarm.property_id)
        .bind(&alarm.rule_id)
        .bind(alarm.alarm_level.as_str())
        .bind(&alarm.message)
        .bind(&alarm.alarm_value)
        .bind(&alarm.threshold_value)
        .bind(alarm.alarm_time.to_rfc3339())
        .bind(alarm.acknowledgement.is_some())
        .bind(acknowledged_by_binding(alarm))
        .bind(alarm.acknowledgement.as_ref().map(|a| a.acknowledged_at.to_rfc3339()))
        .bind(alarm.acknowledgement.as_ref().and_then(|a| a.note.as_ref()))
        .bind(alarm.resolution.is_some())
        .bind(alarm.resolution.as_ref().map(|r| &r.resolved_by))
        .bind(alarm.resolution.as_ref().map(|r| r.resolved_at.to_rfc3339()))
        .bind(alarm.resolution.as_ref().and_then(|r| r.note.as_ref()))
        .bind(alarm.resolution.as_ref().map(|r| r.resolution_type.as_str()))
        .bind(alarm.status == AlarmStatus::Suppressed)
        .bind(&alarm.workspace_id)
        .bind(alarm.created_at.to_rfc3339())
        .bind(&alarm.assignee_id)
        .bind(alarm.ack_deadline_at.map(|at| at.to_rfc3339()))
        .bind(alarm.escalated_at.map(|at| at.to_rfc3339()))
        .bind(&alarm.acknowledged_actor)
        .execute(pool)
        .await?;

    Ok(())
}

pub(crate) async fn update_alarm(pool: &SqlitePool, alarm: &Alarm) -> Result<()> {
    let query = r#"
            UPDATE thing_alarms SET
                is_acknowledged = ?,
                acknowledged_by = ?,
                acknowledged_at = ?,
                acknowledged_note = ?,
                is_resolved = ?,
                resolved_by = ?,
                resolved_at = ?,
                resolved_note = ?,
                resolution_type = ?,
                is_suppressed = ?,
                assignee_id = ?,
                ack_deadline_at = ?,
                escalated_at = ?,
                acknowledged_actor = ?
            WHERE id = ? AND is_resolved = 0
            -- 防丢失更新（对抗审查 F1）：已解决报警的 resolution 永不被
            -- 陈旧的 read-modify-write（suppress/unsuppress 路径）覆盖。
        "#;

    sqlx::query(query)
        .bind(alarm.acknowledgement.is_some())
        .bind(acknowledged_by_binding(alarm))
        .bind(alarm.acknowledgement.as_ref().map(|a| a.acknowledged_at.to_rfc3339()))
        .bind(alarm.acknowledgement.as_ref().and_then(|a| a.note.as_ref()))
        .bind(alarm.resolution.is_some())
        .bind(alarm.resolution.as_ref().map(|r| &r.resolved_by))
        .bind(alarm.resolution.as_ref().map(|r| r.resolved_at.to_rfc3339()))
        .bind(alarm.resolution.as_ref().and_then(|r| r.note.as_ref()))
        .bind(alarm.resolution.as_ref().map(|r| r.resolution_type.as_str()))
        .bind(alarm.status == AlarmStatus::Suppressed)
        .bind(&alarm.assignee_id)
        .bind(alarm.ack_deadline_at.map(|at| at.to_rfc3339()))
        .bind(alarm.escalated_at.map(|at| at.to_rfc3339()))
        .bind(&alarm.acknowledged_actor)
        .bind(&alarm.id)
        .execute(pool)
        .await?;

    Ok(())
}

pub(crate) async fn find_alarm_by_id(pool: &SqlitePool, id: &str, workspace_id: Option<&str>) -> Result<Option<Alarm>> {
    let query = if workspace_id.is_some() {
        "SELECT * FROM thing_alarms WHERE id = ? AND workspace_id = ?"
    } else {
        "SELECT * FROM thing_alarms WHERE id = ?"
    };
    let mut sqlx_query = sqlx::query(query).bind(id);
    if let Some(ws) = workspace_id {
        sqlx_query = sqlx_query.bind(ws);
    }
    let row = sqlx_query.fetch_optional(pool).await?;
    if let Some(row) = row {
        Ok(Some(row_to_alarm(row)?))
    } else {
        Ok(None)
    }
}

pub(crate) async fn find_alarms_by_criteria(pool: &SqlitePool, criteria: &AlarmQueryCriteria) -> Result<Vec<Alarm>> {
    let mut query = String::from("SELECT * FROM thing_alarms WHERE 1=1");
    let mut bindings: Vec<String> = Vec::new();

    if let Some(ref workspace_id) = criteria.workspace_id {
        query.push_str(" AND thing_id IN (SELECT id FROM things WHERE workspace_id = ?)");
        bindings.push(workspace_id.clone());
    }

    if let Some(thing_ids) = &criteria.thing_ids
        && !thing_ids.is_empty()
    {
        let placeholders = vec!["?"; thing_ids.len()].join(",");
        query.push_str(&format!(" AND thing_id IN ({})", placeholders));
        for id in thing_ids {
            bindings.push(id.clone());
        }
    }

    if let Some(levels) = &criteria.alarm_levels
        && !levels.is_empty()
    {
        let placeholders = vec!["?"; levels.len()].join(",");
        query.push_str(&format!(" AND alarm_level IN ({})", placeholders));
        for level in levels {
            bindings.push(level.clone().to_string());
        }
    }

    if let Some(statuses) = &criteria.statuses
        && !statuses.is_empty()
    {
        let mut status_conditions: Vec<&str> = Vec::new();
        for status in statuses {
            match status {
                AlarmStatus::Active => {
                    status_conditions
                        .push("(is_resolved = false AND is_acknowledged = false AND is_suppressed = false)");
                }
                AlarmStatus::Acknowledged => {
                    status_conditions
                        .push("(is_resolved = false AND is_acknowledged = true AND is_suppressed = false)");
                }
                AlarmStatus::Resolved => {
                    status_conditions.push("is_resolved = true");
                }
                AlarmStatus::Suppressed => {
                    status_conditions.push("(is_suppressed = true AND is_resolved = false)");
                }
            }
        }
        if !status_conditions.is_empty() {
            query.push_str(&format!(" AND ({})", status_conditions.join(" OR ")));
        }
    }

    if let Some(time_range) = &criteria.time_range {
        query.push_str(" AND alarm_time >= ? AND alarm_time <= ?");
        bindings.push(time_range.start.to_rfc3339());
        bindings.push(time_range.end.to_rfc3339());
    }

    query.push_str(" ORDER BY alarm_time DESC");

    if let Some(limit) = criteria.limit {
        query.push_str(" LIMIT ?");
        bindings.push(limit.to_string());
    }

    if let Some(offset) = criteria.offset {
        query.push_str(" OFFSET ?");
        bindings.push(offset.to_string());
    }

    let mut sqlx_query = sqlx::query(sqlx::AssertSqlSafe(query));
    for binding in &bindings {
        sqlx_query = sqlx_query.bind(binding);
    }

    let rows = sqlx_query
        .fetch_all(pool)
        .await
        .map_err(|e| DbError::Internal(format!("Query failed: {}", e)))?;

    let mut alarms = Vec::new();
    for row in rows {
        alarms.push(row_to_alarm(row)?);
    }

    Ok(alarms)
}

pub(crate) async fn list_active_alarms(pool: &SqlitePool, thing_id: Option<&str>) -> Result<Vec<Alarm>> {
    let query = if thing_id.is_some() {
        "SELECT * FROM thing_alarms WHERE is_resolved = false AND is_suppressed = false AND thing_id = ? ORDER BY alarm_time DESC"
    } else {
        "SELECT * FROM thing_alarms WHERE is_resolved = false AND is_suppressed = false ORDER BY alarm_time DESC"
    };

    let mut sqlx_query = sqlx::query(query);
    if let Some(id) = thing_id {
        sqlx_query = sqlx_query.bind(id);
    }

    let rows = sqlx_query
        .fetch_all(pool)
        .await
        .map_err(|e| DbError::Internal(format!("find_active query failed: {}", e)))?;

    let mut alarms = Vec::new();
    for row in rows {
        alarms.push(row_to_alarm(row)?);
    }

    Ok(alarms)
}

pub(crate) async fn list_unacknowledged_alarms(pool: &SqlitePool, thing_id: Option<&str>) -> Result<Vec<Alarm>> {
    let query = if thing_id.is_some() {
        "SELECT * FROM thing_alarms WHERE is_acknowledged = false AND is_resolved = false AND is_suppressed = false AND thing_id = ? ORDER BY alarm_time DESC"
    } else {
        "SELECT * FROM thing_alarms WHERE is_acknowledged = false AND is_resolved = false AND is_suppressed = false ORDER BY alarm_time DESC"
    };

    let mut sqlx_query = sqlx::query(query);
    if let Some(id) = thing_id {
        sqlx_query = sqlx_query.bind(id);
    }

    let rows = sqlx_query
        .fetch_all(pool)
        .await
        .map_err(|e| DbError::Internal(format!("find_unacknowledged query failed: {}", e)))?;

    let mut alarms = Vec::new();
    for row in rows {
        alarms.push(row_to_alarm(row)?);
    }

    Ok(alarms)
}

pub(crate) async fn count_alarms_by_criteria(pool: &SqlitePool, criteria: &AlarmQueryCriteria) -> Result<u64> {
    let mut query = String::from("SELECT COUNT(*) as count FROM thing_alarms WHERE 1=1");
    let mut bindings: Vec<String> = Vec::new();

    if let Some(ref workspace_id) = criteria.workspace_id {
        query.push_str(" AND thing_id IN (SELECT id FROM things WHERE workspace_id = ?)");
        bindings.push(workspace_id.clone());
    }

    if let Some(thing_ids) = &criteria.thing_ids
        && !thing_ids.is_empty()
    {
        let placeholders = vec!["?"; thing_ids.len()].join(",");
        query.push_str(&format!(" AND thing_id IN ({})", placeholders));
        for id in thing_ids {
            bindings.push(id.clone());
        }
    }

    if let Some(levels) = &criteria.alarm_levels
        && !levels.is_empty()
    {
        let placeholders = vec!["?"; levels.len()].join(",");
        query.push_str(&format!(" AND alarm_level IN ({})", placeholders));
        for level in levels {
            bindings.push(level.clone().to_string());
        }
    }

    if let Some(statuses) = &criteria.statuses
        && !statuses.is_empty()
    {
        let mut status_conditions: Vec<&str> = Vec::new();
        for status in statuses {
            match status {
                AlarmStatus::Active => {
                    status_conditions
                        .push("(is_resolved = false AND is_acknowledged = false AND is_suppressed = false)");
                }
                AlarmStatus::Acknowledged => {
                    status_conditions
                        .push("(is_resolved = false AND is_acknowledged = true AND is_suppressed = false)");
                }
                AlarmStatus::Resolved => {
                    status_conditions.push("is_resolved = true");
                }
                AlarmStatus::Suppressed => {
                    status_conditions.push("(is_suppressed = true AND is_resolved = false)");
                }
            }
        }
        if !status_conditions.is_empty() {
            query.push_str(&format!(" AND ({})", status_conditions.join(" OR ")));
        }
    }

    if let Some(time_range) = &criteria.time_range {
        query.push_str(" AND alarm_time >= ? AND alarm_time <= ?");
        bindings.push(time_range.start.to_rfc3339());
        bindings.push(time_range.end.to_rfc3339());
    }

    let mut sqlx_query = sqlx::query(sqlx::AssertSqlSafe(query));
    for binding in &bindings {
        sqlx_query = sqlx_query.bind(binding);
    }

    let row = sqlx_query
        .fetch_one(pool)
        .await
        .map_err(|e| DbError::Internal(format!("Count query failed: {}", e)))?;

    use sqlx::Row;
    let count: i64 = row.get("count");
    Ok(count as u64)
}

pub(crate) async fn batch_update_alarm_status(
    pool: &SqlitePool,
    alarm_ids: &[String],
    status: AlarmStatus,
    workspace_id: &str,
) -> Result<usize> {
    if alarm_ids.is_empty() {
        return Ok(0);
    }

    let placeholders = vec!["?"; alarm_ids.len()].join(",");

    // Suppressed 与 ack/resolved 正交，走独立 UPDATE（此前是 return Ok(0) 空操作，
    // 导致抑制状态根本无法落库——eng-review 外部视角发现）。
    if status == AlarmStatus::Suppressed {
        let query = if workspace_id.is_empty() {
            format!(
                "UPDATE thing_alarms SET is_suppressed = 1 WHERE is_resolved = 0 AND is_suppressed = 0 AND id IN ({})",
                placeholders
            )
        } else {
            format!(
                "UPDATE thing_alarms SET is_suppressed = 1 WHERE is_resolved = 0 AND is_suppressed = 0 AND id IN ({}) AND thing_id IN (SELECT id FROM things WHERE workspace_id = ?)",
                placeholders
            )
        };
        let mut q = sqlx::query(sqlx::AssertSqlSafe(query));
        for id in alarm_ids {
            q = q.bind(id);
        }
        if !workspace_id.is_empty() {
            q = q.bind(workspace_id);
        }
        let result = q
            .execute(pool)
            .await
            .map_err(|e| DbError::Internal(format!("batch_update_status failed: {}", e)))?;
        return Ok(result.rows_affected() as usize);
    }

    let (is_resolved, is_acknowledged) = match status {
        AlarmStatus::Active => (false, false),
        AlarmStatus::Acknowledged => (false, true),
        AlarmStatus::Resolved => (true, true),
        AlarmStatus::Suppressed => unreachable!(),
    };

    // When auto-resolving, also set resolution metadata.
    // resolved_by is NULL because auto-resolve has no human actor;
    // resolution_type = 'auto_resolved' marks it as system-resolved.
    let (resolved_by, resolved_at, resolution_type) = if is_resolved {
        (
            None::<&str>,
            Some(Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()),
            Some("auto_resolved"),
        )
    } else {
        (None, None, None)
    };

    // Filter by is_resolved = 0 to avoid re-resolving already-resolved alarms
    let query = if workspace_id.is_empty() {
        format!(
            "UPDATE thing_alarms SET is_resolved = ?, is_acknowledged = ?, resolved_by = ?, resolved_at = ?, resolution_type = ? WHERE is_resolved = 0 AND id IN ({})",
            placeholders
        )
    } else {
        format!(
            "UPDATE thing_alarms SET is_resolved = ?, is_acknowledged = ?, resolved_by = ?, resolved_at = ?, resolution_type = ? WHERE is_resolved = 0 AND id IN ({}) AND thing_id IN (SELECT id FROM things WHERE workspace_id = ?)",
            placeholders
        )
    };

    let mut sqlx_query = sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(is_resolved)
        .bind(is_acknowledged)
        .bind(resolved_by)
        .bind(resolved_at)
        .bind(resolution_type);
    for id in alarm_ids {
        sqlx_query = sqlx_query.bind(id);
    }
    if !workspace_id.is_empty() {
        sqlx_query = sqlx_query.bind(workspace_id);
    }

    let result = sqlx_query
        .execute(pool)
        .await
        .map_err(|e| DbError::Internal(format!("batch_update_status failed: {}", e)))?;

    Ok(result.rows_affected() as usize)
}

pub(crate) async fn delete_old_alarms(pool: &SqlitePool, before: DateTime<Utc>) -> Result<usize> {
    let query = "DELETE FROM thing_alarms WHERE created_at < ? AND is_resolved = true";
    let result = sqlx::query(query).bind(before.to_rfc3339()).execute(pool).await?;
    Ok(result.rows_affected() as usize)
}

pub(crate) async fn count_active_alarms_by_thing(pool: &SqlitePool, thing_id: &str) -> Result<u32> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM thing_alarms WHERE thing_id = ? AND is_resolved = 0 AND is_suppressed = 0",
    )
    .bind(thing_id)
    .fetch_one(pool)
    .await?;
    Ok(count as u32)
}

/// Active alarm counts for a batch of things in one query (list projections).
pub(crate) async fn count_active_alarms_by_things(
    pool: &SqlitePool,
    thing_ids: &[String],
) -> Result<std::collections::HashMap<String, u32>> {
    if thing_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    use sqlx::{QueryBuilder, Row};
    let mut builder = QueryBuilder::<sqlx::Sqlite>::new(
        "SELECT thing_id, COUNT(*) AS count FROM thing_alarms \
         WHERE thing_id IN (",
    );
    let mut separated = builder.separated(", ");
    for id in thing_ids {
        separated.push_bind(id.as_str());
    }
    separated.push_unseparated(") AND is_resolved = 0 AND is_suppressed = 0 GROUP BY thing_id");
    let mut counts = std::collections::HashMap::new();
    for row in builder.build().fetch_all(pool).await? {
        let thing_id: String = row.try_get("thing_id")?;
        let count: i64 = row.try_get("count")?;
        counts.insert(thing_id, count.max(0) as u32);
    }
    Ok(counts)
}

pub(crate) async fn count_all_active_alarms(pool: &SqlitePool) -> Result<u32> {
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM thing_alarms WHERE is_resolved = 0 AND is_suppressed = 0")
            .fetch_one(pool)
            .await?;
    Ok(count as u32)
}

pub(crate) async fn count_offline_alarms(pool: &SqlitePool, thing_id: &str, days: u32) -> Result<u32> {
    let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM thing_alarms WHERE thing_id = ? AND alarm_message LIKE '%离线%' AND alarm_time > datetime('now', ?)",
        )
        .bind(thing_id)
        .bind(format!("-{} days", days))
        .fetch_optional(pool)
        .await?
        .unwrap_or(0);
    Ok(count as u32)
}

// ──────────────────────────────────────────────
// cloud handler SQL 吸收（Task 11）
// ──────────────────────────────────────────────

/// `/alarms/recent` 查询行：(id, thing_id, device_name, alarm_level,
/// alarm_message, alarm_time, is_acknowledged, is_resolved, is_suppressed)。
pub type RecentAlarmRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    chrono::NaiveDateTime,
    bool,
    bool,
    bool,
);

/// 最近告警列表（LEFT JOIN things 取设备名；自 cloud alarm handler 吸收，SQL 逐字）。
pub(crate) async fn list_recent_alarms(
    pool: &SqlitePool,
    limit: i32,
    workspace_id: Option<&str>,
) -> std::result::Result<Vec<RecentAlarmRow>, sqlx::Error> {
    let alarms: Vec<RecentAlarmRow> = if let Some(wid) = workspace_id {
        sqlx::query_as(
            r#"
            SELECT
                da.id,
                da.thing_id,
                d.name,
                da.alarm_level,
                da.alarm_message,
                da.alarm_time,
                da.is_acknowledged,
                da.is_resolved,
                da.is_suppressed
            FROM thing_alarms da
            LEFT JOIN things d ON da.thing_id = d.id
            WHERE da.workspace_id = ?
            ORDER BY da.alarm_time DESC
            LIMIT ?"#,
        )
        .bind(wid)
        .bind(limit)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT
                da.id,
                da.thing_id,
                d.name,
                da.alarm_level,
                da.alarm_message,
                da.alarm_time,
                da.is_acknowledged,
                da.is_resolved,
                da.is_suppressed
            FROM thing_alarms da
            LEFT JOIN things d ON da.thing_id = d.id
            ORDER BY da.alarm_time DESC
            LIMIT ?"#,
        )
        .bind(limit)
        .fetch_all(pool)
        .await?
    };
    Ok(alarms)
}

/// 批量加载告警设备名（display_name 优先；自 cloud alarm handler 吸收，SQL 逐字）。
pub(crate) async fn load_alarm_thing_names(
    pool: &SqlitePool,
    alarms: &[Alarm],
) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    if alarms.is_empty() {
        return map;
    }
    let placeholders = vec!["?"; alarms.len()].join(",");
    let query = format!(
        "SELECT id, display_name, name FROM things WHERE id IN ({})",
        placeholders
    );
    let mut q = sqlx::query(sqlx::AssertSqlSafe(query));
    for a in alarms {
        q = q.bind(&a.thing_id);
    }
    let rows = q.fetch_all(pool).await.unwrap_or_else(|e| {
        tracing::error!("Failed to load device names for alarm list: {}", e);
        Vec::new()
    });
    for row in rows {
        use sqlx::Row;
        let id: String = row.get("id");
        let display: Option<String> = row.get("display_name");
        let name: String = row.get("name");
        map.insert(id, display.unwrap_or(name));
    }
    map
}

// ──────────────────────────────────────────────
// Db 门面委托
// ──────────────────────────────────────────────

impl Db {
    /// 插入告警记录。
    pub async fn insert_alarm(&self, alarm: &Alarm) -> Result<()> {
        insert_alarm(self.pool(), alarm).await
    }

    /// 更新告警确认/解决状态。
    pub async fn update_alarm(&self, alarm: &Alarm) -> Result<()> {
        update_alarm(self.pool(), alarm).await
    }

    /// 按 id 查询告警（可选 workspace 过滤）。
    pub async fn find_alarm_by_id(&self, id: &str, workspace_id: Option<&str>) -> Result<Option<Alarm>> {
        find_alarm_by_id(self.pool(), id, workspace_id).await
    }

    /// 已确认超时、待升级的告警。
    pub async fn find_ack_deadline_breaches(&self, now: DateTime<Utc>, limit: i64) -> Result<Vec<Alarm>> {
        find_ack_deadline_breaches(self.pool(), now, limit).await
    }

    /// 按条件查询告警。
    pub async fn find_alarms_by_criteria(&self, criteria: &AlarmQueryCriteria) -> Result<Vec<Alarm>> {
        find_alarms_by_criteria(self.pool(), criteria).await
    }

    /// 查询未解决告警（可选按设备过滤）。
    pub async fn list_active_alarms(&self, thing_id: Option<&str>) -> Result<Vec<Alarm>> {
        list_active_alarms(self.pool(), thing_id).await
    }

    /// 查询未确认且未解决告警（可选按设备过滤）。
    pub async fn list_unacknowledged_alarms(&self, thing_id: Option<&str>) -> Result<Vec<Alarm>> {
        list_unacknowledged_alarms(self.pool(), thing_id).await
    }

    /// 按条件统计告警数。
    pub async fn count_alarms_by_criteria(&self, criteria: &AlarmQueryCriteria) -> Result<u64> {
        count_alarms_by_criteria(self.pool(), criteria).await
    }

    /// 批量更新告警状态（自动解决时写入 resolution 元数据）。
    pub async fn batch_update_alarm_status(
        &self,
        alarm_ids: &[String],
        status: AlarmStatus,
        workspace_id: &str,
    ) -> Result<usize> {
        batch_update_alarm_status(self.pool(), alarm_ids, status, workspace_id).await
    }

    /// 删除指定时间之前已解决的告警。
    pub async fn delete_old_alarms(&self, before: DateTime<Utc>) -> Result<usize> {
        delete_old_alarms(self.pool(), before).await
    }

    /// 统计设备未解决告警数。
    pub async fn count_active_alarms_by_thing(&self, thing_id: &str) -> Result<u32> {
        count_active_alarms_by_thing(self.pool(), thing_id).await
    }

    /// 批量统计设备未解决告警数（列表投影用，一次查询）。
    pub async fn count_active_alarms_by_things(
        &self,
        thing_ids: &[String],
    ) -> Result<std::collections::HashMap<String, u32>> {
        count_active_alarms_by_things(self.pool(), thing_ids).await
    }

    /// 统计全部未解决告警数。
    pub async fn count_all_active_alarms(&self) -> Result<u32> {
        count_all_active_alarms(self.pool()).await
    }

    /// 统计设备近 `days` 天离线告警数。
    pub async fn count_offline_alarms(&self, thing_id: &str, days: u32) -> Result<u32> {
        count_offline_alarms(self.pool(), thing_id, days).await
    }

    /// 最近告警列表（含设备名）。
    pub async fn list_recent_alarms(
        &self,
        limit: i32,
        workspace_id: Option<&str>,
    ) -> std::result::Result<Vec<RecentAlarmRow>, sqlx::Error> {
        list_recent_alarms(self.pool(), limit, workspace_id).await
    }

    /// 批量加载告警设备名（display_name 优先）。
    pub async fn load_alarm_thing_names(&self, alarms: &[Alarm]) -> std::collections::HashMap<String, String> {
        load_alarm_thing_names(self.pool(), alarms).await
    }
}

// ──────────────────────────────────────────────
// Dashboard 统计（自 cloud admin/monitoring 迁入，Task 12）
// ──────────────────────────────────────────────

/// Dashboard：活跃告警数（Some(ws) 时经 things JOIN 过滤 workspace）。
pub(crate) async fn count_active_alarms_scoped(pool: &SqlitePool, workspace_id: Option<&str>) -> Result<i64> {
    let (query_str, wid) = match workspace_id {
        Some(wid) => (
            "SELECT COUNT(*) FROM thing_alarms da JOIN things d ON da.thing_id = d.id WHERE da.is_resolved = 0 AND da.is_suppressed = 0 AND d.workspace_id = ?",
            Some(wid),
        ),
        None => (
            "SELECT COUNT(*) FROM thing_alarms WHERE is_resolved = 0 AND is_suppressed = 0",
            None,
        ),
    };
    let mut q = sqlx::query_scalar(sqlx::AssertSqlSafe(query_str));
    if let Some(w) = wid {
        q = q.bind(w);
    }
    let count: i64 = q.fetch_one(pool).await?;
    Ok(count)
}

impl Db {
    /// Dashboard：活跃告警数（Some(ws) 时经 things JOIN 过滤 workspace）。
    pub async fn count_active_alarms_scoped(&self, workspace_id: Option<&str>) -> Result<i64> {
        count_active_alarms_scoped(self.pool(), workspace_id).await
    }
}

#[cfg(test)]
mod suppressed_tests {
    //! T1 回归：Suppressed 持久层（eng-review 外部视角发现该状态无持久层）。
    //!
    //! 状态推导优先级：resolved > suppressed > acknowledged > active
    //! 活跃语义（list_active/count_active）= 未解决且未抑制
    use super::*;

    async fn test_db() -> Db {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::test_helpers::run_all_migrations(&pool).await.unwrap();
        // thing_alarms.thing_id 有 FK：seed 默认租户/工作区链 + 一个 thing
        crate::seed::seed_system(&Db::new(pool.clone())).await.unwrap();
        sqlx::query("INSERT INTO things (id, name, workspace_id, created_at, updated_at) VALUES ('t1','t1','ws-default-001','2025-01-01','2025-01-01')")
            .execute(&pool).await.unwrap();
        Db::new(pool)
    }

    fn new_alarm(thing: &str) -> Alarm {
        Alarm::new(
            thing.to_string(),
            None,
            None, // rule_id 有 FK，测试不涉及规则——置 None
            AlarmType::PropertyThreshold,
            AlarmLevel::Warning,
            "温度越限".to_string(),
            None,
            None,
            None,
        )
    }

    #[tokio::test]
    async fn suppress_persists_and_roundtrips() {
        let db = test_db().await;
        let mut alarm = new_alarm("t1");
        alarm.suppress().unwrap();
        db.insert_alarm(&alarm).await.unwrap();

        let got = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(got.status, AlarmStatus::Suppressed);
    }

    #[tokio::test]
    async fn suppressed_excluded_from_active_but_queryable_by_status() {
        let db = test_db().await;
        let active = new_alarm("t1");
        let mut suppressed = new_alarm("t1");
        suppressed.suppress().unwrap();
        db.insert_alarm(&active).await.unwrap();
        db.insert_alarm(&suppressed).await.unwrap();

        // 活跃列表不含被抑制
        let actives = db.list_active_alarms(None).await.unwrap();
        assert_eq!(actives.len(), 1);
        assert_eq!(actives[0].id, active.id);

        // 按状态过滤：Suppressed 空分支曾是静默返回全部的 bug
        let criteria = AlarmQueryCriteria {
            statuses: Some(vec![AlarmStatus::Suppressed]),
            ..Default::default()
        };
        let suppressed_rows = db.find_alarms_by_criteria(&criteria).await.unwrap();
        assert_eq!(suppressed_rows.len(), 1);
        assert_eq!(suppressed_rows[0].id, suppressed.id);

        // Active 过滤不含被抑制
        let criteria = AlarmQueryCriteria {
            statuses: Some(vec![AlarmStatus::Active]),
            ..Default::default()
        };
        let active_rows = db.find_alarms_by_criteria(&criteria).await.unwrap();
        assert_eq!(active_rows.len(), 1);
        assert_eq!(active_rows[0].id, active.id);

        // 计数语义一致
        assert_eq!(db.count_all_active_alarms().await.unwrap(), 1);
        assert_eq!(db.count_active_alarms_by_thing("t1").await.unwrap(), 1);
        assert_eq!(db.count_active_alarms_scoped(None).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn batch_suppress_updates_rows() {
        let db = test_db().await;
        let a1 = new_alarm("t1");
        let a2 = new_alarm("t1");
        db.insert_alarm(&a1).await.unwrap();
        db.insert_alarm(&a2).await.unwrap();

        // 此前对 Suppressed 直接 return Ok(0)
        let updated = db
            .batch_update_alarm_status(&[a1.id.clone(), a2.id.clone()], AlarmStatus::Suppressed, "")
            .await
            .unwrap();
        assert_eq!(updated, 2);
        assert_eq!(db.count_all_active_alarms().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn suppressed_alarm_can_still_auto_resolve_on_recovery() {
        let db = test_db().await;
        let mut alarm = new_alarm("t1");
        alarm.suppress().unwrap();
        db.insert_alarm(&alarm).await.unwrap();

        // 恢复路径（batch_update Resolved）应能收掉被抑制的报警
        let updated = db
            .batch_update_alarm_status(&[alarm.id.clone()], AlarmStatus::Resolved, "")
            .await
            .unwrap();
        assert_eq!(updated, 1);
        let got = db.find_alarm_by_id(&alarm.id, None).await.unwrap().unwrap();
        assert_eq!(got.status, AlarmStatus::Resolved);
    }
}
