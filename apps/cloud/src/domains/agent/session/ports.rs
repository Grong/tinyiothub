//! Composition ports — the seams where the composition layer (cloud) plugs
//! capabilities into the agent host without the agent crate depending on
//! not-yet-extracted or downstream domains.
//!
//! Task 14 后：通用缝（ExternalTool* traits / default_model / provider
//! settings）已迁入 `tinyiothub_agent`（`tools::external` / `config` /
//! `pool::provider`）；本文件只剩带数据/下游依赖的组合缝：
//!
//! - [`external_tool_registry`] — 从 MCP registry 按需派生
//!   `crate::domains::agent::tools::ExternalToolRegistry` 适配器（G3 —— 无注册
//!   静态，MCP_REGISTRY 是单一事实源）。
//! - [`WorkspaceAccess`] — workspace existence + tenant ownership lookup used
//!   by HTTP handlers. Implemented in cloud over
//!   `crate::domains::tenant::WorkspaceService` (tenant → agent edge stays one-way;
//!   agent must not depend on the tenant crate).
//! - [`StorageAutonomyPolicyReader`] — 桥 `db` crate 的 `Db` 门面自治策略
//!   委托到 crates/agent 的读取端口（Task 13）。

use std::sync::Arc;

use async_trait::async_trait;

use crate::domains::agent::tools::ExternalToolRegistry;

// ---------------------------------------------------------------------------
// External tool registry (MCP seam)
// ---------------------------------------------------------------------------

/// The external tool registry, derived on demand from the MCP tool registry
/// (G3 — OnceLock eliminated; MCP_REGISTRY is the single source of truth).
pub fn external_tool_registry() -> Option<Arc<dyn ExternalToolRegistry>> {
    crate::domains::mcp::get_mcp_registry().map(|registry| {
        Arc::new(crate::domains::mcp::agent_bridge::McpExternalToolRegistry::new(
            registry,
        )) as Arc<dyn ExternalToolRegistry>
    })
}

// ---------------------------------------------------------------------------
// Workspace access (tenant seam)
// ---------------------------------------------------------------------------

/// Workspace existence + tenant ownership lookup for HTTP handlers.
#[async_trait]
pub trait WorkspaceAccess: Send + Sync {
    /// The owning tenant_id of the workspace, `Ok(None)` when it does not
    /// exist, `Err` on lookup failure.
    async fn workspace_tenant_id(&self, workspace_id: &str) -> Result<Option<String>, String>;
}

/// Verify the workspace exists and belongs to the current tenant. Mirrors the
/// semantics of the tenant crate's `verify_workspace_access!` macro (which the
/// agent crate cannot use without a tenant dependency edge).
///
/// Expands to an early `return` with the same error responses as the original.
#[macro_export]
macro_rules! verify_workspace_access_port {
    ($state:expr, $claims:expr, $id:expr) => {{
        match $state.workspace_access.workspace_tenant_id(&$id).await {
            Ok(Some(tenant_id)) => {
                if tenant_id != $claims.tenant_id {
                    return ApiResponseBuilder::error_with_code(403, "无权访问此工作空间");
                }
            }
            Ok(None) => return ApiResponseBuilder::error_with_code(404, "工作空间不存在"),
            Err(e) => {
                tracing::error!("Failed to get workspace: {}", e);
                return ApiResponseBuilder::error("获取工作空间失败");
            }
        }
    }};
}

// ---------------------------------------------------------------------------
// Autonomy policy reader (storage seam)
// ---------------------------------------------------------------------------

/// `AutonomyPolicyReader` 的 cloud 适配器（Task 13）—— 桥 db crate 的
/// `Db` 门面（autonomy 委托）到 crates/agent 的读取端口：运行时 crate 不再
/// 直接依赖存储实现，组合层在此接线。
pub struct StorageAutonomyPolicyReader {
    db: Arc<tinyiothub_storage::Db>,
}

impl StorageAutonomyPolicyReader {
    pub fn new(db: Arc<tinyiothub_storage::Db>) -> Self {
        Self { db }
    }
}

#[async_trait]
impl crate::domains::agent::thing_agent::traits::AutonomyPolicyReader for StorageAutonomyPolicyReader {
    async fn load_autonomy(
        &self,
        workspace_id: &str,
    ) -> anyhow::Result<Option<tinyiothub_core::policy::AutonomyPolicy>> {
        Ok(self.db.load_autonomy_policy(workspace_id).await?)
    }
}

/// `TicketResolutionProvider` 的 cloud 适配器（工单 T7）—— 桥 db 门面的
/// `recent_ticket_resolutions` 到 agent crate 的注入端口；buzz 分层下
/// agent crate 不依赖 db，组合层在此接线。
pub struct DbTicketResolutionProvider {
    db: Arc<tinyiothub_storage::Db>,
}

impl DbTicketResolutionProvider {
    pub fn new(db: Arc<tinyiothub_storage::Db>) -> Self {
        Self { db }
    }
}

#[async_trait]
impl crate::domains::agent::thing_agent::traits::TicketResolutionProvider for DbTicketResolutionProvider {
    async fn recent_resolutions(
        &self,
        workspace_id: &str,
        thing_id: Option<&str>,
        limit: u32,
    ) -> anyhow::Result<Vec<(String, String)>> {
        // M2-c：真源切到 agent_memories 知识层（zone=Work，
        // tags=["ticket-resolution"]；content = "{title}\n{resolution}"）。
        let rows = tinyiothub_storage::memory::MemoryStore::new(self.db.pool().clone())
            .list_ticket_resolutions(workspace_id, "default", thing_id, i64::from(limit))
            .await?;
        Ok(rows
            .into_iter()
            .map(|(content, _)| {
                let mut lines = content.splitn(2, '\n');
                let title = lines.next().unwrap_or("").to_string();
                let resolution = lines.next().unwrap_or("").to_string();
                (title, resolution)
            })
            .collect())
    }
}
