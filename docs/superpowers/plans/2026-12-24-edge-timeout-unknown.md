# Edge 超时落 unknown（P2a）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 打开 `TINYIOTHUB_TIMEOUT_UNKNOWN=1` 时，驱动命令回调超时与 Job 等待截止超时落 `DeviceJobState::Interrupted`，经现有 Effect 映射成为 `unknown` / `cancelled_unknown` 并生成对账 Decision；默认关闭时完全保持今天的 `failed`。

**Architecture:** 给 `JobService` 加默认关闭的 `timeout_is_unknown` 开关；worker 用类型化的 `Error::Timeout` 标记 `timed_out`；`JobResultSink` 增加超时专用入口，DataServer 按标记路由，云端 sink 调用 `EffectDispatch::settle_job_by_id`。不新增 `DeviceJobState` 变体、不改 DB 结构；复用设计已注明的 `Interrupted → Unknown` 映射。

**Tech Stack:** Rust 2024、Tokio、现有 runtime / cloud 测试。

**Spec:** `docs/superpowers/specs/2026-12-19-edge-device-access-host-design.md`（§6.6-3、§12-3）

## Program map

P2 拆成两个计划；本文件是 P2a：

- **P2a（本文件）**：超时落 unknown。
- **P2b（下一份）**：真实属性写入（`set_device` / MCP / admin / composite，按 workspace 开关，来自设备的读回）。P2b 依赖 P2a 的 timeout-vs-unknown 语义。

P1 已交付于 PR #109。P2b 的范围更大，单独成计划以免一个 PR 同时改 Job/Effect 与四个写入口。

## Global Constraints

- 不新增 `DeviceJobState` 变体，不改 core Stable 枚举；用现有 `Interrupted` 承载，Effect 既有映射负责 `unknown`。
- 开关默认关闭，关闭时必须完全保持现状：超时仍为 `Failed`，Effect 仍为 `failed`。
- 开关名：`TINYIOTHUB_TIMEOUT_UNKNOWN`，`1` / `true` / `TRUE` 为开；云端组合根设置到 `JobService`，默认 false。
- 不改 Effect 状态机、恢复矩阵或 Decision 形状；只让超时 Job 走已有的 `Interrupted → Unknown` 路径。
- 无 DB 迁移、无新依赖、无 `crates/db` 之外 SQL。
- 类型化判定来自 `Error::Timeout`，不得用错误字符串判断超时。
- 仅覆盖有 Job / Effect 的路径；只走 `execute_command_with_lease_and_wait`、没有 Job 的 tool 路径没有可对账的 Effect，保持今天的 tool-error 语义。
- 每个任务单提交；运行对应测试与 `cargo fmt --all -- --check`。

## Review Focus

- 开关关闭：驱动回调超时与 Job 截止超时仍落 `Failed`，Effect 仍落 `failed`，不生成对账 Decision。
- 开关打开：驱动回调超时 → Job `Interrupted` → Effect `unknown`，恰好一个 reconciliation Decision，Run 暂停，不重放。
- 开关打开：Job 等待截止超时 → Job `Interrupted`，结果仍是 `{"error":"timeout"}`。
- 取消与超时不可混：取消仍落 `Cancelled` / `CancelledUnknown`；超时不得被当成取消。
- 超时判定只来自 `Error::Timeout`，不匹配错误字符串。
- 只在云端组合根打开开关；默认不打开。

---

### Task 1: JobService 的 Job 截止超时开关

**Files:**
- Modify: `crates/runtime/src/job/service.rs`

**Interfaces:**
- Produces: `JobService::set_timeout_is_unknown(&self, enabled: bool)`。
- `Inner` 新增 `timeout_is_unknown: AtomicBool`，初始为 false。

- [x] **Step 1: Write the failing test**

Add to the `tests` module of `crates/runtime/src/job/service.rs`:

```rust
    #[tokio::test]
    async fn deadline_timeout_maps_to_interrupted_when_unknown_flag_enabled() {
        let fixture = JobFixture::with_timeout(30).await;
        fixture.service.set_timeout_is_unknown(true);
        let job = fixture
            .accepted_job("job_timeout_unknown", "task_timeout_unknown")
            .await;
        let JobWait::Final(final_job) = fixture.service.wait(&job.id, Duration::from_secs(1)).await else {
            panic!("deadline must produce a final result");
        };
        assert_eq!(final_job.state, DeviceJobState::Interrupted);
        assert_eq!(final_job.result_json, Some(json!({"error":"timeout"})));
    }
```

