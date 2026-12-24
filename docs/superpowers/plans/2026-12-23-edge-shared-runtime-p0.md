# Edge 共享运行时前置修复（P0）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 修正共享运行时命令路径的三个前置缺陷：命令不再被读重试退避阻断、命令结果不再污染读健康、驱动回调超时成为可区分的类型错误；并让无 worker 的命令可以通过开关失败关闭。

**Architecture:** 三个小改动落在 `crates/runtime` 的驱动包装层与 `DataServer`，外加 `crates/core` 的错误类型和云端组合根的一行开关。不触碰模型可见工具名、审批与 Effect 语义；所有行为变更默认保持现状。

**Tech Stack:** Rust 2024、Tokio、现有 runtime 单元测试。

**Spec:** `docs/superpowers/specs/2026-12-19-edge-device-access-host-design.md`（§6.6-2、§6.6-3、§6.6-4、§12-2 至 §12-4）

## Program map

设计覆盖多个独立子系统，按 writing-plans 的 scope check 拆分；本文件只是第一份，前一份完成后进入下一份。

| 计划 | 范围 | 进入门槛 |
|---|---|---|
| **本文件（P1）** | 共享运行时命令路径 P0：读退避解耦、类型化超时、无 worker 失败关闭开关 | 设计已批准 |
| P2 | 超时落 unknown（含 `DeviceJobState::Unknown` 与调度映射）、真实属性写入（`set_device` 等，按 workspace 开关） | P1 |
| P3 | edge 运行时骨架：共享 access 运行时进 edge、签名包加载、有界阻塞池、本地持久化、本地鉴权、控制语义、本地 Web 入口 | 设计 §14 的 V2、V5 |
| P4 | 真实 Modbus TCP/RTU、MQTT 南向订阅、点表导入与设备档案、接入向导、上线前验证 | V1（已完成）、V2 |
| P5 | 云端：edge node、宿主分配与退役、远端接入宿主 seam、镜像 / 意图 / 冲突 / 拒绝映射、新鲜度与状态水位、旧 gateway 退役 | V3 |
| P6 | 状态上云 / 离线 / 重启 / 退役 / 命令对账 | P3–P5 |
| P7 | discovery ABI 可选入口、分级认领、宿主冲突收敛 | V4 |
| P8 | 云端 latched stop 可选与 kill switch | P5 |

## Global Constraints

- 不改模型可见工具名、`viewKey`、审批 / Effect / Decision 的既有语义。
- 不引入新依赖；`runtime` 不得依赖 `db`、`sqlx` 或 `apps/*`；SQL 只允许在 `crates/db`。
- 命令每次调用只执行一次，不重试；只有读路径保留 `RetryManager` 的重试与退避。
- 行为变更默认关闭：`strict_no_worker` 仅由 `TINYIOTHUB_STRICT_NO_WORKER=1` 打开，默认仍保持今天的“无 worker 直接接受”。
- 每个任务后运行为其列出的测试；提交前运行 `cargo fmt --all -- --check`。
- 单任务单提交。

## Review Focus

- 读重试处于退避时到达的命令仍必须执行一次。
- 命令失败不得改变设备读健康（不得标离线）。
- 取消仍是 `Cancelled`，不得被归为 `Timeout`；超时与其他驱动错误必须可区分。
- 驱动 execute 返回非布尔 JSON 时不得默认成功。
- 关闭开关时无 worker 命令保持今天的行为；打开开关时同步与等待两条路径都必须返回错误。

---

### Task 1: 命令路径脱离读重试与读健康

**Files:**
- Modify: `crates/runtime/src/driver/wrapper.rs`

**Interfaces:**
- Consumes: `ThingDriver::{execute_command, execute_command_with_result}`、`RetryManager`、`ThingStatusManager`。
- Produces: 三个公开命令方法签名不变；新增私有
  `fn once_result<T>(result: Result<T, Error>, elapsed: Duration) -> DriverExecutionResult<T>`。

- [x] **Step 1: Write the failing tests**

