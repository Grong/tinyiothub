//! Shared real property-write service.
//!
//! Resolves a property name to the unique declared Set tool, dispatches the
//! real driver command, and requires a device readback before reporting
//! success. The per-workspace switch keeps the old event path when disabled.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use tinyiothub_core::driver::ResultValue;
use tinyiothub_core::driver::declaration::DeviceDeclaration;
use tinyiothub_core::driver::manifest::ToolKindDecl;
use tinyiothub_core::driver::schema::validate_params;
use tinyiothub_core::error::Error;
use tinyiothub_core::models::thing_command::ThingCommand;
use tinyiothub_runtime::access::resources::{ResourceClaim, ResourceResolver, device_claim};
use tinyiothub_runtime::arbitration::{ArbitrationRegistry, DEFAULT_LEASE_TTL, Lease, ResourceMode, ResourceSpec};
use tinyiothub_runtime::driver::CommandOutcome;
use tinyiothub_storage::Db;

const READBACK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyWriteOutcome {
    Completed { readback: BTreeMap<String, String> },
    Unknown { reason: String },
    Refused { reason: String },
    Failed { reason: String },
}

/// Map a property-write outcome into the existing core error contract used by
/// the MCP / admin entrypoints.
pub fn outcome_result(outcome: PropertyWriteOutcome) -> Result<(), Error> {
    match outcome {
        PropertyWriteOutcome::Completed { .. } => Ok(()),
        PropertyWriteOutcome::Refused { reason } => {
            Err(Error::ValidationError(format!("property write refused: {reason}")))
        }
        PropertyWriteOutcome::Unknown { reason } => {
            Err(Error::DriverError(format!("property write result unknown: {reason}")))
        }
        PropertyWriteOutcome::Failed { reason } => Err(Error::DriverError(format!("property write failed: {reason}"))),
    }
}

#[async_trait]
pub trait PropertyWriteBackend: Send + Sync {
    fn has_worker(&self, thing_id: &str) -> bool;
    async fn execute_and_wait(&self, cmd: ThingCommand) -> Result<CommandOutcome, Error>;
    async fn read_back(&self, thing_id: &str, names: &[String]) -> Result<Vec<ResultValue>, Error>;
}

pub struct DataServerBackend(pub Arc<tinyiothub_runtime::DataServer>);

#[async_trait]
impl PropertyWriteBackend for DataServerBackend {
    fn has_worker(&self, thing_id: &str) -> bool {
        self.0.workers().get(thing_id).is_some()
    }

    async fn execute_and_wait(&self, cmd: ThingCommand) -> Result<CommandOutcome, Error> {
        self.0.execute_command_with_lease_and_wait(cmd, None).await
    }

    async fn read_back(&self, thing_id: &str, names: &[String]) -> Result<Vec<ResultValue>, Error> {
        self.0.read_values(thing_id, names.to_vec()).await
    }
}

pub struct PropertyWriteContext<'a> {
    pub workspace_id: &'a str,
    pub holder: &'a str,
    pub backend: Option<&'a dyn PropertyWriteBackend>,
    pub arbitration: Option<&'a Arc<ArbitrationRegistry>>,
    pub resources: Option<&'a Arc<dyn ResourceResolver>>,
    pub acquire_lease: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct PlannedWrite {
    property: String,
    command: ThingCommand,
}

/// Fail-closed workspace flag lookup shared by all four entrypoints.
pub(crate) async fn real_property_writes_enabled(db: &Db, workspace_id: &str) -> Result<bool, String> {
    match db.get_workspace_real_property_writes(workspace_id).await {
        Ok(Some(value)) => Ok(value != 0),
        Ok(None) => Err(format!("workspace '{workspace_id}' not found")),
        Err(error) => Err(format!("real_property_writes lookup failed: {error}")),
    }
}

