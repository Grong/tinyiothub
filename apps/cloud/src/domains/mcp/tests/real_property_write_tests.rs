use std::sync::{Arc, Mutex};

use axum::extract::FromRef;
use serde_json::json;
use tinyiothub_core::driver::ResultValue;
use tinyiothub_core::driver::declaration::DeviceDeclarationRecord;
use tinyiothub_core::error::Error;
use tinyiothub_core::models::thing_command::ThingCommand;
use tinyiothub_runtime::driver::CommandOutcome;

use crate::domains::mcp::McpState;
use crate::domains::thing::property_write::PropertyWriteBackend;

struct FakeBackend {
    commands: Mutex<Vec<ThingCommand>>,
}

#[async_trait::async_trait]
impl PropertyWriteBackend for FakeBackend {
    fn has_worker(&self, _thing_id: &str) -> bool {
        true
    }

    async fn execute_and_wait(&self, cmd: ThingCommand) -> Result<CommandOutcome, Error> {
        self.commands.lock().expect("commands").push(cmd);
        Ok(CommandOutcome {
            success: true,
            error: None,
            cancelled: false,
            timed_out: false,
            result: None,
        })
    }

    async fn read_back(&self, _thing_id: &str, _names: &[String]) -> Result<Vec<ResultValue>, Error> {
        Ok(vec![ResultValue::new(
            "level".into(),
            "integer".into(),
            Some("10".into()),
        )])
    }
}

async fn seed_declaration(pool: &sqlx::SqlitePool, ws: &str) {
    let declaration = json!({
        "manifestVersion": "1.0",
        "driver": "demo",
        "driverVersion": "1.0.0",
        "stateFields": [{"name": "level", "type": "integer"}],
        "tools": [{
            "name": "set_level",
            "kind": "set",
            "targetField": "level",
            "parameters": {
                "type": "object",
                "properties": {"level": {"type": "integer"}},
                "required": ["level"]
            }
        }]
    });
    tinyiothub_storage::Db::new(pool.clone())
        .upsert_device_declaration(&DeviceDeclarationRecord {
            workspace_id: ws.into(),
            thing_id: "dev-1".into(),
            driver_name: "demo".into(),
            driver_version: "1.0.0".into(),
            declaration_json: declaration.to_string(),
            declaration_hash: "test-hash".into(),
            status: "active".into(),
            updated_at: "2026-12-28T00:00:00Z".into(),
        })
        .await
        .expect("device declaration");
}

#[tokio::test]
async fn write_property_uses_real_dispatch_when_flag_on() {
    let (app_state, pool) = crate::test_utils::setup_test_app_with_pool().await;
    let ws = "ws-mcp-real";
    crate::test_utils::seed_test_workspace(&pool, "tenant-mcp", ws).await;
    sqlx::query("INSERT INTO things (id, name, workspace_id, thing_type) VALUES ('dev-1','Dev',?,'device')")
        .bind(ws)
        .execute(&pool)
        .await
        .expect("thing");
    sqlx::query(
        "INSERT INTO thing_properties (id, thing_id, name, data_type, is_read_only) \
         VALUES ('prop-level','dev-1','level','integer',0)",
    )
    .execute(&pool)
    .await
    .expect("property");
    seed_declaration(&pool, ws).await;
    tinyiothub_storage::Db::new(pool.clone())
        .set_workspace_real_property_writes(ws, true)
        .await
        .expect("enable real writes");

    let backend = Arc::new(FakeBackend {
        commands: Mutex::new(Vec::new()),
    });
    let mut state = McpState::from_ref(&app_state);
    state.property_writes = Some(backend.clone());
    let mut events = state.event_bus.subscribe();

    let result = state
        .update_device_property_value(ws, "dev-1", "prop-level", "10")
        .await;
    assert!(result.is_ok(), "real write failed: {result:?}");
    assert_eq!(backend.commands.lock().expect("commands").len(), 1);
    assert!(events.try_recv().is_err(), "old event path must not run");
}