Add to `crates/runtime/src/driver/wrapper.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tinyiothub_core::driver::{CancelToken, CommandExecution, ThingDriver};
    use tinyiothub_core::models::thing::Thing;
    use tinyiothub_core::models::thing_command::ThingCommand;

    struct ProbeDriver {
        thing: Thing,
        reads_fail: bool,
        commands_fail: bool,
        execute_calls: Arc<AtomicUsize>,
    }

    impl ThingDriver for ProbeDriver {
        fn thing(&self) -> &Thing {
            &self.thing
        }

        fn thing_mut(&mut self) -> &mut Thing {
            &mut self.thing
        }

        fn read_data(&mut self, _cancel: &CancelToken) -> Result<Vec<ResultValue>, Error> {
            if self.reads_fail {
                return Err(Error::IOError("read failed".into()));
            }
            Ok(Vec::new())
        }

        fn execute_command(&mut self, _cmd: &ThingCommand, _cancel: &CancelToken) -> Result<bool, Error> {
            if self.commands_fail {
                return Err(Error::IOError("command failed".into()));
            }
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            Ok(true)
        }

        fn execute_command_with_result(
            &mut self,
            _cmd: &ThingCommand,
            _cancel: &CancelToken,
        ) -> Result<CommandExecution, Error> {
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            if self.commands_fail {
                return Err(Error::IOError("command failed".into()));
            }
            Ok(CommandExecution {
                success: true,
                cancelled: false,
                error: None,
                result: None,
            })
        }
    }

    fn probe_thing() -> Thing {
        Thing {
            id: "probe-1".into(),
            name: "probe-1".into(),
            ..Thing::default()
        }
    }

    fn probe_cmd() -> ThingCommand {
        ThingCommand {
            id: "cmd-1".into(),
            thing_id: "probe-1".into(),
            name: "act".into(),
            display_name: None,
            description: None,
            parameters: None,
            created_at: String::new(),
        }
    }

    fn wrapper(reads_fail: bool, commands_fail: bool) -> (DriverWrapper, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let driver = ProbeDriver {
            thing: probe_thing(),
            reads_fail,
            commands_fail,
            execute_calls: calls.clone(),
        };
        (DriverWrapper::new(Box::new(driver)), calls)
    }

    #[test]
    fn command_runs_while_read_retry_is_in_backoff() {
        let (mut wrapper, calls) = wrapper(true, false);
        assert!(wrapper.read_data_once_with(&CancelToken::new()).result.is_err());
        assert!(!wrapper.can_read_now(), "read retry must be in backoff");
        let outcome = wrapper.execute_command_with_result(&probe_cmd(), &CancelToken::new());
        assert!(outcome.result.expect("command should execute").success);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn command_failure_does_not_change_read_health() {
        let (mut wrapper, _) = wrapper(false, true);
        assert!(wrapper.read_data_once_with(&CancelToken::new()).result.is_ok());
        assert!(wrapper.is_online());
        assert!(
            wrapper
                .execute_command_with_result(&probe_cmd(), &CancelToken::new())
                .result
                .is_err()
        );
        assert!(wrapper.is_online(), "command failure must not mark the device offline");
    }
}
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p runtime --lib driver::wrapper::tests`
Expected: both tests FAIL — the command returns the read retry's backoff error without calling the driver, and the failed command marks the device offline.

- [x] **Step 3: Implement the command path**

In `crates/runtime/src/driver/wrapper.rs`:

- Add the private helper:

```rust
fn once_result<T>(result: Result<T, Error>, elapsed: Duration) -> DriverExecutionResult<T> {
    let retry_info = result
        .as_ref()
        .err()
        .map(|_| RetryInfo::new(1, false, None));
    DriverExecutionResult {
        result,
        elapsed,
        retry_info,
    }
}
```

- In `execute_command_with` and `execute_command_with_result`, call the inner driver once directly. Do not use `retry_manager.execute_once` and do not call `update_status`. Use `once_result(result, start_time.elapsed())`.

- Update the doc comments on `DriverWrapper` / the execute methods to say reads retry, commands do not, and command outcomes do not affect read health.