pub async fn write_properties(
    db: &Db,
    thing_id: &str,
    properties: &BTreeMap<String, Value>,
    ctx: &PropertyWriteContext<'_>,
) -> PropertyWriteOutcome {
    if properties.is_empty() {
        return PropertyWriteOutcome::Refused {
            reason: "properties cannot be empty".to_string(),
        };
    }
    let enabled = match real_property_writes_enabled(db, ctx.workspace_id).await {
        Ok(enabled) => enabled,
        Err(reason) => return PropertyWriteOutcome::Refused { reason },
    };
    if !enabled {
        return PropertyWriteOutcome::Refused {
            reason: "real property writes disabled for workspace".to_string(),
        };
    }
    let thing = match db.find_thing_by_id_scoped(thing_id, ctx.workspace_id).await {
        Ok(Some(thing)) => thing,
        Ok(None) => {
            return PropertyWriteOutcome::Refused {
                reason: format!("thing '{thing_id}' not found"),
            };
        }
        Err(error) => {
            return PropertyWriteOutcome::Refused {
                reason: format!("failed to load thing: {error}"),
            };
        }
    };
    if thing.thing_type != "device" {
        return PropertyWriteOutcome::Refused {
            reason: format!("thing '{thing_id}' is not a device"),
        };
    }
    let property_rows = match db.find_thing_properties_by_thing_id(thing_id).await {
        Ok(rows) => rows,
        Err(error) => {
            return PropertyWriteOutcome::Refused {
                reason: format!("failed to load properties: {error}"),
            };
        }
    };
    for name in properties.keys() {
        let Some(row) = property_rows.iter().find(|row| &row.name == name) else {
            return PropertyWriteOutcome::Refused {
                reason: format!("property '{name}' not found"),
            };
        };
        if row.is_read_only != 0 {
            return PropertyWriteOutcome::Refused {
                reason: format!("property '{name}' is read-only"),
            };
        }
        if row.source.as_deref() == Some("derived") {
            return PropertyWriteOutcome::Refused {
                reason: format!("property '{name}' is derived"),
            };
        }
    }
    let declaration = match db.find_device_declaration(ctx.workspace_id, thing_id).await {
        Ok(Some(record)) => match serde_json::from_str::<DeviceDeclaration>(&record.declaration_json) {
            Ok(declaration) => declaration,
            Err(error) => {
                return PropertyWriteOutcome::Refused {
                    reason: format!("invalid device declaration: {error}"),
                };
            }
        },
        Ok(None) => {
            return PropertyWriteOutcome::Refused {
                reason: format!("thing '{thing_id}' has no device declaration"),
            };
        }
        Err(error) => {
            return PropertyWriteOutcome::Refused {
                reason: format!("failed to load device declaration: {error}"),
            };
        }
    };
    let planned = match plan_writes(&declaration, properties) {
        Ok(planned) => planned,
        Err(error) => return PropertyWriteOutcome::Refused { reason: error },
    };
    let Some(backend) = ctx.backend else {
        return PropertyWriteOutcome::Refused {
            reason: "property write backend unavailable".to_string(),
        };
    };
    if !backend.has_worker(thing_id) {
        return PropertyWriteOutcome::Refused {
            reason: format!("no driver worker for thing '{thing_id}'"),
        };
    }
    let Some(registry) = ctx.arbitration else {
        return PropertyWriteOutcome::Refused {
            reason: "arbitration unavailable".to_string(),
        };
    };
    if let Some(reason) = registry.stop_reason(thing_id) {
        return PropertyWriteOutcome::Refused {
            reason: format!("stopped: {reason}"),
        };
    }
    let names: Vec<String> = properties.keys().cloned().collect();
    let _lease: Option<Lease> = if ctx.acquire_lease {
        let claims = match ctx.resources {
            Some(resolver) => match resolver.resolve_properties(ctx.workspace_id, thing_id, &names).await {
                Ok(claims) if !claims.is_empty() => claims,
                Ok(_) => vec![device_claim()],
                Err(error) => {
                    return PropertyWriteOutcome::Refused {
                        reason: format!("resource resolution failed: {error}"),
                    };
                }
            },
            None => vec![device_claim()],
        };
        let specs = resource_specs(&claims);
        match registry.try_acquire_resources(thing_id, ctx.holder.to_string(), &specs, DEFAULT_LEASE_TTL) {
            Ok(lease) => Some(lease),
            Err(busy) => {
                return PropertyWriteOutcome::Refused {
                    reason: format!("busy: {busy}"),
                };
            }
        }
    } else {
        None
    };
    execute_planned(thing_id, &planned, backend).await
}

