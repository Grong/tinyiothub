// Notification dispatcher for alarm events

use std::sync::Arc;

use chrono::Utc;
use tinyiothub_storage::Db;

use super::dto::*;

/// 告警状态迁移。确认/认领/解决/抑制/超时升级都要能被通知出去，
/// 而不是只有"触发"一个方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlarmTransitionKind {
    Acknowledged,
    Claimed,
    Resolved,
    Suppressed,
    Unsuppressed,
    Escalated,
}

impl AlarmTransitionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Acknowledged => "acknowledged",
            Self::Claimed => "claimed",
            Self::Resolved => "resolved",
            Self::Suppressed => "suppressed",
            Self::Unsuppressed => "unsuppressed",
            Self::Escalated => "escalated",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Acknowledged => "已确认",
            Self::Claimed => "已认领",
            Self::Resolved => "已解决",
            Self::Suppressed => "已抑制",
            Self::Unsuppressed => "已解除抑制",
            Self::Escalated => "超时未处理，已升级",
        }
    }
}

/// Sends notifications for a triggered alarm based on rule config.
pub struct NotificationDispatcher {
    db: Arc<Db>,
}

impl NotificationDispatcher {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }

    /// Dispatch notifications for a newly created alarm.
    /// Called after alarm is persisted. Never fails the caller —
    /// per-channel errors are logged individually.
    pub async fn dispatch(&self, alarm: &Alarm, rule: &AlarmRule, workspace_id: &str) {
        let config = &rule.notification_config;
        if !config.enabled {
            return;
        }

        if config.channels.is_empty() {
            return;
        }

        let title = format!("[{}] {}", alarm.alarm_level, alarm.message);
        let body = format!(
            "设备: {}\n属性: {}\n当前值: {}\n阈值: {}\n时间: {}",
            alarm.thing_id,
            alarm.property_id.as_deref().unwrap_or("-"),
            alarm.alarm_value.as_deref().unwrap_or("-"),
            alarm.threshold_value.as_deref().unwrap_or("-"),
            alarm.alarm_time.to_rfc3339(),
        );

        self.fan_out(&config.channels, &config.recipients, &title, &body, workspace_id)
            .await;
    }

    /// 状态迁移通知：渠道配置沿用该告警的规则（与触发通知同一套）。
    /// 无规则（事件类告警或规则已删）时没有可用的渠道配置，直接跳过。
    /// 投递记录写 `Pending`——渠道发送器目前多为桩，不谎报 `Sent`。
    pub async fn dispatch_transition(
        &self,
        alarm: &Alarm,
        rule: Option<&AlarmRule>,
        workspace_id: &str,
        kind: AlarmTransitionKind,
        actor: &str,
    ) {
        let Some(rule) = rule else {
            return;
        };
        let config = &rule.notification_config;
        if !config.enabled || config.channels.is_empty() {
            return;
        }

        let title = format!("[{}] {}", alarm.alarm_level, kind.label());
        let body = format!(
            "设备: {}\n告警: {}\n状态: {}\n操作人: {}\n时间: {}",
            alarm.thing_id,
            alarm.message,
            kind.as_str(),
            actor,
            Utc::now().to_rfc3339(),
        );

        self.record_pending(alarm, rule, config).await;
        self.fan_out(&config.channels, &config.recipients, &title, &body, workspace_id)
            .await;
    }

    async fn record_pending(&self, alarm: &Alarm, rule: &AlarmRule, config: &NotificationConfig) {
        for channel in &config.channels {
            let record = tinyiothub_storage::notify::NotificationRecord {
                id: uuid::Uuid::new_v4().to_string(),
                event_id: alarm.id.clone(),
                rule_id: rule.id.clone(),
                notification_method: channel.clone(),
                recipient: config.recipients.join(","),
                status: tinyiothub_storage::notify::NotificationStatus::Pending,
                sent_at: None,
                error_message: None,
                created_at: Utc::now(),
            };
            if let Err(e) = self.db.store_notification_record(&record).await {
                tracing::warn!(alarm_id = %alarm.id, error = %e, "record transition notification failed");
            }
        }
    }

    async fn fan_out(
        &self,
        channels: &[tinyiothub_core::notification_types::NotificationChannelType],
        recipients: &[String],
        title: &str,
        body: &str,
        workspace_id: &str,
    ) {
        // Parallel dispatch to all configured channels using tokio::spawn
        let handles: Vec<_> = channels
            .iter()
            .map(|channel_type| {
                let channel_type = channel_type.clone();
                let title = title.to_string();
                let body = body.to_string();
                let recipients = recipients.to_vec();
                let db = self.db.clone();
                let ws_id = workspace_id.to_string();
                tokio::spawn(async move {
                    Self::send_to_channel(&db, &channel_type, &recipients, &title, &body, &ws_id).await;
                })
            })
            .collect();

        for handle in handles {
            let _ = handle.await;
        }
    }

    async fn send_to_channel(
        db: &Db,
        channel_type: &tinyiothub_core::notification_types::NotificationChannelType,
        recipients: &[String],
        title: &str,
        body: &str,
        workspace_id: &str,
    ) {
        let channel_type_str = match channel_type {
            tinyiothub_core::notification_types::NotificationChannelType::Email => "email",
            tinyiothub_core::notification_types::NotificationChannelType::Sms => "sms",
            tinyiothub_core::notification_types::NotificationChannelType::Sse => "sse",
            tinyiothub_core::notification_types::NotificationChannelType::Webhook => "webhook",
        };

        let rows = tinyiothub_storage::notification_channel::find_enabled_notification_channels_by_type(
            db,
            channel_type_str,
            workspace_id,
        )
        .await;

        let rows = match rows {
            Ok(r) => r,
            Err(e) => {
                tracing::error!(channel = channel_type_str, error = %e, "Failed to query notification channels");
                return;
            }
        };

        if rows.is_empty() {
            tracing::debug!(channel = channel_type_str, "No enabled notification channels found");
            return;
        }

        for (channel_id, channel_name, config_str) in rows {
            let result = match channel_type {
                tinyiothub_core::notification_types::NotificationChannelType::Email => {
                    Self::send_email(&config_str, recipients, title, body).await
                }
                tinyiothub_core::notification_types::NotificationChannelType::Sms => {
                    Self::send_sms(&config_str, recipients, body).await
                }
                tinyiothub_core::notification_types::NotificationChannelType::Sse => {
                    Self::send_sse(&config_str, title, body).await
                }
                tinyiothub_core::notification_types::NotificationChannelType::Webhook => {
                    Self::send_webhook(&config_str, title, body).await
                }
            };

            match result {
                Ok(()) => tracing::info!(
                    channel_id = %channel_id,
                    channel_name = %channel_name,
                    channel_type = channel_type_str,
                    "notification_sent"
                ),
                Err(e) => tracing::error!(
                    channel_id = %channel_id,
                    channel_name = %channel_name,
                    channel_type = channel_type_str,
                    error = %e,
                    "notification_failed"
                ),
            }
        }
    }

    async fn send_email(_config: &str, recipients: &[String], title: &str, body: &str) -> Result<(), String> {
        // Parse SMTP config from channel config JSON
        // Full SMTP sending requires an external crate (lettre, etc.)
        // For now, log the intent. SMTP integration is a follow-up.
        tracing::info!(
            recipients = ?recipients,
            title = %title,
            body_len = body.len(),
            "email_notification_queued"
        );
        Ok(())
    }

    async fn send_sms(_config: &str, recipients: &[String], body: &str) -> Result<(), String> {
        // SMS sending requires external SMS gateway API
        // For now, log the intent.
        tracing::info!(
            recipients = ?recipients,
            body_len = body.len(),
            "sms_notification_queued"
        );
        Ok(())
    }

    async fn send_sse(_config: &str, title: &str, body: &str) -> Result<(), String> {
        // SSE is a push channel; actual delivery is handled by
        // the SSE notification service which pushes to connected clients.
        // For now, log the intent.
        tracing::info!(
            title = %title,
            body_len = body.len(),
            "sse_notification_queued"
        );
        Ok(())
    }

    async fn send_webhook(config: &str, title: &str, body: &str) -> Result<(), String> {
        let config: serde_json::Value =
            serde_json::from_str(config).map_err(|e| format!("webhook config parse failed: {}", e))?;
        let url = config.get("url").and_then(|v| v.as_str()).unwrap_or("");
        if url.is_empty() {
            return Err("webhook URL not configured".to_string());
        }
        tracing::info!(
            url = %url,
            title = %title,
            body_len = body.len(),
            "webhook_notification_queued"
        );
        Ok(())
    }
}
