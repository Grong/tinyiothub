// MCP HTTP Handlers
// HTTP endpoint handlers for MCP protocol (tools/list + tools/call)

use std::time::Instant;

use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Digest;
use tinyiothub_web::response::ApiResponseBuilder;

use super::McpState;
use super::tool_registry::{ToolError, ToolMetadata};

/// MCP auth context: workspace isolation for API Key authentication.
/// Unlike JWT-based auth (which had user_id/tenant_id), API Keys are bound
/// to a workspace and have no user identity.
#[derive(Debug, Clone)]
pub struct McpAuthContext {
    pub workspace_id: String,
    /// The API key ID used for this request (for audit logging)
    pub api_key_id: String,
    /// The API key name (for audit logging)
    pub api_key_name: String,
}

impl McpAuthContext {
    /// Returns the actor identifier based on how the context was authenticated.
    /// - "api_key" for API Key authenticated requests
    /// - "jwt" for JWT authenticated user requests
    /// - "heartbeat" for system-initiated heartbeat tasks
    pub fn actor_identifier(&self) -> &'static str {
        match self.api_key_id.as_str() {
            "heartbeat" => "heartbeat",
            "jwt" => "jwt",
            _ => "api_key",
        }
    }

    /// 真实调用者身份：JWT 是用户 id，heartbeat 是 agent id，API Key 是
    /// `api_key:<id>`。写入审计字段时用它，而不是来源类型。
    pub fn actor_label(&self) -> String {
        match self.api_key_id.as_str() {
            "jwt" | "heartbeat" => self.api_key_name.clone(),
            other => format!("api_key:{other}"),
        }
    }

    /// JWT 用户 id；系统任务与 API Key 没有用户身份。
    pub fn user_id(&self) -> Option<String> {
        (self.api_key_id == "jwt").then(|| self.api_key_name.clone())
    }

    /// Create context for JWT-authenticated user requests
    pub fn for_jwt(workspace_id: String, user_id: String) -> Self {
        Self {
            workspace_id,
            api_key_id: "jwt".to_string(),
            api_key_name: user_id,
        }
    }

    /// Create context for heartbeat system tasks
    pub fn for_heartbeat(workspace_id: String, agent_id: String) -> Self {
        Self {
            workspace_id,
            api_key_id: "heartbeat".to_string(),
            api_key_name: agent_id,
        }
    }
}

// Tokio task-local: survives await points within the same task (unlike thread_local)
tokio::task_local! {
    static MCP_CONTEXT_TASK: Option<McpAuthContext>;
}

// Thread-local fallback for synchronous/API Key paths
thread_local! {
    static MCP_CONTEXT: std::cell::RefCell<Option<McpAuthContext>> = const {
        std::cell::RefCell::new(None)
    };
}

/// Set MCP context for thread-local fallback (API Key path)
fn set_mcp_context(ctx: McpAuthContext) {
    MCP_CONTEXT.with(|c| *c.borrow_mut() = Some(ctx));
}

/// Get MCP context: tries task-local first (async path), then thread-local (sync fallback)
pub fn get_mcp_context() -> Option<McpAuthContext> {
    MCP_CONTEXT_TASK
        .try_with(|ctx| ctx.clone())
        .ok()
        .flatten()
        .or_else(|| MCP_CONTEXT.with(|ctx| ctx.borrow().clone()))
}

/// Run an async block with task-local MCP context set
pub async fn with_mcp_context<F, Fut, R>(ctx: McpAuthContext, f: F) -> R
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = R>,
{
    MCP_CONTEXT_TASK.scope(Some(ctx), f()).await
}

/// RAII guard for thread-local MCP context - clears on drop (API Key path)
pub(crate) struct McpContextGuard;

impl McpContextGuard {
    pub fn new(ctx: McpAuthContext) -> Self {
        set_mcp_context(ctx);
        McpContextGuard
    }
}

impl Drop for McpContextGuard {
    fn drop(&mut self) {
        MCP_CONTEXT.with(|ctx| *ctx.borrow_mut() = None);
    }
}

/// MCP JSON-RPC request
#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Value,
    #[serde(flatten)]
    pub method: JsonRpcMethod,
}