fn resource_specs(claims: &[ResourceClaim]) -> Vec<ResourceSpec> {
    claims
        .iter()
        .map(|claim| ResourceSpec {
            id: claim.id.clone(),
            mode: if claim.exclusive {
                ResourceMode::Exclusive
            } else {
                ResourceMode::Shared
            },
            capacity: if claim.exclusive { 1 } else { claim.capacity },
        })
        .collect()
}

pub(crate) fn plan_writes(
    declaration: &DeviceDeclaration,
    properties: &BTreeMap<String, Value>,
) -> Result<Vec<PlannedWrite>, String> {
    let mut planned = Vec::with_capacity(properties.len());
    for (name, value) in properties {
        let tools: Vec<_> = declaration
            .tools
            .iter()
            .filter(|tool| tool.kind == ToolKindDecl::Set && tool.target_field.as_deref() == Some(name.as_str()))
            .collect();
        if tools.len() != 1 {
            return Err(format!(
                "property '{name}' must resolve to exactly one set tool, found {}",
                tools.len()
            ));
        }
        let field = declaration
            .state_fields
            .iter()
            .find(|field| &field.name == name)
            .ok_or_else(|| format!("property '{name}' is not declared"))?;
        if field.read_only {
            return Err(format!("property '{name}' is read-only"));
        }
        let coerced = coerce_scalar(value, &field.data_type).map_err(|error| format!("property '{name}': {error}"))?;
        let mut params = serde_json::Map::new();
        params.insert(name.clone(), coerced);
        let params = Value::Object(params);
        let tool = tools[0];
        validate_params(&tool.parameters, &params)
            .map_err(|error| format!("property '{name}': invalid set parameters: {error}"))?;
        planned.push(PlannedWrite {
            property: name.clone(),
            command: ThingCommand {
                id: uuid::Uuid::new_v4().to_string(),
                thing_id: String::new(),
                name: tool.name.clone(),
                display_name: None,
                description: None,
                parameters: Some(params.to_string()),
                created_at: chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            },
        });
    }
    Ok(planned)
}

fn coerce_scalar(value: &Value, data_type: &str) -> Result<Value, String> {
    match data_type {
        "integer" => match value {
            Value::Number(number) => number
                .as_i64()
                .map(Value::from)
                .ok_or_else(|| "expected an integer".to_string()),
            Value::String(text) => text
                .parse::<i64>()
                .map(Value::from)
                .map_err(|_| "expected an integer".to_string()),
            _ => Err("expected an integer".to_string()),
        },
        "number" => {
            let number = match value {
                Value::Number(number) => number.as_f64(),
                Value::String(text) => text.parse::<f64>().ok(),
                _ => None,
            };
            number
                .and_then(serde_json::Number::from_f64)
                .map(Value::Number)
                .ok_or_else(|| "expected a number".to_string())
        }
        "boolean" => match value {
            Value::Bool(value) => Ok(Value::Bool(*value)),
            Value::String(text) if text.eq_ignore_ascii_case("true") => Ok(Value::Bool(true)),
            Value::String(text) if text.eq_ignore_ascii_case("false") => Ok(Value::Bool(false)),
            _ => Err("expected a boolean".to_string()),
        },
        "string" => match value {
            Value::String(value) => Ok(Value::String(value.clone())),
            Value::Number(_) | Value::Bool(_) => Ok(Value::String(value.to_string())),
            _ => Err("expected a string".to_string()),
        },
        other => Err(format!("unsupported property type '{other}'")),
    }
}

