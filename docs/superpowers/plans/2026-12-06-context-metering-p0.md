# 上下文计量 P0 实施计划（让成本可见）

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 每个 Turn 都能看到真实 billed usage 与信封构成（system / tools / seed），并让上下文窗口可配置——不改任何上下文内容。

**Architecture:** 三处最小改动。① provider 请求开启 `include_usage` 并真实解析 usage；② 新增 `crates/agent/src/context` 纯估算与 `EnvelopeReport`；③ `AgentLoop` 端口加 `envelope_report()`，runner 把它写进既有 `turn/end` 的 `context` 字段。窗口值沿 `[minimax] context_window → MinimaxSettings → StreamingOpenAiPort` 注入。

**Tech Stack:** Rust 2024、serde、rig adapter、SQLite（`session_events` 观测）。

**Spec:** `docs/superpowers/specs/2026-12-06-context-derivation-design.md`

## Global Constraints

- **无隐藏截断（D10）**：P0 不改变任何上下文内容，只读与记录。
- 单循环：不新增执行器；派生/计量不得另起循环。
- 两个账本：只读 `session_events`，绝不写 `hub_ledger`。
- 依赖方向：类型与纯函数在 `crates/agent`，DB 与组合在 `apps/cloud`。
- 不引入新依赖；估算器手写。
- 事件 payload 用 camelCase；Rust 字段用 snake_case。
- 配置字段必须有读取点，否则不合入。
- 高风险区：`crates/agent/**`、`apps/cloud/src/domains/agent/**`；合入前 `just ci`。

## Review Focus

| 可能咬人的输入 | 期望行为 | 覆盖任务 |
|---|---|---|
| provider 在 `choices` 为空的最后一个 chunk 才发 usage | 仍被解析，`turn/end.usage` 非空 | Task 1 |
| 缓存命中放在 `prompt_tokens_details.cached_tokens` | 回退读取，`cachedInputTokens` 正确 | Task 1 |
| 现有 `app_settings.toml` 没有 `context_window` | 启动成功；只有非法值才失败 | Task 5 |
| provider 完全不报 usage（脚本 mock） | `turn/end.usage` 缺失，不写成 0 | Task 4 |
| 首轮无历史（seed 为空） | `context.tokens.messages = 0`，不 panic | Task 4 |

**P0 已知限制（实施时发现）**：`port_response_to_rig` 会把 provider 的 `usage: None` 补成 rig 的零值，因此"provider 完全不报 usage"经过 rig 桥后 `turn/end.usage` 仍是 0 而不是缺失。runner 自身在没有任何 `Usage` 事件时输出 `null`（已有测试覆盖）；要区分"未上报"与"计费为 0"必须让 Option 穿过 rig 桥，列入 P2。

---

### Task 1: 请求 usage 与解析

**Files:**
- Modify: `crates/agent/src/adapters/rig/provider.rs`（body 组装 ~1166；usage 解析 ~1321）
- Test: `crates/agent/src/adapters/rig/tests.rs`

**Interfaces:**
- Produces: `pub(crate) fn build_stream_body(model: &str, messages: Vec<serde_json::Value>, tools: Vec<serde_json::Value>, temperature: Option<f64>, max_tokens: Option<u64>) -> serde_json::Value`
- Produces: `pub(crate) fn parse_usage(u: &serde_json::Value) -> Option<crate::port::provider::TokenUsage>`

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn stream_body_requests_usage_in_the_final_chunk() {
    let body = crate::adapters::rig::provider::build_stream_body(
        "MiniMax-M3.1-Flash",
        vec![],
        vec![],
        None,
        None,
    );
    assert_eq!(body["stream"], true);
    assert_eq!(body["stream_options"]["include_usage"], true);
}