/// JSON-RPC method call
#[derive(Debug, Deserialize)]
#[serde(tag = "method", content = "params")]
pub enum JsonRpcMethod {
    /// Initialize the MCP session
    #[serde(rename = "initialize")]
    Initialize,
    /// List available tools
    #[serde(rename = "tools/list")]
    ToolsList,
    /// Call a specific tool
    #[serde(rename = "tools/call")]
    ToolsCall(ToolCallParams),
}

/// Parameters for tools/call
#[derive(Debug, Deserialize)]
pub struct ToolCallParams {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

/// MCP JSON-RPC response result
#[derive(Debug, Serialize)]
pub struct JsonRpcResult {
    pub tools: Vec<ToolMetadata>,
}

/// Create the MCP router with global registry.
///
/// Generic over the composition state `S` (SEP contract): nests into any
/// composition router whose state satisfies `McpState: FromRef<S>`; handlers
/// extract `State<McpState>` via `FromRef`.
pub fn create_router<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    McpState: axum::extract::FromRef<S>,
{
    Router::new()
        .route("/", post(handle_mcp_request))
        .route("/tools/list", post(handle_tools_list))
        .route("/tools/call", post(handle_tools_call))
}

/// Extract and validate API Key from X-API-Key header.
/// Returns McpAuthContext on success, ToolError on failure.
async fn extract_api_key(headers: &axum::http::HeaderMap, state: &McpState) -> Result<McpAuthContext, ToolError> {
    let raw_key = headers
        .get("X-API-Key")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| ToolError::Unauthorized("Missing X-API-Key header".into()))?;

    // Hash the incoming key for secure lookup
    let key_hash = format!("{:x}", sha2::Sha256::digest(raw_key.as_bytes()));

    // Look up by hash (secure, no prefix collision possible)
    let api_key = state
        .tenant_service
        .find_api_key_by_hash(&key_hash)
        .await
        .map_err(|e| ToolError::Internal(format!("Database error: {}", e)))?
        .ok_or_else(|| ToolError::Unauthorized("Invalid API key".into()))?;

    // Verify key is enabled
    if !api_key.is_enabled {
        return Err(ToolError::Unauthorized("API key is disabled".into()));
    }

    // Verify key is not revoked
    if api_key.is_revoked {
        return Err(ToolError::Unauthorized("API key has been revoked".into()));
    }

    // Verify key has not expired
    if let Some(expires_at) = &api_key.expires_at
        && let Ok(expires) = chrono::DateTime::parse_from_rfc3339(expires_at)
        && expires < chrono::Utc::now()
    {
        return Err(ToolError::Unauthorized("API key has expired".into()));
    }

    Ok(McpAuthContext {
        workspace_id: api_key.workspace_id.clone(),
        api_key_id: api_key.id.clone(),
        api_key_name: api_key.name.clone(),
    })
}

