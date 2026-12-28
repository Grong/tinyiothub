# Edge 真实属性写入（P2b）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 打开 per-workspace `real_property_writes` 后，`set_device`、MCP、admin、composite 四个属性写入口都通过声明的 Set 工具真实下发到设备，执行前检查 stop / 资源租约，成功必须来自设备读回；开关关闭时完全保留今天的事件路径。

**Architecture:** workspace 开关 + 运行时新增一次性属性读回 + 云端共享 `property_write` 服务（声明解析、`target_field` 唯一匹配、类型化参数、claim、命令、读回、结果分类）+ 四个入口只做开关分支和结果映射。读回走 worker 的 `ReadValues` 命令，结果来自设备读而不是 cache；真实路径不再发布合成的属性变更事件。

**Tech Stack:** Rust 2024、Tokio、SQLx、现有 runtime / cloud tests。

**Spec:** `docs/superpowers/specs/2026-12-19-edge-device-access-host-design.md`（§6.6-1、§6.6-2、§6.6-4、§12-5）

## Program map

P2b（本文件）覆盖四个属性写入口：`set_device`、MCP、admin、composite。P2a（超时落 unknown）与 P1（共享运行时 P0）均已在本分支之前完成/提交。

**本计划明确不包含：**

- 为这些直接属性写工具新建 Job / Effect / reconciliation Decision；这些入口当前没有 Effect，未知会作为一个明确标记的“未知”非成功结果返回，不创建对账 Decision。
- 把读回值注入采样器 / ThingCache；读回只作为设备点读结果返回，normal poll/push 更新 cache。
- 多属性读回的前端展示；单属性读回沿用现有 `readback` 工具视图，多属性结果额外带 `readbacks` 数组。
- composite 的 unknown 回滚语义改变；遇到 unknown 仍按现有 composite 失败/回滚行为处理。
- 运行时硬超时/驱动强杀；读回超时由属性写服务按固定预算返回未知。

## Global Constraints

- 开关：`workspaces.real_property_writes INTEGER NOT NULL DEFAULT 0`；默认关。
- 开关关闭时保留原事件路径，不能额外创建设备命令。
- 真实路径必须唯一解析一个 `kind=set` 且 `target_field` 相等的声明工具；0 个或多个都拒绝。
- 真实路径必须检查 stop 闸门并取得资源租约；composite 使用 run-wide 租约，不重复 claim。
- 命令成功但读回缺失、读回失败/超时、命令超时或取消，结果必须是 `Unknown`，绝不能是成功。
- 参数类型与字段 `data_type` 一致；不得把非布尔/非数值字符串默认当成功。
- 真实路径不发布合成的 PropertyChange 事件。命令事件与读数事件不混用。
- SQL 只在 `crates/db`；不改 core Stable 枚举；runtime 的 `WorkerCommand` / `CommandOutcome` 变更是 Beta 级增量。
- 每个任务单提交，提交前 `cargo fmt --all -- --check`。

## Review Focus

- 关闭开关：四个入口仍走今天的事件路径，且不创建命令。
- 打开开关：真实 Set 工具被执行，参数是 `{target_field: coerced_value}`，且没有合成 PropertyChange。
- 属性没有 Set 工具、Set 工具重复、字段只读/派生：在任何命令前拒绝。
- stop 闸门/租约 busy：拒绝，不派发。
- 命令成功但读回缺失、读回失败、读回超时：结果 unknown，不成功。
- 命令超时或取消：结果 unknown，不成功。
- 读回值来自设备读，不是 cache；结果返回设备读到的 after 值。
- composite 在 run-wide 租约内执行属性写，不因二次 claim 自锁。

---

### Task 1: per-workspace 开关与 admin API

**Files:**
- Create: `crates/db/migrations/20261228000001_workspace_real_property_writes.sql`
- Modify: `crates/db/src/workspace.rs`
- Modify: `apps/cloud/src/domains/driver/declaration/handler.rs`
- Modify: `apps/cloud/src/tests/access_declaration_api_test.rs`

