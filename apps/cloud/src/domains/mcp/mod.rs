//! mcp 领域：内嵌 MCP server 与工具注册（F2 自 crates/mcp 回流，relay 范式）。
//!
//! 工具 handler 经全局 registry 持有 `Arc<McpState>`（G7 FromRef 切片），
//! 禁止任何全局 AppState 单例；本 crate 不命名 cloud 的 `AppState`。

pub mod agent_bridge;
pub mod handlers;
#[cfg(test)]
pub mod tests;
pub mod tool_metadata;
pub mod tool_registry;
pub mod tools;

use std::collections::BTreeMap;
use std::sync::Arc;

use tokio::sync::RwLock;

pub use handlers::{ToolCallParams, create_router};
pub use tool_registry::*;

use crate::domains::driver::legacy::ThingService;
use crate::domains::thing::template::TemplateEngine;
use crate::shared::error::Error;
use tinyiothub_runtime::event_bus::EventBus;
use tinyiothub_storage::{Db, cache::ThingCache};

/// Mcp domain state slice (G7) — the fields of cloud's `AppState` the mcp
/// handlers and tool handlers actually consume. The composition layer (cloud)
/// derives it via `FromRef<AppState>`; this crate never names `AppState`.
#[derive(Clone)]
pub struct McpState {
    /// 数据库连接池 - thing 工具的属性/命令查询
    pub db: Arc<Db>,
    /// 设备内存缓存 - thing 工具的实时状态合并
    pub device_cache: Arc<ThingCache>,
    /// 事件总线 - 属性变更事件发布（update_device_property_value）
    pub event_bus: Arc<EventBus>,
    /// 数据服务器 - send_command 工具
    pub data_server: Option<Arc<tinyiothub_runtime::DataServer>>,
    /// 模板引擎 - create_thing 从模板创建设备
    pub template_engine: Arc<TemplateEngine>,
    /// 报警服务 - alarm 工具（mcp→alarm 边）
    pub alarm_service: Arc<crate::domains::alarm::service::AlarmService>,
    /// 租户服务 - X-API-Key 校验
    pub tenant_service: Arc<crate::domains::tenant::TenantService>,
    /// 派生驱动管理器（Task 8 评审 Important）——MCP 是活的物管理面，
    /// create/delete 工具必须接同一组 notify 钩子，否则绕过索引热更新。
    pub derived_manager: Option<Arc<tinyiothub_runtime::driver::derived_manager::DerivedDriverManager>>,
    /// E4a access service — MCP is the primary AI creation surface, so its
    /// `ThingService` instances must carry the declaration hook too.
    pub access: Option<Arc<tinyiothub_runtime::access::service::AccessService>>,
    /// Real property-write backend and arbitration/resource seams.
    pub property_writes: Option<Arc<dyn crate::domains::thing::property_write::PropertyWriteBackend>>,
    pub arbitration: Option<Arc<tinyiothub_runtime::arbitration::ArbitrationRegistry>>,
    pub resources: Option<Arc<dyn tinyiothub_runtime::access::resources::ResourceResolver>>,
}

impl McpState {
    /// 获取数据库实例
    pub fn db(&self) -> &Db {
        &self.db
    }

    /// 获取数据服务器
    pub fn data_server(&self) -> Option<&tinyiothub_runtime::DataServer> {
        self.data_server.as_ref().map(|ds| ds.as_ref())
    }

    /// 获取模板引擎
    pub fn template_engine(&self) -> &TemplateEngine {
        &self.template_engine
    }

    /// 获取租户感知的设备服务（接受字符串 workspace_id）
    ///
    /// AppState 同名方法的域内移植。
    pub fn tenant_device_service_str(&self, workspace_id: &str) -> Arc<ThingService> {
        let mut service = ThingService::new(self.db.clone())
            .for_workspace(workspace_id.to_string())
            .with_tag_repository(self.db.clone());
        self.attach_declaration_hook(&mut service);
        Arc::new(service)
    }

    /// Attach the E4a declaration hook when the access service is wired.
    /// Without it, AI-created things get no `device_declarations` row and
    /// every declared call is rejected.
    fn attach_declaration_hook(&self, service: &mut ThingService) {
        if let Some(access) = &self.access {
            service.set_declaration_hook(Arc::new(crate::domains::driver::declaration::AccessDeclarationHook {
                access: access.clone(),
            }));
        }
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

        let mut service = ThingService::with_event_bus(self.db.clone(), self.event_bus.clone())
            .for_workspace(ws_id)
            .with_tag_repository(self.db.clone());
        self.attach_declaration_hook(&mut service);
        Arc::new(service)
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
            let holder = format!("mcp:{workspace_id}");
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

/// Create the MCP router (mounted at `/mcp` by the composition layer).
///
/// Generic over the composition state `S` — axum 0.8 `nest()` requires
/// matching state types; `State<McpState>` extraction works for any
/// `S: FromRef<McpState>` (SEP contract, P4-Task15 pilot).
pub fn router<S>() -> axum::Router<S>
where
    S: Clone + Send + Sync + 'static,
    McpState: axum::extract::FromRef<S>,
{
    handlers::create_router()
}

/// Global MCP tool registry — process-wide, set-once at startup.
/// Deliberate global per the G-series plan (sanctioned, not an oversight).
static MCP_REGISTRY: std::sync::OnceLock<Arc<RwLock<HandlerRegistry>>> = std::sync::OnceLock::new();

/// Initialize the global MCP registry with the domain state slice.
///
/// The first call wins (OnceLock semantics); tool handlers are (re-)built
/// from the state passed to [`register_tools`].
pub fn init_mcp_registry(state: Option<Arc<McpState>>) -> Arc<RwLock<HandlerRegistry>> {
    MCP_REGISTRY
        .get_or_init(|| Arc::new(RwLock::new(HandlerRegistry::new(state))))
        .clone()
}

/// Get the global MCP registry (returns None if not yet initialized)
pub fn get_mcp_registry() -> Option<Arc<RwLock<HandlerRegistry>>> {
    MCP_REGISTRY.get().cloned()
}

/// Register tools to the global registry.
///
/// `state` is injected into every tool handler that needs it. Pass `None`
/// in tests: handlers then behave exactly as they did before state injection
/// when the global state was unset ("AppState not initialized").
pub async fn register_tools(state: Option<Arc<McpState>>) {
    let registry = init_mcp_registry(state.clone());
    let mut reg = registry.write().await;

    // Thing tools (7)
    reg.register(crate::domains::mcp::tools::thing::ThingProfileHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::SearchThingsHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::ThingPropertyGetHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::WritePropertiesHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::ThingCommandHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::CreateThingHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::thing::DeleteThingHandler::new(
        state.clone(),
    ));

    // Driver tools (2)
    reg.register(crate::domains::mcp::tools::driver::ListDriversHandler);
    reg.register(crate::domains::mcp::tools::driver::TestDriverHandler::new(
        state.clone(),
    ));

    // Job tools (4)
    reg.register(crate::domains::mcp::tools::job::ListSchedulesHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::job::CreateScheduleHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::job::UpdateScheduleHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::job::DeleteScheduleHandler::new(
        state.clone(),
    ));

    // Alarm tools (3)
    reg.register(crate::domains::mcp::tools::alarm_mcp::AlarmListHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::alarm_mcp::AlarmAcknowledgeHandler::new(
        state.clone(),
    ));
    reg.register(crate::domains::mcp::tools::alarm_mcp::AlarmRuleAddHandler::new(
        state.clone(),
    ));

    tracing::info!("Registered {} MCP tools: 7 thing, 2 driver, 4 job, 3 alarm", 16);
}