/// Handle all MCP requests
async fn handle_mcp_request(
    headers: axum::http::HeaderMap,
    State(state): State<McpState>,
    Json(request): Json<JsonRpcRequest>,
) -> Response {
    let ctx = match extract_api_key(&headers, &state).await {
        Ok(c) => c,
        Err(e) => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(401, e.to_string()).into_response();
        }
    };
    let _guard = McpContextGuard::new(ctx.clone());

    let registry = match super::get_mcp_registry() {
        Some(reg) => reg,
        None => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(500, "MCP registry not initialized")
                .into_response();
        }
    };

    let registry = registry.read().await;

    match request.method {
        JsonRpcMethod::Initialize => {
            let response = serde_json::json!({
                "jsonrpc": "2.0",
                "id": request.id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "serverInfo": {
                        "name": "tinyiothub",
                        "version": "1.0.0"
                    },
                    "capabilities": {
                        "tools": {}
                    }
                }
            });
            (StatusCode::OK, Json(response)).into_response()
        }
        JsonRpcMethod::ToolsList => {
            let tools = registry.list_tools();
            let response = serde_json::json!({
                "jsonrpc": "2.0",
                "id": request.id,
                "result": {
                    "tools": tools
                }
            });
            (StatusCode::OK, Json(response)).into_response()
        }
        JsonRpcMethod::ToolsCall(params) => {
            let args_for_log = params.arguments.clone();
            let sanitized_args = serde_json::to_string(&args_for_log).unwrap_or_else(|_| "<invalid JSON>".to_string());
            let start = Instant::now();

            match registry.get(&params.name) {
                Some(handler) => match handler.execute(params.arguments).await {
                    Ok(result) => {
                        let latency_ms = start.elapsed().as_millis() as u64;
                        tracing::info!(
                            tool = %params.name,
                            workspace_id = %ctx.workspace_id,
                            api_key_id = %ctx.api_key_id,
                            api_key_name = %ctx.api_key_name,
                            args = %sanitized_args,
                            latency_ms = %latency_ms,
                            success = true,
                            "MCP tool invocation succeeded"
                        );
                        let response = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": request.id,
                            "result": result
                        });
                        (StatusCode::OK, Json(response)).into_response()
                    }
                    Err(e) => {
                        let latency_ms = start.elapsed().as_millis() as u64;
                        tracing::error!(
                            tool = %params.name,
                            workspace_id = %ctx.workspace_id,
                            api_key_id = %ctx.api_key_id,
                            api_key_id = %ctx.api_key_id,
                            args = %sanitized_args,
                            latency_ms = %latency_ms,
                            success = false,
                            error = %e.to_string(),
                            "MCP tool invocation failed"
                        );
                        let code = match &e {
                            ToolError::InvalidParams(_) => 400,
                            ToolError::NotImplemented(_) => 501,
                            ToolError::Unauthorized(_) => 401,
                            ToolError::Forbidden(_) => 403,
                            ToolError::NotFound(_) => 404,
                            ToolError::RateLimited(_) => 429,
                            ToolError::ApiError(_, _) => 500,
                            ToolError::Internal(_) => 500,
                        };
                        ApiResponseBuilder::error_with_code::<serde_json::Value>(code, e.to_string()).into_response()
                    }
                },
                None => {
                    let latency_ms = start.elapsed().as_millis() as u64;
                    tracing::warn!(
                        tool = %params.name,
                        workspace_id = %ctx.workspace_id,
                        api_key_id = %ctx.api_key_id,
                        args = %sanitized_args,
                        latency_ms = %latency_ms,
                        success = false,
                        error = "Tool not found",
                        "MCP tool not found"
                    );
                    ApiResponseBuilder::error_with_code::<serde_json::Value>(
                        404,
                        format!("Tool not found: {}", params.name),
                    )
                    .into_response()
                }
            }
        }
    }
}

/// Handle tools/list endpoint
async fn handle_tools_list(headers: axum::http::HeaderMap, State(state): State<McpState>) -> Response {
    let ctx = match extract_api_key(&headers, &state).await {
        Ok(c) => c,
        Err(e) => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(401, e.to_string()).into_response();
        }
    };
    let _guard = McpContextGuard::new(ctx);

    let registry = match super::get_mcp_registry() {
        Some(reg) => reg,
        None => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(500, "MCP registry not initialized")
                .into_response();
        }
    };

    let registry = registry.read().await;
    let tools = registry.list_tools();
    ApiResponseBuilder::success(serde_json::json!({ "tools": tools })).into_response()
}

