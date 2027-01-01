//! Admin domain module — system, monitoring, batch, jobs, open API.
//!
//! ## 设计不变量
//! - 系统/监控/批处理/开放 API；调度接 scheduler crate（admin→scheduler）

// Admin domain module (P4-Task24) — the final modules/ extraction, now a
// domain module of cloud (G series).
//
// Covers the platform-administration API surface formerly under
// `cloud/src/modules/{system,monitoring,batch,jobs,open}` plus the thing
// management-plane handlers (`modules::device::handler`):
//   thing/      — /things/admin management-plane handlers (properties,
//                 commands, traces, monitoring, dashboard) plus the
//                 /devices 410 tombstone (`thing::management`)
//   system/     — /system configuration + features + time tasks
//   monitoring/ — /monitoring dashboard stats, health, logs, metrics
//   batch/      — /batch batch command operations
//   jobs/       — /jobs task-management API over tinyiothub_scheduler
//   open/       — /open third-party integration surface (X-API-Key auth)
//
// Handlers extract `State<AdminState>` and every exported router is generic
// over the composition state `S` with `AdminState: FromRef<S>` (SEP
// contract, P4-Task15 pilot).

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::domains::driver::legacy::{
    ThingMonitoringService, ThingPerformanceService, ThingQueryService, ThingService,
};
use crate::domains::thing::legacy::trace::ThingTraceService;
use crate::shared::error::Error;
use tinyiothub_core::models::thing::Thing;
use tinyiothub_core::models::thing_property::ThingProperty;
use tinyiothub_runtime::event_bus::EventBus;
use tinyiothub_storage::{Db, cache::ThingCache};

pub mod batch;
pub mod jobs;
pub mod legacy;
pub mod monitoring;
pub mod open;
pub mod system;
pub mod thing;

/// Admin role-check port — the admin handlers' privileged-operation guard
/// routes through cloud's event-security plane (`AuthHelper` →
/// `SecureEventService`), which stays in the composition layer. Cloud
/// injects the adapter via `FromRef<AppState> for AdminState`
/// (same seam shape as `crate::domains::user::RoleChecker`, P4-Task17a).
#[async_trait::async_trait]
pub trait AdminRoleChecker: Send + Sync {
    async fn require_admin_role(&self, user_id: &str, operation: &str) -> Result<(), String>;
}

/// Admin domain state slice (G7) — the fields of cloud's `AppState` the
/// admin handlers actually consume. The composition layer (cloud) derives it
/// via `FromRef<AppState>`; this crate never names `AppState`.
#[derive(Clone)]
pub struct AdminState {
    /// 数据库连接池
    pub db: Arc<Db>,
    /// 设备内存缓存
    pub device_cache: Arc<ThingCache>,
    /// 标签服务 - 设备 profile 的标签加载
    pub tag_service: Arc<crate::domains::thing::tag::TagService>,
    /// 事件总线 - 属性变更事件发布（update_device_property_value）
    pub event_bus: Arc<EventBus>,
    /// 数据服务器 - 设备命令执行
    pub data_server: Option<Arc<tinyiothub_runtime::DataServer>>,
    /// Real property-write backend and arbitration/resource seams.
    pub property_writes: Option<Arc<dyn crate::domains::thing::property_write::PropertyWriteBackend>>,
    pub arbitration: Option<Arc<tinyiothub_runtime::arbitration::ArbitrationRegistry>>,
    pub resources: Option<Arc<dyn tinyiothub_runtime::access::resources::ResourceResolver>>,
    /// 设备查询服务 - dashboard 报表和只读查询
    pub device_query_service: Arc<dyn ThingQueryService>,
    /// 设备监控服务 - 状态监控和指标
    pub monitoring_service: Arc<ThingMonitoringService>,
    /// 设备性能服务 - 性能分析和告警
    pub performance_service: Arc<ThingPerformanceService>,
    /// 设备追踪服务 - 操作日志和审计
    pub trace_service: Arc<ThingTraceService>,
    /// 工作空间服务 - workspace 解析（resolve_workspace）与 open API
    pub workspace_service: Arc<crate::domains::tenant::WorkspaceService>,
    /// 租户服务 - open API 的 API Key 校验与配额
    pub tenant_service: Arc<crate::domains::tenant::TenantService>,
    /// 缓存的系统信息对象，避免每次请求重新扫描
    pub sysinfo_system: Arc<std::sync::Mutex<sysinfo::System>>,
    /// 管理员角色检查（event-security seam）
    pub role_checker: Arc<dyn AdminRoleChecker>,
    /// 派生驱动管理器（Task 7/8）——属性管理面 notify 钩子 + GET derived_status 注入读源。
    /// None = 未装配（测试/降级路径），handler 跳过钩子与注入。
    pub derived_manager: Option<Arc<tinyiothub_runtime::driver::derived_manager::DerivedDriverManager>>,
    /// 网络默认配置切片（/system/network）
    pub network_defaults: tinyiothub_core::config::NetworkDefaultsConfig,
    /// MQTT 主 broker 配置切片（/system/mqtt）
    pub mqtt_primary: tinyiothub_core::config::MqttBrokerConfig,
    /// 进程启动时间（G3，health/metrics uptime）
    pub started_at: std::time::SystemTime,
}

impl AdminState {
    /// 获取数据库实例
    pub fn db(&self) -> &Db {
        &self.db
    }

    /// 获取数据库连接池
    pub fn db_pool(&self) -> sqlx::SqlitePool {
        self.db.pool().clone()
    }

    /// 获取数据服务器
    pub fn data_server(&self) -> Option<&tinyiothub_runtime::DataServer> {
        self.data_server.as_ref().map(|ds| ds.as_ref())
    }