**Interfaces:**
- DB:
  - `Db::get_workspace_real_property_writes(&self, workspace_id: &str) -> Result<Option<i32>, sqlx::Error>`
  - `Db::set_workspace_real_property_writes(&self, workspace_id: &str, enabled: bool) -> Result<u64, sqlx::Error>`
- API: `GET/PUT /api/v1/drivers/property-writes`，admin-only；`GET` 返回 `{"success":true,"enabled":bool}`，`PUT` body `{"enabled":bool}`。

- [ ] **Step 1: Write the failing test**

Add to `apps/cloud/src/tests/access_declaration_api_test.rs`, mirroring the `/v1/drivers/enforcement` tests:

```rust
#[tokio::test]
async fn real_property_write_switch_round_trips_for_workspace() {
    let ws = unique_workspace("ws-rpw");
    let (app, _pool, _data) = setup_in(&ws).await;
    let admin = create_test_token_with_workspace(ADMIN_USER, "tenant-1", &ws);
    let non_admin = create_test_token_with_workspace(NON_ADMIN_USER, "tenant-1", &ws);

    let response = app
        .clone()
        .oneshot(json_request(
            "PUT",
            "/api/v1/drivers/property-writes",
            &admin,
            Some(json!({"enabled": true})),
        ))
        .await
        .expect("PUT property-writes");
    let (status, body) = response_parts(response).await;
    assert_eq!(status, StatusCode::OK, "set property-writes failed: {body}");
    assert_eq!(body["enabled"], json!(true));

    let response = app
        .clone()
        .oneshot(json_request(
            "GET",
            "/api/v1/drivers/property-writes",
            &admin,
            None,
        ))
        .await
        .expect("GET property-writes");
    let (status, body) = response_parts(response).await;
    assert_eq!(status, StatusCode::OK, "get property-writes failed: {body}");
    assert_eq!(body["enabled"], json!(true));

    let response = app
        .oneshot(json_request(
            "GET",
            "/api/v1/drivers/property-writes",
            &non_admin,
            None,
        ))
        .await
        .expect("non-admin property-writes");
    let (status, _) = response_parts(response).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "non-admin must be rejected");
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p tinyiothub-cloud --lib real_property_write_switch_round_trips_for_workspace`
Expected: FAIL — DB column / route do not exist.

- [ ] **Step 3: Implement the migration, DB methods, and route**

- Migration file content:
```sql
ALTER TABLE workspaces ADD COLUMN real_property_writes INTEGER NOT NULL DEFAULT 0;
```
- In `crates/db/src/workspace.rs`, add getter/setter next to the declaration-enforcement pair, plus `Db` delegates. Setter updates `updated_at` and returns rows affected.
- In `handler.rs`, add the two admin handlers and register them on the driver router under `/property-writes`. Reuse the existing `ensure_admin` and `scoped_workspace` helpers.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cargo test -p tinyiothub-cloud --lib real_property_write_switch_round_trips_for_workspace`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add crates/db/migrations/20261228000001_workspace_real_property_writes.sql \
        crates/db/src/workspace.rs \
        apps/cloud/src/domains/driver/declaration/handler.rs \
        apps/cloud/src/tests/access_declaration_api_test.rs
git commit -m "feat(db): add per-workspace real property write switch"
```

---

### Task 2: 运行时属性读回与等待结果类型化

**Files:**
- Modify: `crates/runtime/src/driver/worker.rs`
- Modify: `crates/runtime/src/data_server.rs`

**Interfaces:**
- `CommandOutcome` 新增 `timed_out: bool`。
- `WorkerCommand::ReadValues { names: Vec<String>, done: oneshot::Sender<Result<Vec<ResultValue>, Error>> }`。
- `WorkerHandle::read_values(&self, names: Vec<String>) -> Result<oneshot::Receiver<Result<Vec<ResultValue>, Error>>, Error>`。
- `DataServer::read_values(&self, thing_id: &str, names: Vec<String>) -> Result<Vec<ResultValue>, Error>`。
- 读回使用 `driver.read_data_once_with(&token)`（走读路径），按 `names` 过滤；取消按读取消上报。