- [x] **Step 2: Run the test to verify it fails**

Run: `cargo test -p runtime --lib job::service::tests::deadline_timeout_maps_to_interrupted_when_unknown_flag_enabled`
Expected: FAIL to compile — `set_timeout_is_unknown` does not exist.

- [x] **Step 3: Implement the flag and the wait-deadline choice**

In `crates/runtime/src/job/service.rs`:

- Add `use std::sync::atomic::{AtomicBool, Ordering};`.
- Add `timeout_is_unknown: AtomicBool` to `Inner`; initialize `AtomicBool::new(false)` in `JobService::new`.
- Add:
```rust
    pub fn set_timeout_is_unknown(&self, enabled: bool) {
        self.inner.timeout_is_unknown.store(enabled, Ordering::Release);
    }
```
- In the wait-deadline branch that currently calls `finish_known(&job, JobFinal::Failed("timeout".into()))`, choose:
```rust
let timeout_final = if self.inner.timeout_is_unknown.load(Ordering::Acquire) {
    JobFinal::Interrupted("timeout".into())
} else {
    JobFinal::Failed("timeout".into())
};
```
and pass `timeout_final` to `finish_known`. Keep the worker cancel and the rest of the branch unchanged.

- [x] **Step 4: Run the tests to verify they pass**

Run: `cargo test -p runtime --lib job::service::tests`
Expected: PASS；既有的 `deadline_covers_queue_time_and_finishes_failed_timeout` 仍通过（默认关闭）。

- [x] **Step 5: Commit**

```bash
git add crates/runtime/src/job/service.rs
git commit -m "feat(runtime): add opt-in timeout-unknown policy for job deadlines"
```

---

### Task 2: 类型化超时从 worker 传到 JobService

**Files:**
- Modify: `crates/runtime/src/driver/worker.rs`
- Modify: `crates/runtime/src/job/worker_adapter.rs`
- Modify: `crates/runtime/src/job/service.rs`
- Modify: `crates/runtime/src/data_server.rs`

**Interfaces:**
- `WorkerResult::Command` 新增 `timed_out: bool`。
- `JobResultSink` 新增带默认实现的方法：
  ```rust
  async fn command_timed_out(&self, driver_call_id: &str, error: Option<&str>)
  ```
  默认委托给 `command_finished(driver_call_id, false, error)`。
- `JobService` 新增 `pub async fn command_timed_out(&self, driver_call_id: &str, error: Option<&str>)`。
- `DataServer::consume_worker_result`：`timed_out == true` 调 `command_timed_out`，否则调 `command_finished`。

- [x] **Step 1: Write the failing tests**

1. In `crates/runtime/src/driver/worker.rs` tests, add `CommandExecution` to the driver import, add `execute_timeout: AtomicBool` to `FakeLog`, and implement on `FakeDriver`:

```rust
        fn execute_command_with_result(
            &mut self,
            cmd: &ThingCommand,
            cancel: &CancelToken,
        ) -> Result<CommandExecution, Error> {
            if self.log.execute_timeout.load(Ordering::SeqCst) {
                return Err(Error::Timeout);
            }
            self.execute_command(cmd, cancel).map(|success| CommandExecution {
                success,
                cancelled: false,
                error: None,
                result: None,
            })
        }
```

Add the test:

```rust
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn execute_timeout_reports_timed_out_command() {
        let mut h = make(DriverMode::Poll);
        h.log.execute_timeout.store(true, Ordering::SeqCst);
        h.handle.submit_execute(cmd(0)).expect("queue has room");
        match h.result_rx.recv().await.expect("command result") {
            WorkerResult::Command {
                success,
                timed_out,
                error,
                ..
            } => {
                assert!(!success);
                assert!(timed_out);
                assert_eq!(error.as_deref(), Some("timeout"));
            }
            other => panic!("expected Command, got {other:?}"),
        }
        h.handle.stop();
        wait_finished(&h.handle).await;
    }
```

2. In `crates/runtime/src/job/service.rs` tests, add:

```rust
    #[tokio::test]
    async fn command_timeout_uses_flag_to_choose_interrupted_or_failed() {
        for (enabled, expected) in [
            (false, DeviceJobState::Failed),
            (true, DeviceJobState::Interrupted),
        ] {
            let fixture = JobFixture::new().await;
            fixture.service.set_timeout_is_unknown(enabled);
            let job = fixture
                .accepted_job("job_cmd_timeout", "task_cmd_timeout")
                .await;
            fixture
                .service
                .command_timed_out(&job.id, Some("timeout"))
                .await;
            assert_eq!(fixture.job(&job.id).await.state, expected, "flag={enabled}");
        }
    }
```