    /// 获取设备（从缓存读取实时状态）
    pub fn get_thing(&self, thing_id: &str) -> Option<Thing> {
        self.device_cache.get(thing_id)
    }

    /// 通过设备名称和属性名称获取属性
    pub fn get_device_prop_by_name(&self, device_name: &str, property_name: &str) -> Option<ThingProperty> {
        self.device_cache.get_by_name(device_name).and_then(|d| {
            d.properties
                .as_ref()
                .and_then(|props| props.iter().find(|p| p.name == property_name).cloned())
        })
    }

    /// Returns a tenant-scoped device service.
    ///
    /// AppState 同名方法的域内移植：workspace_id 为 None 时记录安全警告并
    /// 使用空 workspace（查不到任何设备），绝不回退到未隔离的原始仓库。
    pub fn tenant_device_service(&self, workspace_id: &Option<String>) -> Arc<ThingService> {
        let ws_id = workspace_id.clone().unwrap_or_else(|| {
            tracing::warn!(
                "[SECURITY] tenant_device_service called with workspace_id=None — \
                 using empty workspace (no things will be returned). \
                 This indicates a bug: WorkspaceScope should always resolve to a workspace_id."
            );
            String::new()
        });

        Arc::new(
            ThingService::with_event_bus(self.db.clone(), self.event_bus.clone())
                .for_workspace(ws_id)
                .with_tag_repository(self.db.clone()),
        )
    }

    /// Resolve workspace ID for a tenant.
    ///
    /// AppState 同名方法的域内移植：显式 workspace_id 直接返回，否则查询该
    /// 租户的默认工作空间。
    pub async fn resolve_workspace(&self, tenant_id: &str, explicit: Option<String>) -> Result<String, (i32, String)> {
        if let Some(ws) = explicit {
            return Ok(ws);
        }
        match self.workspace_service.find_by_tenant(tenant_id, Some(1), Some(1)).await {
            Ok(workspaces) if !workspaces.is_empty() => Ok(workspaces[0].id.clone()),
            _ => {
                tracing::warn!("No workspace found for tenant {}", tenant_id);
                Err((400, "未找到工作空间".to_string()))
            }
        }
    }

    /// 更新设备属性值
    ///
    /// AppState 同名方法的域内移植：验证 + 发布 PropertyChange 事件解耦，
    /// DataServer 作为 EventHandler 接收事件并更新 ThingCache。
    pub async fn update_device_property_value(
        &self,
        workspace_id: &str,
        thing_id: &str,
        property_id: &str,
        value: &str,
    ) -> Result<(), Error> {
        use tinyiothub_core::models::event::{ContentElement, EventSource, RichContent, TextFormat};

        // 1. 验证设备存在且属于指定的workspace
        let tenant_device_service = self.tenant_device_service(&Some(workspace_id.to_string()));
        let device = match tenant_device_service.get_thing_by_id(thing_id).await? {
            Some(d) => d,
            None => return Err(Error::NotFound),
        };

        // 2. 验证属性存在且属于该设备
        let property = match self.db().find_thing_property_by_id(property_id).await {
            Ok(Some(p)) if p.thing_id == thing_id => p,
            Ok(Some(_)) => {
                return Err(Error::ValidationError("Property does not belong to device".to_string()));
            }
            Ok(None) => return Err(Error::NotFound),
            Err(e) => return Err(Error::IOError(format!("DB error: {}", e))),
        };

        // 3. Real property write path (per-workspace switch; default off).
        let real_property_writes =
            match crate::domains::thing::property_write::real_property_writes_enabled(self.db(), workspace_id).await {
                Ok(enabled) => enabled,
                Err(error) => return Err(Error::IOError(error)),
            };
        if real_property_writes {
            let holder = format!("admin:{workspace_id}");
            let mut properties = BTreeMap::new();
            properties.insert(property.name.clone(), serde_json::Value::String(value.to_string()));
            let outcome = crate::domains::thing::property_write::write_properties(
                self.db(),
                thing_id,
                &properties,
                &crate::domains::thing::property_write::PropertyWriteContext {
                    workspace_id,
                    holder: &holder,
                    backend: self.property_writes.as_deref(),
                    arbitration: self.arbitration.as_ref(),
                    resources: self.resources.as_ref(),
                    acquire_lease: true,
                },
            )
            .await;
            return crate::domains::thing::property_write::outcome_result(outcome);
        }

        // 4. 构造并发布 PropertyChange 事件
        let source = EventSource::device_property(
            thing_id.to_string(),
            property_id.to_string(),
            format!("{}:{}", thing_id, property_id),
        );

        let device_display_name = device.display_name.as_deref().unwrap_or(&device.name);
        let content = RichContent::new(
            format!("Property Changed: {} - {}", device_display_name, property.name),
            vec![ContentElement::Text {
                content: format!("Current value: {}", value),
                format: TextFormat::Plain,
            }],
        )
        .with_metadata(
            "property_name".to_string(),
            serde_json::Value::String(property.name.clone()),
        )
        .with_metadata(
            "property_display_name".to_string(),
            serde_json::Value::String(property.display_name.clone().unwrap_or_else(|| property.name.clone())),
        )
        .with_metadata("value".to_string(), serde_json::Value::String(value.to_string()));

        let event = tinyiothub_core::models::event::Event::new_property_change_event(
            thing_id.to_string(),
            property_id.to_string(),
            source,
            content,
        )
        .map_err(|e| Error::ValidationError(e.to_string()))?;

        self.event_bus
            .publish(event)
            .await
            .map_err(|e| Error::IOError(e.to_string()))?;

        Ok(())
    }
}

#[cfg(test)]
mod real_property_write_tests;