- [ ] **Step 1: Write the failing tests**

In `crates/runtime/src/driver/worker.rs` tests:

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_values_returns_the_requested_fields() {
    let mut h = make(DriverMode::Poll);
    let reply = h.handle.read_values(vec!["temp".to_string()]).expect("enqueue");
    h.release.send(()).expect("release read");
    let values = reply.await.expect("reply").expect("read values");
    assert_eq!(values.len(), 1);
    assert_eq!(values[0].name, "temp");
    assert_eq!(values[0].value.as_deref(), Some("42"));
    h.handle.stop();
    wait_finished(&h.handle).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn execute_timeout_reports_timed_out_wait_outcome() {
    let mut h = make(DriverMode::Poll);
    h.log.execute_timeout.store(true, Ordering::SeqCst);
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    h.handle
        .submit_execute_with_lease_and_done(cmd(0), None, Some(done_tx))
        .expect("queue has room");
    let outcome = done_rx.await.expect("outcome");
    assert!(!outcome.success);
    assert!(outcome.timed_out);
    assert_eq!(outcome.error.as_deref(), Some("timeout"));
    h.handle.stop();
    wait_finished(&h.handle).await;
}
```

In `crates/runtime/src/data_server.rs` tests:

```rust
#[tokio::test]
async fn read_values_without_worker_is_an_error() {
    let server = DataServer::new(
        Arc::new(VecCache::new(vec![worker_thing("no-driver")])),
        Arc::new(EventBus::new()),
    );
    let error = server
        .read_values("no-driver", vec!["level".to_string()])
        .await
        .unwrap_err();
    assert!(matches!(error, Error::DriverError(_)), "{error:?}");
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run:
- `cargo test -p runtime --lib driver::worker::tests::read_values_returns_the_requested_fields`
- `cargo test -p runtime --lib driver::worker::tests::execute_timeout_reports_timed_out_wait_outcome`
- `cargo test -p runtime --lib data_server::tests::read_values_without_worker_is_an_error`

Expected: FAIL to compile — no `read_values`, no `timed_out` field.

- [ ] **Step 3: Implement readback and the typed wait outcome**

- Add `timed_out` to `CommandOutcome`; set it from the existing `execute_and_report` timeout classification and set `false` on the queued-stop/cancel constructors.
- Add `ReadValues` to `WorkerCommand`; in the worker loop handle it in the execute-priority arm:
  - create a cancel token with `cancel.begin(None)`;
  - call `driver.read_data_once_with(&token)`;
  - on cancellation report/return `Err(Error::Cancelled)`;
  - filter returned values to requested names and send through `done`.
- Add `WorkerHandle::read_values` using the bounded execute queue (same `busy` behavior as `submit_execute`).
- Add `DataServer::read_values`; no worker returns `Error::DriverError("no driver worker ...")`; worker stop returns `"worker stopped"`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p runtime --lib` and the three targeted tests in Step 2.
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add crates/runtime/src/driver/worker.rs crates/runtime/src/data_server.rs
git commit -m "feat(runtime): add on-demand property readback"
```

---

### Task 3: 共享属性写服务

**Files:**
- Create: `apps/cloud/src/domains/thing/property_write.rs`
- Modify: `apps/cloud/src/domains/thing/mod.rs` (export the module)

**Interfaces:**

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PropertyWriteOutcome {
    Completed { readback: BTreeMap<String, String> },
    Unknown { reason: String },
    Refused { reason: String },
    Failed { reason: String },
}

#[async_trait]
pub trait PropertyWriteBackend: Send + Sync {
    fn has_worker(&self, thing_id: &str) -> bool;
    async fn execute_and_wait(&self, cmd: ThingCommand) -> Result<CommandOutcome, Error>;
    async fn read_back(&self, thing_id: &str, names: &[String]) -> Result<Vec<ResultValue>, Error>;
}

pub struct DataServerBackend(pub Arc<DataServer>);

pub struct PropertyWriteContext<'a> {
    pub workspace_id: &'a str,
    pub holder: &'a str,
    pub backend: Option<&'a dyn PropertyWriteBackend>,
    pub arbitration: Option<&'a Arc<ArbitrationRegistry>>,
    pub resources: Option<&'a Arc<dyn ResourceResolver>>,
    pub acquire_lease: bool,
}

pub async fn write_properties(
    db: &Db,
    thing_id: &str,
    properties: &BTreeMap<String, Value>,
    ctx: &PropertyWriteContext<'_>,
) -> PropertyWriteOutcome
```

- `write_properties` checks the workspace flag, loads the thing + property rows + `device_declarations`, and returns `Refused` on missing/read-only/derived/unknown-declaration. It checks arbitration and stop, requires a backend worker, acquires the claim (unless `acquire_lease` is false), executes each planned Set command in order, then reads back all requested names.
- Unknown conditions: timeout/cancel, `execute_and_wait` error, readback error/timeout, readback missing a requested property.
- `Failed`: a command returns `success=false`.
- Readback timeout: 5 seconds.
- No synthetic `PropertyChange`; readback is returned to the caller.

- [ ] **Step 1: Write the failing tests**

Add tests to the new module:
```rust
#[test]
fn plan_requires_one_set_tool_per_property() { /* zero and duplicate target_field both Err */ }

#[test]
fn plan_coerces_scalar_to_declared_type() {
    // level is integer; input "42" -> parameters {"level":42}
    // input "not-an-int" -> Err
}

#[tokio::test]
async fn execute_planned_unknowns_when_readback_is_missing() { /* fake backend has no "level" */ }

#[tokio::test]
async fn execute_planned_unknowns_when_command_times_out() { /* FakeBackend outcome.timed_out = true */ }
```

`FakeBackend` implements `PropertyWriteBackend` with a `Mutex<Vec<ThingCommand>>`, a fixed `CommandOutcome`, and a fixed readback vector. The planner tests use a `DeviceDeclaration` built from:

```rust
serde_json::from_value(json!({
    "manifestVersion": "1.0",
    "driver": "demo",
    "driverVersion": "1.0.0",
    "stateFields": [{"name": "level", "type": "integer"}],
    "tools": [{
        "name": "set_level", "kind": "set", "targetField": "level",
        "parameters": {
            "type": "object",
            "properties": {"level": {"type": "integer"}},
            "required": ["level"]
        }
    }]
}))
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p tinyiothub-cloud --lib domains::thing::property_write`
Expected: FAIL — module/types do not exist.

- [ ] **Step 3: Implement the shared service**

- Add pure planner `plan_writes(declaration, properties) -> Result<Vec<PlannedWrite>, String>`:
  - find all Set tools with matching `target_field`;
  - require exactly one;
  - find state field and require writable;
  - coerce scalar to `field.data_type` (`integer`, `number`, `boolean`, `string`);
  - validate with `tinyiothub_core::driver::schema::validate_params`;
  - build `ThingCommand { name: tool.name, parameters: Some(json!({field: coerced}).to_string()), ... }`.
- Add `execute_planned`:
  - execute commands through the backend; map errors/timeouts/cancels to `Unknown`;
  - any `success=false` -> `Failed`;
  - after all commands, `tokio::time::timeout(5s, backend.read_back(thing_id, names))`;
  - missing property/value -> `Unknown`; otherwise `Completed`.
- Add the DB/flag/stop/lease glue and `DataServerBackend` implementation.
- Use existing `resource_specs` helper for `ResourceClaim` → `ResourceSpec`.
- Record: no new Job/Effect is created here.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib domains::thing::property_write`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/thing/property_write.rs apps/cloud/src/domains/thing/mod.rs
git commit -m "feat(cloud): add shared real property write service"
```

---

### Task 4: 接入 `set_device`

**Files:**
- Modify: `apps/cloud/src/domains/agent/tool/thing/device.rs`
- Modify: `apps/cloud/src/domains/agent/tool/thing/mod.rs`
- Modify: `apps/cloud/src/domains/agent/tool/thing/device.rs` tests
- Modify: `apps/cloud/src/domains/agent/session/factory.rs` (only if the `ThingToolContext` wiring requires it)

**Interfaces:**
- `SetDeviceTool` 新增 `property_writes: Option<Arc<dyn PropertyWriteBackend>>`。
- 真实路径 `SetDeviceTool::execute` 在 thing/type 检查后分支：flag 开则调用 `write_properties`，flag 关保持原事件路径。
- 成功结果加入 `readback`（单属性）与 `readbacks`（所有属性）；`before` 为 `null`，`after` 是设备读回值；同时保留 `thing` 与 `execution.success=true` 供现有工具视图使用。
- Unknown/Refused/Failed 返回 `tool_err`，错误文案必须带“结果未知/被拒绝/失败”。

- [ ] **Step 1: Write the failing tests**

In `device.rs` tests, add a fake backend and:
```rust
#[tokio::test]
async fn set_device_real_write_executes_set_tool_and_reports_readback() { /* ... */ }

#[tokio::test]
async fn set_device_real_write_returns_unknown_when_readback_is_missing() { /* ... */ }
```

The first test must seed a device/property/declaration using the existing `pool_with_device` and `resource_access` helpers, set `real_property_writes = 1`, inject a `FakeBackend` that returns `level=10`, and assert:
- fake backend received one `ThingCommand` named `set_level`;
- its parameters parse to `{"level":10}`;
- tool result success and `readback.after == "10"`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p tinyiothub-cloud --lib set_device_real_write`
Expected: FAIL to compile — `property_writes` field missing / no real path.

- [ ] **Step 3: Implement the branch and result mapping**

- Add `property_writes` to `SetDeviceTool` and the factory in `thing/mod.rs`:
```rust
property_writes: runtime
    .data_server
    .clone()
    .map(|ds| Arc::new(crate::domains::thing::property_write::DataServerBackend(ds))
        as Arc<dyn crate::domains::thing::property_write::PropertyWriteBackend>),
```
- After the existing thing / `thing_type` checks, read `Db::get_workspace_real_property_writes(&self.workspace_id)` and branch:
  - on: call `write_properties` with `acquire_lease: true`;
  - off: run the existing stop/lease/event code unchanged.
- Build tool result:
  - `Completed`: `thing` + `execution(success=true)` + `readback`/`readbacks`;
  - `Unknown`: `tool_err("属性写入结果未知: ...")`;
  - `Refused`/`Failed`: corresponding non-success errors.
- Do not publish a synthetic `PropertyChange` in the real branch.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib set_device` and `cargo test -p tinyiothub-cloud --lib set_device_real_write`.
Expected: PASS；flag-off 既有测试保持通过。

- [ ] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/tool/thing/device.rs \
        apps/cloud/src/domains/agent/tool/thing/mod.rs \
        apps/cloud/src/domains/agent/session/factory.rs
git commit -m "feat(cloud): make set_device execute declared Set tools behind flag"
```

---

### Task 5: 接入 MCP 与 admin

**Files:**
- Modify: `apps/cloud/src/domains/mcp/mod.rs`
- Modify: `apps/cloud/src/domains/mcp/tools/thing.rs`
- Modify: `apps/cloud/src/domains/admin/mod.rs`
- Modify: `apps/cloud/src/domains/admin/thing/properties.rs`
- Modify: `apps/cloud/src/state.rs`

**Interfaces:**
- `McpState` / `AdminState` 新增：
  - `property_writes: Option<Arc<dyn PropertyWriteBackend>>`
  - `arbitration: Option<Arc<ArbitrationRegistry>>`
  - `resources: Option<Arc<dyn ResourceResolver>>`
- `FromRef<AppState>` 为两个 state 填充这些字段：backend 由 `state.data_server` 包成 `DataServerBackend`；arbitration / resources 来自 `state.arbitration` / `state.access`。
- `update_device_property_value` 保存旧事件实现；flag 开时改用 `write_properties` 并把 `Completed` 映射为 `Ok(())`、其他 result 映射为 `Error::DriverError` / `Error::ValidationError`。
- 真实路径不发布合成 PropertyChange。

- [ ] **Step 1: Write the failing tests**

Add a test in `apps/cloud/src/domains/mcp/mod.rs` and `apps/cloud/src/domains/admin/mod.rs` (or their test modules) that:
- seeds a workspace with device/property/declaration, sets `real_property_writes = 1`;
- injects a fake `PropertyWriteBackend` that returns `Completed`;
- calls `update_device_property_value`;
- asserts the fake received the Set command and the old event path did not run.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p tinyiothub-cloud --lib mcp::` and `cargo test -p tinyiothub-cloud --lib admin::` (target the new test names).
Expected: FAIL — fields/branch missing.

- [ ] **Step 3: Implement the state fields, FromRef wiring, and branch**

- Add the three fields to both state structs and update every struct literal in tests to `property_writes: None`, `arbitration: None`, `resources: None` except the new tests.
- In `state.rs`, extend both `FromRef<AppState>` implementations.
- Branch in `update_device_property_value` after the existing property lookup (so read-only/derived checks still run) and before event construction.
- Build the properties map with the **property name** (`property.name`) and `Value::String(value)`.
- Map outcomes:
  - `Completed` -> `Ok(())`
  - `Refused` / `Unknown` / `Failed` -> `Err` with a message containing the outcome word.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib mcp::` and `cargo test -p tinyiothub-cloud --lib admin::`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/mcp/mod.rs apps/cloud/src/domains/mcp/tools/thing.rs \
        apps/cloud/src/domains/admin/mod.rs apps/cloud/src/domains/admin/thing/properties.rs \
        apps/cloud/src/state.rs
git commit -m "feat(cloud): route MCP and admin property writes through real dispatch"
```

---

### Task 6: 接入 composite

**Files:**
- Modify: `apps/cloud/src/domains/agent/tool/composite.rs`
- Modify: `apps/cloud/src/domains/agent/tool/thing/mod.rs`

**Interfaces:**
- `CompositeExecutor` 新增 `property_writes: Option<Arc<dyn PropertyWriteBackend>>`。
- `write_properties` 在 flag 开时调用 `write_properties` 共享服务，`acquire_lease: false`（composite 已持有 run-wide 租约）；flag 关时保留旧事件路径。
- 成功结果保留 `updated` 并附加 `readback`/`readbacks`；未知/拒绝/失败返回对应 `Err`。

- [ ] **Step 1: Write the failing test**

Add to the composite tests a case with `real_property_writes = 1`, a fake backend, and one `Set` step:
- assert the fake received the Set command;
- assert the step output contains the readback;
- assert the run-wide claim was not re-acquired (no self-busy).

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p tinyiothub-cloud --lib composite::tests` (target the new test name).
Expected: FAIL — field/branch missing.

- [ ] **Step 3: Implement the branch**

- Add the backend field and populate it in the composition site in `thing/mod.rs`.
- Update all `CompositeExecutor` test constructors with the new field.
- In `write_properties`, check the workspace flag before the old event branch:
  - on: call the shared service with `acquire_lease: false`;
  - off: unchanged event publishing.
- Map `Completed` to `{"updated": [...], "readback": ...}` (or `readbacks` for multiple); map `Unknown`/`Refused`/`Failed` to `Err` with clear text.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib composite::tests`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/tool/composite.rs apps/cloud/src/domains/agent/tool/thing/mod.rs
git commit -m "feat(cloud): execute composite property writes through real dispatch"
```

---

## Final verification

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo test -p runtime --lib`
- [ ] `cargo test -p tinyiothub-cloud --lib real_property_write_switch_round_trips_for_workspace`（以及各入口新增测试）
- [ ] `cargo clippy -p runtime --all-targets -- -D warnings`
- [ ] `cargo check --workspace`
- [ ] 已知 `cargo test --workspace` 的预存 spatial snapshot 失败仍按既有约定处理。

## Execution handoff

本计划完成后，四个属性写入口都应在 workspace 开关打开时使用真实 Set 工具与设备读回；开关关闭时保持旧事件路径。