- [x] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p runtime --lib driver::wrapper::tests`
Expected: PASS（2 tests）。

- [x] **Step 5: Commit**

```bash
git add crates/runtime/src/driver/wrapper.rs
git commit -m "fix(runtime): keep command path independent of read retry backoff"
```

---

### Task 2: 类型化驱动超时与非布尔 execute 结果

**Files:**
- Modify: `crates/core/src/error.rs`
- Modify: `crates/runtime/src/driver/dynamic_adapter.rs`

**Interfaces:**
- Consumes: `DriverVTableV2`, `DynamicThingDriver::{call_with_timeout_and_limit, execute_command_with_result}`。
- Produces: `tinyiothub_core::error::Error::Timeout`（unit variant）；超时回调返回 `Error::Timeout`；非布尔 execute 结果返回错误。

- [x] **Step 1: Write the failing tests**

Add to the `tests` module of `crates/runtime/src/driver/dynamic_adapter.rs`:

```rust
    extern "C" fn execute_non_bool(
        _ctx: *mut c_void,
        _config: *const c_char,
        _cmd: *const c_char,
        _cancel: *mut CancelHandle,
        done: DriverDone,
        user_data: *mut c_void,
    ) -> i32 {
        done(user_data, 0, leak_json("1"));
        0
    }

    static NON_BOOL_EXECUTE_VTABLE: DriverVTableV2 = DriverVTableV2 {
        version: 2,
        read_async: read_ok,
        execute_async: execute_non_bool,
        set_demand: stub_set_demand,
        describe: stub_describe,
        free_string: stub_free_string,
    };

    fn test_command() -> ThingCommand {
        ThingCommand {
            id: "cmd-1".into(),
            thing_id: "stub-1".into(),
            name: "act".into(),
            display_name: None,
            description: None,
            parameters: None,
            created_at: String::new(),
        }
    }

    #[test]
    fn callback_timeout_is_a_typed_timeout() {
        let driver = test_driver(&TIMEOUT_VTABLE);
        let token = CancelToken::new();
        let config = CString::new("{}").expect("config");
        let result = driver.call_with_timeout_and_limit(
            |handle, done, user_data| {
                (driver.vtable.execute_async)(
                    driver.ctx,
                    config.as_ptr(),
                    config.as_ptr(),
                    handle,
                    done,
                    user_data,
                )
            },
            &token,
            Duration::from_millis(10),
            None,
        );
        assert!(matches!(result, Err(Error::Timeout)), "{result:?}");
    }

    #[test]
    fn execute_result_must_be_a_json_boolean() {
        let mut driver = test_driver(&NON_BOOL_EXECUTE_VTABLE);
        let error = driver
            .execute_command_with_result(&test_command(), &CancelToken::new())
            .expect_err("non-boolean execute result must not be success");
        assert!(error.to_string().contains("bool"), "{error}");
    }
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p runtime --lib driver::dynamic_adapter`
Expected: FAIL — no `Error::Timeout` variant exists yet, and numeric `1` is currently treated as success.

- [x] **Step 3: Add the typed error and enforce the bool result**

- In `crates/core/src/error.rs`, add:

```rust
    #[error("timeout")]
    Timeout,