pub(crate) async fn execute_planned(
    thing_id: &str,
    planned: &[PlannedWrite],
    backend: &dyn PropertyWriteBackend,
) -> PropertyWriteOutcome {
    for planned in planned {
        let mut command = planned.command.clone();
        command.thing_id = thing_id.to_string();
        let outcome = match backend.execute_and_wait(command).await {
            Ok(outcome) => outcome,
            Err(error) => {
                return PropertyWriteOutcome::Unknown {
                    reason: format!("property '{}' command outcome unavailable: {error}", planned.property),
                };
            }
        };
        if outcome.timed_out || outcome.cancelled {
            return PropertyWriteOutcome::Unknown {
                reason: format!("property '{}' command outcome is unknown", planned.property),
            };
        }
        if !outcome.success {
            let error = outcome.error.unwrap_or_else(|| "driver reported failure".to_string());
            return PropertyWriteOutcome::Failed {
                reason: format!("property '{}' failed: {error}", planned.property),
            };
        }
    }
    let names: Vec<String> = planned.iter().map(|planned| planned.property.clone()).collect();
    let readback = match tokio::time::timeout(READBACK_TIMEOUT, backend.read_back(thing_id, &names)).await {
        Ok(Ok(values)) => values,
        Ok(Err(error)) => {
            return PropertyWriteOutcome::Unknown {
                reason: format!("readback failed: {error}"),
            };
        }
        Err(_) => {
            return PropertyWriteOutcome::Unknown {
                reason: "readback timed out".to_string(),
            };
        }
    };
    let mut values = BTreeMap::new();
    for name in names {
        let Some(value) = readback
            .iter()
            .find(|value| value.name == name)
            .and_then(|value| value.value.clone())
        else {
            return PropertyWriteOutcome::Unknown {
                reason: format!("readback missing property '{name}'"),
            };
        };
        values.insert(name, value);
    }
    PropertyWriteOutcome::Completed { readback: values }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use async_trait::async_trait;
    use serde_json::{Value, json};
    use tinyiothub_core::driver::ResultValue;
    use tinyiothub_core::driver::declaration::{DeviceDeclaration, DeviceDeclarationRecord};
    use tinyiothub_core::error::Error;
    use tinyiothub_core::models::thing_command::ThingCommand;
    use tinyiothub_runtime::driver::CommandOutcome;

    use super::*;

    fn declaration(tools: Value) -> DeviceDeclaration {
        serde_json::from_value(json!({
            "manifestVersion": "1.0",
            "driver": "demo",
            "driverVersion": "1.0.0",
            "stateFields": [{"name": "level", "type": "integer"}],
            "tools": tools
        }))
        .expect("declaration")
    }

    fn set_level_tool() -> Value {
        json!([{
            "name": "set_level",
            "kind": "set",
            "targetField": "level",
            "parameters": {
                "type": "object",
                "properties": {"level": {"type": "integer"}},
                "required": ["level"]
            }
        }])
    }

    #[test]
    fn plan_requires_one_set_tool_per_property() {
        let properties = BTreeMap::from([("level".to_string(), json!(42))]);
        assert!(plan_writes(&declaration(json!([])), &properties).is_err());

        let duplicate = json!([
            {
                "name": "set_level_a",
                "kind": "set",
                "targetField": "level",
                "parameters": {
                    "type": "object",
                    "properties": {"level": {"type": "integer"}},
                    "required": ["level"]
                }
            },
            {
                "name": "set_level_b",
                "kind": "set",
                "targetField": "level",
                "parameters": {
                    "type": "object",
                    "properties": {"level": {"type": "integer"}},
                    "required": ["level"]
                }
            }
        ]);
        assert!(plan_writes(&declaration(duplicate), &properties).is_err());
    }

    #[test]
    fn plan_coerces_scalar_to_declared_type() {
        let planned = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!("42"))]),
        )
        .expect("plan");
        assert_eq!(planned[0].property, "level");
        assert_eq!(planned[0].command.name, "set_level");
        assert_eq!(
            planned[0]
                .command
                .parameters
                .as_deref()
                .map(|raw| serde_json::from_str::<Value>(raw).expect("parameters")),
            Some(json!({"level": 42}))
        );

        let invalid = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!("not-an-int"))]),
        );
        assert!(invalid.is_err());
    }

    struct FakeBackend {
        commands: Mutex<Vec<ThingCommand>>,
        outcome: Mutex<CommandOutcome>,
        readback: Mutex<Vec<ResultValue>>,
        worker: bool,
    }

    impl FakeBackend {
        fn new(outcome: CommandOutcome, readback: Vec<ResultValue>) -> Self {
            Self {
                commands: Mutex::new(Vec::new()),
                outcome: Mutex::new(outcome),
                readback: Mutex::new(readback),
                worker: true,
            }
        }
    }

    #[async_trait]
    impl PropertyWriteBackend for FakeBackend {
        fn has_worker(&self, _thing_id: &str) -> bool {
            self.worker
        }

        async fn execute_and_wait(&self, cmd: ThingCommand) -> Result<CommandOutcome, Error> {
            self.commands.lock().expect("commands").push(cmd);
            Ok(self.outcome.lock().expect("outcome").clone())
        }

        async fn read_back(&self, _thing_id: &str, _names: &[String]) -> Result<Vec<ResultValue>, Error> {
            Ok(self.readback.lock().expect("readback").clone())
        }
    }

    fn successful_outcome() -> CommandOutcome {
        CommandOutcome {
            success: true,
            error: None,
            cancelled: false,
            timed_out: false,
            result: None,
        }
    }

    fn declaration_json() -> Value {
        json!({
            "manifestVersion": "1.0",
            "driver": "demo",
            "driverVersion": "1.0.0",
            "stateFields": [{"name": "level", "type": "integer"}],
            "tools": set_level_tool()
        })
    }

    async fn seeded_db(ws: &str, with_declaration: bool) -> (Db, sqlx::SqlitePool) {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory pool");
        tinyiothub_storage::migrations::run_migrations(&pool)
            .await
            .expect("migrations");
        crate::test_utils::seed_test_workspace(&pool, "tenant-rpw", ws).await;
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
        let db = Db::new(pool.clone());
        if with_declaration {
            db.upsert_device_declaration(&DeviceDeclarationRecord {
                workspace_id: ws.into(),
                thing_id: "dev-1".into(),
                driver_name: "demo".into(),
                driver_version: "1.0.0".into(),
                declaration_json: declaration_json().to_string(),
                declaration_hash: "test-hash".into(),
                status: "active".into(),
                updated_at: "2026-12-28T00:00:00Z".into(),
            })
            .await
            .expect("device declaration");
        }
        db.set_workspace_real_property_writes(ws, true)
            .await
            .expect("enable real writes");
        (db, pool)
    }

    fn level_properties() -> BTreeMap<String, Value> {
        BTreeMap::from([("level".to_string(), json!(10))])
    }

    fn context<'a>(
        ws: &'a str,
        backend: Option<&'a dyn PropertyWriteBackend>,
        arbitration: Option<&'a Arc<ArbitrationRegistry>>,
        acquire_lease: bool,
    ) -> PropertyWriteContext<'a> {
        PropertyWriteContext {
            workspace_id: ws,
            holder: "test",
            backend,
            arbitration,
            resources: None,
            acquire_lease,
        }
    }

    fn refused_reason(outcome: PropertyWriteOutcome) -> String {
        match outcome {
            PropertyWriteOutcome::Refused { reason } => reason,
            other => panic!("expected Refused, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn execute_planned_unknowns_when_readback_is_missing() {
        let planned = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!(42))]),
        )
        .expect("plan");
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let outcome = execute_planned("dev-1", &planned, &backend).await;
        assert!(matches!(outcome, PropertyWriteOutcome::Unknown { .. }));
    }

    #[tokio::test]
    async fn execute_planned_unknowns_when_command_times_out() {
        let planned = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!(42))]),
        )
        .expect("plan");
        let mut outcome = successful_outcome();
        outcome.timed_out = true;
        let backend = FakeBackend::new(
            outcome,
            vec![ResultValue::new("level".into(), "integer".into(), Some("42".into()))],
        );
        let result = execute_planned("dev-1", &planned, &backend).await;
        assert!(matches!(result, PropertyWriteOutcome::Unknown { .. }));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_flag_is_off() {
        let ws = "ws-rpw-off";
        let (db, _pool) = seeded_db(ws, true).await;
        db.set_workspace_real_property_writes(ws, false)
            .await
            .expect("disable real writes");
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("disabled"));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_arbitration_is_missing() {
        let ws = "ws-rpw-no-arbitration";
        let (db, _pool) = seeded_db(ws, true).await;
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), None, false),
        )
        .await;
        assert!(refused_reason(outcome).contains("arbitration unavailable"));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_backend_is_missing() {
        let ws = "ws-rpw-no-backend";
        let (db, _pool) = seeded_db(ws, true).await;
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, None, Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("backend unavailable"));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_worker_is_missing() {
        let ws = "ws-rpw-no-worker";
        let (db, _pool) = seeded_db(ws, true).await;
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let mut backend = backend;
        backend.worker = false;
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("no driver worker"));
    }

    #[tokio::test]
    async fn write_properties_refuses_the_stop_gate() {
        let ws = "ws-rpw-stop";
        let (db, _pool) = seeded_db(ws, true).await;
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        registry.set_stop("dev-1", "e-stop".into(), Duration::from_secs(60));
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("stopped"));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_the_lease_is_busy() {
        let ws = "ws-rpw-busy";
        let (db, _pool) = seeded_db(ws, true).await;
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let _held = registry.try_acquire_default("dev-1", "other".into()).expect("held");
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), true),
        )
        .await;
        assert!(refused_reason(outcome).contains("busy"));
    }

    #[tokio::test]
    async fn write_properties_refuses_a_read_only_property() {
        let ws = "ws-rpw-readonly";
        let (db, pool) = seeded_db(ws, true).await;
        sqlx::query("UPDATE thing_properties SET is_read_only = 1 WHERE id = 'prop-level'")
            .execute(&pool)
            .await
            .expect("read-only");
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("read-only"));
    }

    #[tokio::test]
    async fn write_properties_refuses_a_derived_property() {
        let ws = "ws-rpw-derived";
        let (db, pool) = seeded_db(ws, true).await;
        sqlx::query("UPDATE thing_properties SET source = 'derived' WHERE id = 'prop-level'")
            .execute(&pool)
            .await
            .expect("derived");
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("derived"));
    }

    #[tokio::test]
    async fn write_properties_refuses_when_the_declaration_is_missing() {
        let ws = "ws-rpw-no-declaration";
        let (db, _pool) = seeded_db(ws, false).await;
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("no device declaration"));
    }

    #[tokio::test]
    async fn write_properties_fails_closed_when_the_flag_lookup_fails() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory pool");
        let db = Db::new(pool);
        let backend = FakeBackend::new(successful_outcome(), vec![]);
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context("ws-rpw-broken", Some(&backend), Some(&registry), false),
        )
        .await;
        assert!(refused_reason(outcome).contains("lookup failed"));
    }

    #[tokio::test]
    async fn write_properties_completes_and_acquires_the_lease() {
        let ws = "ws-rpw-success";
        let (db, _pool) = seeded_db(ws, true).await;
        let backend = FakeBackend::new(
            successful_outcome(),
            vec![ResultValue::new("level".into(), "integer".into(), Some("10".into()))],
        );
        let registry = Arc::new(ArbitrationRegistry::default());
        let outcome = write_properties(
            &db,
            "dev-1",
            &level_properties(),
            &context(ws, Some(&backend), Some(&registry), true),
        )
        .await;
        assert_eq!(
            outcome,
            PropertyWriteOutcome::Completed {
                readback: BTreeMap::from([("level".to_string(), "10".to_string())]),
            }
        );
        assert_eq!(backend.commands.lock().expect("commands").len(), 1);
    }

    #[tokio::test]
    async fn execute_planned_completes_with_multi_property_readback() {
        let declaration: DeviceDeclaration = serde_json::from_value(json!({
            "manifestVersion": "1.0",
            "driver": "demo",
            "driverVersion": "1.0.0",
            "stateFields": [
                {"name": "level", "type": "integer"},
                {"name": "mode", "type": "integer"}
            ],
            "tools": [
                {
                    "name": "set_level",
                    "kind": "set",
                    "targetField": "level",
                    "parameters": {
                        "type": "object",
                        "properties": {"level": {"type": "integer"}},
                        "required": ["level"]
                    }
                },
                {
                    "name": "set_mode",
                    "kind": "set",
                    "targetField": "mode",
                    "parameters": {
                        "type": "object",
                        "properties": {"mode": {"type": "integer"}},
                        "required": ["mode"]
                    }
                }
            ]
        }))
        .expect("declaration");
        let planned = plan_writes(
            &declaration,
            &BTreeMap::from([("level".to_string(), json!(42)), ("mode".to_string(), json!(1))]),
        )
        .expect("plan");
        let backend = FakeBackend::new(
            successful_outcome(),
            vec![
                ResultValue::new("level".into(), "integer".into(), Some("42".into())),
                ResultValue::new("mode".into(), "integer".into(), Some("1".into())),
            ],
        );
        let outcome = execute_planned("dev-1", &planned, &backend).await;
        assert_eq!(
            outcome,
            PropertyWriteOutcome::Completed {
                readback: BTreeMap::from([
                    ("level".to_string(), "42".to_string()),
                    ("mode".to_string(), "1".to_string()),
                ]),
            }
        );
        assert_eq!(backend.commands.lock().expect("commands").len(), 2);
    }

    #[tokio::test]
    async fn execute_planned_unknowns_when_command_is_cancelled() {
        let planned = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!(42))]),
        )
        .expect("plan");
        let mut outcome = successful_outcome();
        outcome.cancelled = true;
        let backend = FakeBackend::new(
            outcome,
            vec![ResultValue::new("level".into(), "integer".into(), Some("42".into()))],
        );
        let result = execute_planned("dev-1", &planned, &backend).await;
        assert!(matches!(result, PropertyWriteOutcome::Unknown { .. }));
    }

    #[tokio::test]
    async fn execute_planned_completes_with_device_readback() {
        let planned = plan_writes(
            &declaration(set_level_tool()),
            &BTreeMap::from([("level".to_string(), json!(42))]),
        )
        .expect("plan");
        let backend = FakeBackend::new(
            successful_outcome(),
            vec![ResultValue::new("level".into(), "integer".into(), Some("42".into()))],
        );
        let outcome = execute_planned("dev-1", &planned, &backend).await;
        assert_eq!(
            outcome,
            PropertyWriteOutcome::Completed {
                readback: BTreeMap::from([("level".to_string(), "42".to_string())]),
            }
        );
        assert_eq!(backend.commands.lock().expect("commands").len(), 1);
    }
}