#[test]
fn usage_parses_nested_cached_tokens() {
    let usage = crate::adapters::rig::provider::parse_usage(&serde_json::json!({
        "prompt_tokens": 100,
        "completion_tokens": 10,
        "prompt_tokens_details": { "cached_tokens": 60 }
    }))
    .expect("usage");
    assert_eq!(usage.input_tokens, Some(100));
    assert_eq!(usage.output_tokens, Some(10));
    assert_eq!(usage.cached_input_tokens, Some(60));
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p agent --lib stream_body_requests_usage_in_the_final_chunk`
Expected: FAIL — `build_stream_body` 不存在。

- [ ] **Step 3: 实现**

把 body 组装抽成 `build_stream_body`，固定加 `"stream_options": { "include_usage": true }`；把 usage 解析抽成 `parse_usage`，`cached_tokens` 先取顶层，再回退 `prompt_tokens_details.cached_tokens`。`stream()` 与 `complete()` 两处都改调这两个函数。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p agent --lib adapters::rig`
Expected: PASS（含既有 SSE 测试）。

- [ ] **Step 5: 提交**

```bash
git add crates/agent/src/adapters/rig/provider.rs crates/agent/src/adapters/rig/tests.rs
git commit -m "feat(agent): request and parse provider usage on streamed calls"
```

---

### Task 2: 估算器与信封报告类型

**Files:**
- Create: `crates/agent/src/context/mod.rs`, `crates/agent/src/context/estimate.rs`
- Modify: `crates/agent/src/lib.rs`

**Interfaces:**
- Produces: `pub fn estimate_tokens(text: &str) -> u64`
- Produces: `pub struct EnvelopeReport { pub system_tokens: u64, pub tools_tokens: u64, pub seeded_tokens: u64 }`

- [ ] **Step 1: 写失败测试**（放 `estimate.rs` 的 `#[cfg(test)] mod tests`）

```rust
#[test]
fn empty_text_costs_zero() {
    assert_eq!(estimate_tokens(""), 0);
}

#[test]
fn ascii_is_four_chars_per_token() {
    assert_eq!(estimate_tokens(&"a".repeat(400)), 100);
}

#[test]
fn cjk_is_one_char_per_token() {
    assert_eq!(estimate_tokens(&"中".repeat(100)), 100);
}

#[test]
fn mixed_text_rounds_up() {
    assert_eq!(estimate_tokens("a中"), 2);
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p agent --lib estimate_tokens`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现**

`estimate_tokens`：逐 `char`，ASCII 计 0.25、非 ASCII 计 1.0，最后 `ceil`。`EnvelopeReport` 派生 `Debug, Clone, Copy, Default, PartialEq, Eq`。`lib.rs` 增加 `pub mod context;`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p agent --lib context::estimate`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add crates/agent/src/context crates/agent/src/lib.rs
git commit -m "feat(agent): add shared token estimator and envelope report type"
```

---

### Task 3: AgentLoop 暴露信封报告

**Files:**
- Modify: `crates/agent/src/port/runtime.rs`（`AgentLoop` trait）
- Modify: `crates/agent/src/adapters/rig/loop_.rs`（`RigAgentLoop` 字段、`rig_loop_factory`、`seed_history`）
- Test: `crates/agent/src/adapters/rig/loop_.rs`（同文件 `mod tests`）

**Interfaces:**
- Consumes: `estimate_tokens`、`EnvelopeReport`（Task 2）
- Produces: `AgentLoop::envelope_report(&self) -> Option<EnvelopeReport>`（默认 `None`）
- Produces: `pub(crate) fn envelope_of(preamble: &str, specs: &[ToolSpec]) -> EnvelopeReport`
- Produces: `pub(crate) fn estimate_seeded_tokens(messages: &[ChatMessage]) -> u64`

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn envelope_report_sums_preamble_and_tool_schemas() {
    let spec = crate::port::tool::ToolSpec {
        name: "read_device".into(),
        description: "读取设备".into(),
        parameters: serde_json::json!({"type": "object"}),
    };
    let report = super::envelope_of("system prompt 中文", &[spec]);
    assert!(report.system_tokens > 0);
    assert!(report.tools_tokens > 0);
    assert_eq!(report.seeded_tokens, 0);
}

#[test]
fn seeded_tokens_sum_message_text() {
    let messages = vec![crate::port::provider::ChatMessage {
        role: "user".into(),
        content: "巡检".into(),
        attachments: vec![],
    }];
    assert_eq!(super::estimate_seeded_tokens(&messages), 2);
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p agent --lib envelope_report_sums_preamble_and_tool_schemas`
Expected: FAIL — 函数不存在。

- [ ] **Step 3: 实现**

- `envelope_of`：system 段 = `estimate_tokens(preamble)`；tools 段 = 对每个 `ToolSpec` 取 `name + description + parameters.to_string()` 估算后求和。
- `RigAgentLoop` 增两个字段：`envelope: EnvelopeReport`、`seeded_tokens: std::sync::atomic::AtomicU64`（`Relaxed` 读写足够）。
- `rig_loop_factory` 里 `with_envelope(envelope_of(&preamble, &tool_specs))`。
- `seed_history` 在写入 `seeded` 前记录 `estimate_seeded_tokens(&compacted)` 到 `AtomicU64`。
- `impl AgentLoop for RigAgentLoop` 时覆盖 `envelope_report`，返回 `Some(EnvelopeReport { seeded_tokens: atomic.load(..), ..self.envelope })`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p agent --lib adapters::rig`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add crates/agent/src/port/runtime.rs crates/agent/src/adapters/rig/loop_.rs
git commit -m "feat(agent): expose envelope token report from the agent loop"
```

---

### Task 4: runner 写入 `turn/end.context`

**Files:**
- Modify: `apps/cloud/src/domains/agent/session/runner.rs`（成功分支 payload ~813；失败分支 payload ~834）
- Test: 同文件 `mod tests` 的 fake loop

**Interfaces:**
- Consumes: `AgentLoop::envelope_report`
- Produces: `turn/end` payload 新增 `context`：

```json
{ "tokens": { "system": 0, "tools": 0, "messages": 0 }, "estimated": true }
```

- [ ] **Step 1: 写失败测试**

在既有测试模块里加一个只覆盖 `envelope_report` 的 fake（`FakeLoop` 已存在，照抄其 `turn_streamed` 实现，加一个方法）：

```rust
struct EnvelopeLoop;

#[async_trait::async_trait]
impl AgentLoop for EnvelopeLoop {
    async fn turn_streamed(
        &self,
        _message: &str,
        tx: tokio::sync::mpsc::Sender<TurnEvent>,
        _cancel: Option<CancellationToken>,
    ) -> anyhow::Result<String> {
        tx.send(TurnEvent::Chunk { delta: "hi".into() }).await.unwrap();
        Ok("done".into())
    }
    async fn run_single(&self, _message: &str) -> anyhow::Result<String> {
        unimplemented!()
    }
    async fn clear_history(&self) {}
    async fn seed_history(&self, _messages: &[ChatMessage]) -> anyhow::Result<()> {
        Ok(())
    }
    fn envelope_report(&self) -> Option<tinyiothub_agent::context::EnvelopeReport> {
        Some(tinyiothub_agent::context::EnvelopeReport {
            system_tokens: 1200,
            tools_tokens: 340,
            seeded_tokens: 0,
        })
    }
}

#[tokio::test]
async fn turn_end_carries_envelope_context() {
    let (runner, sink) = runner_and_sink();
    let outcome = runner.run_turn(&EnvelopeLoop, &ctx(), "go", None, None).await;
    assert!(matches!(outcome, TurnOutcome::Completed { .. }));
    let events = sink.events.lock().await;
    let payload = completed_payload(&events);
    assert_eq!(payload["context"]["tokens"]["system"], 1200);
    assert_eq!(payload["context"]["tokens"]["tools"], 340);
    assert_eq!(payload["context"]["tokens"]["messages"], 0);
}
```

（`runner_and_sink()`、`completed_payload()`、`sink.events` 都是本文件既有测试辅助，直接复用。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p tinyiothub-cloud --lib turn_end_carries_envelope_context`
Expected: FAIL — payload 无 `context`。

- [ ] **Step 3: 实现**

`run_turn_tracked` 取 `let envelope = agent.envelope_report();`，两个 `turn/end` payload 都加：

```rust
"context": envelope.map(|e| json!({
    "tokens": { "system": e.system_tokens, "tools": e.tools_tokens, "messages": e.seeded_tokens },
    "estimated": true,
})),
```

`envelope` 为 `None` 时该键为 `null`；不得写成 0 冒充。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p tinyiothub-cloud --lib session::runner`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/cloud/src/domains/agent/session/runner.rs
git commit -m "feat(cloud): record envelope context on turn end"
```

---

### Task 5: 窗口可配置

**Files:**
- Modify: `crates/core/src/config.rs`（`MinimaxConfig` ~140；`ApplicationSettings::validate` ~992）
- Modify: `crates/agent/src/provider.rs`（`MinimaxSettings`、`create_minimax_provider_with`）
- Modify: `crates/agent/src/adapters/rig/provider.rs`（`with_window`）
- Modify: `apps/cloud/src/state.rs:365`、`apps/cloud/src/shared/config/mod.rs:48`
- Modify: `apps/cloud/src/tests/judgment_eval_tests.rs:66`（`MinimaxSettings` 字面量）
- Test: `crates/core/src/config.rs`、`crates/agent/src/adapters/rig/tests.rs:2698`（字面量补齐）

**Interfaces:**
- Produces: `MinimaxConfig.context_window: Option<u64>`（TOML `context_window`）
- Produces: `impl MinimaxConfig { pub fn validate(&self) -> Result<(), ConfigError> }`（由 `ApplicationSettings::validate` 调用）
- Produces: `StreamingOpenAiPort::with_window(self, window: Option<u64>) -> Self`
- Produces: `MinimaxSettings.context_window: Option<u64>`

- [ ] **Step 1: 写失败测试**（`crates/core/src/config.rs` 的 tests）

```rust
fn minimax(context_window: Option<u64>) -> MinimaxConfig {
    MinimaxConfig {
        base_url: "https://example.invalid/v1".into(),
        auth_token: "x".into(),
        model: "m".into(),
        context_window,
    }
}

#[test]
fn zero_context_window_is_rejected() {
    assert!(minimax(Some(0)).validate().is_err());
}

#[test]
fn absent_context_window_is_allowed() {
    assert!(minimax(None).validate().is_ok());
}

#[test]
fn positive_context_window_is_allowed() {
    assert!(minimax(Some(200_000)).validate().is_ok());
}
```

（不要用 `ApplicationSettings::default()`：它没有 `Default` 实现，且 JWT 校验会干扰断言。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p core --lib zero_context_window_is_rejected`
Expected: FAIL — 字段不存在。

- [ ] **Step 3: 实现**

- `MinimaxConfig` 加 `#[serde(default)] pub context_window: Option<u64>`，并实现 `validate()`：`Some(0)` → `ConfigError::ValidationError("minimax.context_window must be greater than 0")`；`None` 合法（现有部署照常启动）。
- `ApplicationSettings::validate()` 增加 `if let Some(minimax) = &self.minimax { minimax.validate()?; }`。
- `MinimaxSettings` 加同名字段；`create_minimax_provider_with` 调 `.with_window(cfg.context_window)`；`StreamingOpenAiPort::with_window` 只在 `Some` 时覆盖 `context_window`（保留 env 回退）。
- 两处字面量（`state.rs`、`shared/config/mod.rs`）与测试字面量补齐字段；`state.rs` 用 `minimax_config.context_window`。
- `app_settings.example.toml` 的 `[minimax]` 段加注释示例：`# context_window = 200000`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p core --lib config`
Expected: PASS。再跑 `cargo test -p agent --lib adapters::rig` 确认 provider 测试仍绿。

- [ ] **Step 5: 提交**

```bash
git add crates/core/src/config.rs crates/agent/src/provider.rs crates/agent/src/adapters/rig/provider.rs \
        apps/cloud/src/state.rs apps/cloud/src/shared/config/mod.rs app_settings.example.toml
git commit -m "feat(config): make the provider context window configurable"
```

---

## 验收（全部任务完成后）

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace --lib --bins --tests`
- [ ] 跑一轮真实唤醒后查库，`usage` 不再全 0：

```bash
sqlite3 data/agents/ws-default-001/harness/harness.db \
 "select occurred_at, json_extract(payload_json,'\$.usage.inputTokens'),
         json_extract(payload_json,'\$.usage.cachedInputTokens'),
         json_extract(payload_json,'\$.context.tokens')
  from session_events where type='turn/end' order by seq desc limit 3;"
```

预期：`inputTokens > 0`；`context.tokens.system/tools` 非零；`messages` 等于本轮 seed 大小。

## 不在本计划内

- 派生视图、压力触发、工具结果剪枝（P1–P4，各自独立计划）。
- 更细的 `system/skills/brief/snapshot` 分段（P1 派生层逐段产出；P0 只分 system/tools/seed）。
- `[agent.context]` 其余字段（P1 随派生层落地，避免死配置）。
- provider 侧 context-limit 错误归一化（P2）。