```

  Then run `cargo check --workspace` and fix only exhaustive matches the new variant breaks (add wildcard/`Timeout` arms as appropriate).

- In `crates/runtime/src/driver/dynamic_adapter.rs`:

  - In `call_with_timeout_and_limit`, map `mpsc::RecvTimeoutError::Timeout` to `Err(Error::Timeout)` and `Disconnected` to `Err(Error::DriverError("driver callback channel closed".into()))`.
  - In `execute_command_with_result`, replace `let success = value.as_bool().unwrap_or(true);` with:

```rust
let success = value
    .as_bool()
    .ok_or_else(|| Error::DriverError(format!("execute result must be a JSON boolean, got {value}")))?;
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p runtime --lib driver::dynamic_adapter` and `cargo test -p core --lib`
Expected: PASS（新增 2 个测试，原有测试不回归）。

- [x] **Step 5: Commit**

```bash
git add crates/core/src/error.rs crates/runtime/src/driver/dynamic_adapter.rs
git commit -m "fix(runtime): type driver command timeouts and reject non-boolean results"
```

---

### Task 3: 无 worker 命令失败关闭（开关）

**Files:**
- Modify: `crates/runtime/src/data_server.rs`
- Modify: `apps/cloud/src/shared/service_manager.rs`

**Interfaces:**
- Consumes: `DataServer::{execute_command_with_lease, execute_command_with_lease_and_wait}`、`ThingCacheSource`。
- Produces: `DataServer::set_strict_no_worker(&self, enabled: bool)`；字段 `strict_no_worker: Arc<AtomicBool>`（`Clone for DataServer` 共享同一原子）；环境变量 `TINYIOTHUB_STRICT_NO_WORKER`（`1` 或 `true` 时开启）。

- [x] **Step 1: Write the failing test**

Add to the `tests` module of `crates/runtime/src/data_server.rs`:

```rust
    #[tokio::test]
    async fn strict_no_worker_rejects_commands() {
        let server = DataServer::new(
            Arc::new(VecCache::new(vec![worker_thing("no-driver")])),
            Arc::new(crate::event_bus::EventBus::new()),
        );

        // default: existing behavior is preserved
        assert!(server.execute_command(ping_cmd("cmd-1", "no-driver")).is_ok());

        server.set_strict_no_worker(true);

        let error = server
            .execute_command(ping_cmd("cmd-2", "no-driver"))
            .unwrap_err();
        assert!(matches!(error, Error::DriverError(_)), "{error:?}");

        let error = server
            .execute_command_with_lease_and_wait(ping_cmd("cmd-3", "no-driver"), None)
            .await
            .unwrap_err();
        assert!(matches!(error, Error::DriverError(_)), "{error:?}");
    }
```

- [x] **Step 2: Run the test to verify it fails**

Run: `cargo test -p runtime --lib data_server::tests::strict_no_worker_rejects_commands`
Expected: FAIL to compile — `set_strict_no_worker` does not exist.

- [x] **Step 3: Implement the flag and the reject paths**

In `crates/runtime/src/data_server.rs`:

- Add `strict_no_worker: Arc<AtomicBool>` to `DataServer`; initialize it to `Arc::new(AtomicBool::new(false))` in `new`; clone it in `impl Clone for DataServer`.
- Add:

```rust
pub fn set_strict_no_worker(&self, enabled: bool) {
    self.strict_no_worker.store(enabled, Ordering::Release);
}

pub fn strict_no_worker(&self) -> bool {
    self.strict_no_worker.load(Ordering::Acquire)
}
```

- In both no-worker branches (`execute_command_with_lease` and `execute_command_with_lease_and_wait`), when the worker is missing:
  - if `strict_no_worker()` is true: return `Err(Error::DriverError(format!("no driver worker for thing '{}'", cmd.thing_id)))`;
  - otherwise: keep the current debug log + success behavior (the existing tests rely on it).

- In `apps/cloud/src/shared/service_manager.rs`, immediately after creating `data_server`:

```rust
data_server.set_strict_no_worker(matches!(
    std::env::var("TINYIOTHUB_STRICT_NO_WORKER").as_deref(),
    Ok("1") | Ok("true") | Ok("TRUE")
));
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p runtime --lib data_server::tests::strict_no_worker_rejects_commands` and `cargo test -p runtime --lib`
Expected: PASS（新增测试；既有数据服务器测试不回归）。

- [x] **Step 5: Commit**

```bash
git add crates/runtime/src/data_server.rs apps/cloud/src/shared/service_manager.rs
git commit -m "fix(runtime): allow failing closed on commands without a worker"
```

---

## Final verification

- [x] `cargo fmt --all -- --check`
- [x] `cargo test -p runtime --lib`
- [x] `cargo test -p core --lib`
- [x] `cargo clippy -p runtime --all-targets -- -D warnings`
- [x] `cargo build --workspace`（或 `cargo check --workspace`，覆盖刻意匹配新增 `Error::Timeout` 的穷举点）

## Execution handoff

本计划只覆盖共享运行时 P0；P2 之后按 Program map 在设计 §14 的剩余验证完成后开始。