3. In `crates/runtime/src/data_server.rs` tests, add a recording sink and:

```rust
    #[derive(Default)]
    struct RecordingCommandSink {
        finished: std::sync::Mutex<Vec<String>>,
        timed_out: std::sync::Mutex<Vec<String>>,
    }

    #[async_trait::async_trait]
    impl crate::job::worker_adapter::JobResultSink for RecordingCommandSink {
        async fn command_finished(&self, driver_call_id: &str, _success: bool, _error: Option<&str>) {
            self.finished
                .lock()
                .expect("finished lock")
                .push(driver_call_id.to_string());
        }

        async fn command_cancelled(&self, _job_id: &str, _within_grace: bool) {}

        async fn command_timed_out(&self, driver_call_id: &str, _error: Option<&str>) {
            self.timed_out
                .lock()
                .expect("timed_out lock")
                .push(driver_call_id.to_string());
        }
    }

    #[tokio::test]
    async fn timed_out_command_uses_timed_out_sink() {
        let sink = Arc::new(RecordingCommandSink::default());
        let cache: Arc<dyn ThingCacheSource> =
            Arc::new(VecCache::new(vec![worker_thing("dev-1")]));
        let event_bus = Arc::new(EventBus::new());
        let cancellation = CancellationRecorder::default();

        DataServer::consume_worker_result(
            WorkerResult::Command {
                thing_id: "dev-1".into(),
                cmd: ping_cmd("cmd-1", "dev-1"),
                success: false,
                elapsed_ms: 1,
                error: Some("timeout".into()),
                timed_out: true,
            },
            &cache,
            event_bus,
            &cancellation,
            Some(sink.clone()),
        )
        .await;

        assert_eq!(*sink.timed_out.lock().expect("timed_out lock"), vec!["cmd-1"]);
        assert!(sink.finished.lock().expect("finished lock").is_empty());
    }
```

- [x] **Step 2: Run the tests to verify they fail**

Run:
- `cargo test -p runtime --lib driver::worker::tests::execute_timeout_reports_timed_out_command`
- `cargo test -p runtime --lib job::service::tests::command_timeout_uses_flag_to_choose_interrupted_or_failed`
- `cargo test -p runtime --lib data_server::tests::timed_out_command_uses_timed_out_sink`

Expected: FAIL to compile — no `timed_out` field, no `JobService::command_timed_out`, and the DataServer test cannot construct the new `WorkerResult::Command` field.

- [x] **Step 3: Propagate the typed timeout**

- In `crates/runtime/src/driver/worker.rs`:
  - Add `timed_out: bool` to `WorkerResult::Command`.
  - In `execute_and_report`, compute `let timed_out = matches!(&outcome.result, Err(Error::Timeout));` and include it in the `WorkerResult::Command` send.
- In `crates/runtime/src/job/worker_adapter.rs`, add the `command_timed_out` default method to `JobResultSink`.
- In `crates/runtime/src/data_server.rs`, destructure `timed_out` and call:
  ```rust
  if timed_out {
      sink.command_timed_out(&cmd.id, error.as_deref()).await;
  } else {
      sink.command_finished(&cmd.id, success, error.as_deref()).await;
  }
  ```
- In `crates/runtime/src/job/service.rs`:
  - Add `pub async fn command_timed_out(&self, driver_call_id: &str, error: Option<&str>)`. It must do the same `mark_running(driver_call_id, driver_call_id)` handoff as `command_finished`, then choose:
    ```rust
    let final_result = if self.inner.timeout_is_unknown.load(Ordering::Acquire) {
        JobFinal::Interrupted(error.unwrap_or("timeout").to_string())
    } else {
        JobFinal::Failed(error.unwrap_or("timeout").to_string())
    };
    ```
    and call `finish`.
  - Add the `JobResultSink` impl override forwarding to that method.

- [x] **Step 4: Run the tests to verify they pass**

Run:
- `cargo test -p runtime --lib driver::worker::tests::execute_timeout_reports_timed_out_command`
- `cargo test -p runtime --lib job::service::tests::command_timeout_uses_flag_to_choose_interrupted_or_failed`
- `cargo test -p runtime --lib data_server::tests::timed_out_command_uses_timed_out_sink`
- `cargo test -p runtime --lib`

Expected: PASS。

- [x] **Step 5: Commit**