/// Handle tools/call endpoint
async fn handle_tools_call(
    headers: axum::http::HeaderMap,
    State(state): State<McpState>,
    Json(params): Json<ToolCallParams>,
) -> Response {
    let ctx = match extract_api_key(&headers, &state).await {
        Ok(c) => c,
        Err(e) => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(401, e.to_string()).into_response();
        }
    };
    let _guard = McpContextGuard::new(ctx.clone());

    let registry = match super::get_mcp_registry() {
        Some(reg) => reg,
        None => {
            return ApiResponseBuilder::error_with_code::<serde_json::Value>(500, "MCP registry not initialized")
                .into_response();
        }
    };

    let registry = registry.read().await;

    let args_for_log = params.arguments.clone();
    let sanitized_args = serde_json::to_string(&args_for_log).unwrap_or_else(|_| "<invalid JSON>".to_string());
    let start = Instant::now();

    match registry.get(&params.name) {
        Some(handler) => match handler.execute(params.arguments).await {
            Ok(result) => {
                let latency_ms = start.elapsed().as_millis() as u64;
                tracing::info!(
                    tool = %params.name,
                    workspace_id = %ctx.workspace_id,
                    api_key_id = %ctx.api_key_id,
                    args = %sanitized_args,
                    latency_ms = %latency_ms,
                    success = true,
                    "MCP tool invocation succeeded"
                );
                ApiResponseBuilder::success(result).into_response()
            }
            Err(e) => {
                let latency_ms = start.elapsed().as_millis() as u64;
                tracing::error!(
                    tool = %params.name,
                    workspace_id = %ctx.workspace_id,
                    api_key_id = %ctx.api_key_id,
                    args = %sanitized_args,
                    latency_ms = %latency_ms,
                    success = false,
                    error = %e.to_string(),
                    "MCP tool invocation failed"
                );
                let code = match &e {
                    ToolError::InvalidParams(_) => 400,
                    ToolError::NotImplemented(_) => 501,
                    ToolError::Unauthorized(_) => 401,
                    ToolError::Forbidden(_) => 403,
                    ToolError::NotFound(_) => 404,
                    ToolError::RateLimited(_) => 429,
                    ToolError::ApiError(code, _) => *code,
                    ToolError::Internal(_) => 500,
                };
                ApiResponseBuilder::error_with_code::<serde_json::Value>(code, e.to_string()).into_response()
            }
        },
        None => {
            let latency_ms = start.elapsed().as_millis() as u64;
            tracing::warn!(
                tool = %params.name,
                workspace_id = %ctx.workspace_id,
                api_key_id = %ctx.api_key_id,
                args = %sanitized_args,
                latency_ms = %latency_ms,
                success = false,
                error = "Tool not found",
                "MCP tool not found"
            );
            ApiResponseBuilder::error_with_code::<serde_json::Value>(404, format!("Tool not found: {}", params.name))
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;

    use super::*;
    use crate::domains::mcp::tool_registry::ToolHandler;

    /// 审计字段要写真实调用者，而不是来源类型（AI 确认曾一律记成 heartbeat）。
    #[test]
    fn actor_label_reports_the_real_caller() {
        let jwt = McpAuthContext::for_jwt("ws".into(), "user-42".into());
        assert_eq!(jwt.actor_label(), "user-42");
        assert_eq!(jwt.user_id().as_deref(), Some("user-42"));

        let agent = McpAuthContext::for_heartbeat("ws".into(), "agent:main".into());
        assert_eq!(agent.actor_label(), "agent:main");
        assert_eq!(agent.user_id(), None, "系统任务没有用户身份");

        let api_key = McpAuthContext {
            workspace_id: "ws".into(),
            api_key_id: "key-7".into(),
            api_key_name: "deploy".into(),
        };
        assert_eq!(api_key.actor_label(), "api_key:key-7");
        assert_eq!(api_key.user_id(), None);
    }

    #[allow(dead_code)]
    struct DummyHandler;

    #[async_trait]
    impl ToolHandler for DummyHandler {
        fn name(&self) -> &str {
            "test_tool"
        }

        fn description(&self) -> &str {
            "A test tool"
        }

        fn input_schema(&self) -> crate::domains::mcp::tool_registry::InputSchema {
            crate::domains::mcp::tool_registry::InputSchema::object(vec![], std::collections::HashMap::new())
        }

        async fn execute(&self, args: Value) -> Result<Value, ToolError> {
            Ok(args)
        }
    }

    #[test]
    fn test_json_rpc_request_deserialize() {
        let json = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let request: JsonRpcRequest = serde_json::from_str(json).unwrap();
        assert!(matches!(request.method, JsonRpcMethod::ToolsList));
    }

    #[test]
    fn test_json_rpc_call_params_deserialize() {
        let json =
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"test_tool","arguments":{"foo":"bar"}}}"#;
        let request: JsonRpcRequest = serde_json::from_str(json).unwrap();
        assert!(matches!(request.method, JsonRpcMethod::ToolsCall(_)));
    }

    #[test]
    fn test_mcp_auth_context_actor_identifier() {
        let ctx = McpAuthContext {
            workspace_id: "ws-001".to_string(),
            api_key_id: "key-001".to_string(),
            api_key_name: "TestKey".to_string(),
        };
        assert_eq!(ctx.actor_identifier(), "api_key");
    }
}