```bash
git add crates/runtime/src/driver/worker.rs crates/runtime/src/job/worker_adapter.rs \
        crates/runtime/src/job/service.rs crates/runtime/src/data_server.rs
git commit -m "feat(runtime): carry typed command timeouts into job outcomes"
```

---

### Task 3: 云端组合根开关与 Effect 对账测试

**Files:**
- Modify: `apps/cloud/src/shared/service_manager.rs`
- Modify: `apps/cloud/src/domains/agent/runtime/dispatch.rs`

**Interfaces:**
- Consumes: `JobService::set_timeout_is_unknown`（Task 1）、`JobResultSink::command_timed_out`（Task 2）。
- Produces: `HarnessJobResultSink::command_timed_out`；云端 `TINYIOTHUB_TIMEOUT_UNKNOWN` 开关接线。

- [x] **Step 1: Write the failing test**

Add to the `tests` module of `apps/cloud/src/domains/agent/runtime/dispatch.rs`:

```rust
    #[tokio::test]
    async fn timed_out_command_honors_unknown_flag() {
        for (enabled, expected_effect, expected_decisions) in [
            (false, "failed", 0i64),
            (true, "unknown", 1i64),
        ] {
            let fixture = Fixture::new().await;
            fixture.jobs.set_timeout_is_unknown(enabled);
            fixture
                .seed(
                    "effect-timeout",
                    "running",
                    json!({"deviceId":"device-1","argsJson":{"level":7}}),
                )
                .await;
            fixture.dispatch.dispatch_workspace(WS).await.expect("dispatch");
            let job_id = job_id_for("effect-timeout");
            let sink = fixture.sink();
            JobResultSink::command_timed_out(&sink, &job_id, Some("timeout")).await;

            let (state, _, _, _) = fixture.effect("effect-timeout").await;
            assert_eq!(state, expected_effect, "flag={enabled}");
            let (decisions,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM decisions
                 WHERE effect_id = 'effect-timeout' AND kind = 'effect_reconciliation'",
            )
            .fetch_one(&fixture.workspace.workspace_pool().await)
            .await
            .expect("decision count");
            assert_eq!(decisions, expected_decisions, "flag={enabled}");
            assert_eq!(fixture.worker.submitted.lock().expect("submissions").len(), 1);
            fixture.workspace.close().await;
        }
    }
```

- [x] **Step 2: Run the test to verify it fails**

Run: `cargo test -p tinyiothub-cloud --lib timed_out_command_honors_unknown_flag`
Expected: FAIL — `HarnessJobResultSink` has no timeout override yet, so `command_timed_out` falls back to `command_finished` and the flag-on case settles `failed` instead of `unknown`.

- [x] **Step 3: Wire the cloud sink and composition switch**

- In `apps/cloud/src/domains/agent/runtime/dispatch.rs`, override `JobResultSink::command_timed_out` on `HarnessJobResultSink` the same way as `command_finished`: forward to the JobService trait method, then call `self.dispatch.settle_job_by_id(driver_call_id)` on error with a warning.
- In `apps/cloud/src/shared/service_manager.rs`, immediately after `task_jobs` is created and before it is cloned into the sink/dispatch:

```rust
task_jobs.set_timeout_is_unknown(matches!(
    std::env::var("TINYIOTHUB_TIMEOUT_UNKNOWN").as_deref(),
    Ok("1") | Ok("true") | Ok("TRUE")
));
```

- [x] **Step 4: Run the tests to verify they pass**

Run:
- `cargo test -p tinyiothub-cloud --lib timed_out_command_honors_unknown_flag`
- `cargo test -p runtime --lib`

Expected: PASS（开关关闭仍为 failed；打开为 unknown 且恰好一个 reconciliation Decision）。

- [x] **Step 5: Commit**

```bash
git add apps/cloud/src/shared/service_manager.rs apps/cloud/src/domains/agent/runtime/dispatch.rs
git commit -m "feat(cloud): enable timeout-unknown behind env switch"
```

---

## Final verification

- [x] `cargo fmt --all -- --check`
- [x] `cargo test -p runtime --lib`
- [x] `cargo test -p tinyiothub-cloud --lib timed_out_command_honors_unknown_flag`
- [x] `cargo clippy -p runtime --all-targets -- -D warnings`
- [x] `cargo check --workspace`
- [x] Known pre-existing `cargo test --workspace` failure on the spatial snapshot test is unchanged and out of scope.

## Execution handoff

P2b（真实属性写入）仍待单独成计划；本计划完成后再开始。
