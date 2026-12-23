# Harness H0 可观测实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让每一轮都能回答"模型调用了几次、系统信封的 9518 个 token 分别花在哪一段"，为 H1 的删减提供数据。

**Architecture:** 不改循环、不加事件类型。`SystemPromptBuilder` 在组装时顺带产出一份分段报告；报告经 `PromptPackage` → `AgentLoopConfig` 进入 `EnvelopeReport`，最终写进既有 `turn/end.context.tokens`；`steps` 与 `modelCalls` 分开记录，明确哪个是规范计数。

**Tech Stack:** Rust 2024、rig 0.42、serde_json、SQLite（只读）。

**Spec:** `docs/superpowers/specs/2026-12-12-harness-intelligence-design.md`（H0 节）

## Global Constraints

- 单循环：所有改动挂在既有 `SessionRunner` / `AgentLoop` 上，不新增执行器。
- 不新增 `session_events` 事件类型；只在 `turn/end` payload 内加字段。
- 前端状态文案仍是 `web/src/ui/components/global-hud.ts` 与 `timeline-render.ts` 单源；本计划不改前端。
- 不新增前端 tool/event/status allowlist（`scripts/guards/legacy-writers.sh` 会拒）。
- 生产路径不得 `unwrap()` / `expect()`。
- 风险区：`crates/agent/**`、`apps/cloud/src/domains/agent/**`；每个任务跑 `cargo test -p tinyiothub-agent` 或 `-p tinyiothub-cloud` 对应测试。

## Review Focus

- **retry 与 step 的区分**：一次带重试的模型调用应记 `modelCalls=2`、`steps=1`；把两者混为一谈会让所有 P50/P90 验收失真。
- **空/缺失报告**：`envelope_report()` 返回 `None` 时 payload 必须是 `null`，不能写成 0 冒充"已测量"。
- **静态 preamble 路径**：`SystemPromptBuilder::from_static` 的调用方只有一段，不得被拆成多个假分段。
- **既有 payload 消费者**：`turn/end.context.tokens.system/tools/messages` 三个键必须继续存在且语义不变（前端与测试按它们取值）。
- **provider 不回 usage 时**：`modelCalls` 仍要能区分"调用过但无 usage"与"没调用"（用 `steps` 对账，不用 0 猜测）。

---

### Task 1: `turn/end` 同时记录 `steps` 与 `modelCalls`

**Files:**
- Modify: `apps/cloud/src/domains/agent/session/runner.rs:708-714`（forward 返回值）、`:819`（completed payload）、`:840`（failed payload）、`:1533-1543`（测试）
- Test: `apps/cloud/src/domains/agent/session/runner.rs`（同级 `mod tests`）

**Interfaces:**
- Consumes: 既有 `step_index`（forward 闭包内 `u32`，`open_step!` 递增）。
- Produces: `turn/end` payload 新键 `steps: u32`；`modelCalls` 语义固定为"`Usage` 事件数（含重试）"。

- [x] **Step 1: Write the failing test**

在 `turn_end_carries_envelope_context` 末尾加：

```rust
assert_eq!(payload["steps"], 1, "one model output opens exactly one step");
```

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-cloud turn_end_carries_envelope_context -- --nocapture`
Expected: FAIL — `payload["steps"]` is `Null`

- [x] **Step 3: Implement**

forward 闭包返回值改为 `(tool_calls, model_calls, step_index, usage.to_json(), failed, agenda)`；解构改为 `let (tool_calls, model_calls, steps, usage, forward_failed, mut agenda) = forward.await.unwrap_or((0, 0, 0, serde_json::Value::Null, 1, Vec::new()));`；两个 `turn/end` payload 在 `"modelCalls"` 后加 `"steps": steps,`。

- [x] **Step 4: Run test to verify it passes**

Run: `cargo test -p tinyiothub-cloud turn_end_carries_envelope_context -- --nocapture`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/session/runner.rs
git commit -m "feat(harness): record step count beside model calls on turn end"
```

---

### Task 2: 信封分段类型与 builder 报告

**Files:**
- Modify: `crates/agent/src/context/mod.rs`
- Modify: `crates/agent/src/port/prompt.rs`
- Modify: `crates/agent/src/adapters/rig/loop_.rs:34-48`
- Test: `crates/agent/src/port/prompt.rs`（同级 `mod tests`）

**Interfaces:**
- Produces: `pub struct SectionTokens { pub name: String, pub tokens: u64 }`（`crates/agent/src/context/mod.rs`，derive `Debug, Clone, PartialEq, Eq`）。
- Produces: `EnvelopeReport { system_tokens: u64, tools_tokens: u64, seeded_tokens: u64, sections: Vec<SectionTokens> }`（**去掉 `Copy`**，保留 `Clone/Default/PartialEq/Eq`）。
- Produces: `SystemPromptBuilder::build_with_report(&self, ctx: &PromptContext<'_>) -> anyhow::Result<(String, Vec<SectionTokens>)>`；`build()` 改为委托它并丢弃报告。
- Produces: `envelope_of(preamble: &str, specs: &[ToolSpec], sections: Vec<SectionTokens>) -> EnvelopeReport`；`system_tokens` 仍按整段 preamble 估算，`sections` 原样带入。

- [x] **Step 1: Write the failing test**

在 `port/prompt.rs` 的 tests 里加：

```rust
#[test]
fn build_reports_each_non_empty_section() {
    let prompt = SystemPromptBuilder::empty()
        .add_section(Box::new(StaticPromptSection::new("contract", "rule")))
        .add_section(Box::new(StaticPromptSection::new("empty", "")))
        .add_section(Box::new(StaticPromptSection::new("assistant", "职责")));
    let context = PromptContext { workspace_dir: Path::new("/tmp"), agent_workspace_dir: Path::new("/tmp"), model_name: "test", tool_specs: vec![], security_summary: None };
    let (text, sections) = prompt.build_with_report(&context).unwrap();
    assert_eq!(text, "rule\n\n职责\n\n");
    assert_eq!(sections.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["contract", "assistant"]);
    assert_eq!(sections[0].tokens, 1);
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-agent build_reports_each_non_empty_section -- --nocapture`
Expected: FAIL — `build_with_report` not found

- [x] **Step 3: Implement**

`build_with_report` 逐 section 调 `build(ctx)`，内容 `trim_end` 后为空则跳过；否则 `push_str` + `"\n\n"`，并 `push(SectionTokens { name: section.name().to_string(), tokens: crate::context::estimate_tokens(&part) })`。`build()` 返回 `build_with_report(ctx)?.0`。`envelope_of` 增加第三个参数并填入 `sections`；`rig_loop_factory` 里把 `cfg.prompt_builder.build(...)` 换成 `build_with_report(...)`，把报告传给 `envelope_of`。

- [x] **Step 4: Run test to verify it passes**

Run: `cargo test -p tinyiothub-agent build_reports_each_non_empty_section -- --nocapture`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add crates/agent/src/context/mod.rs crates/agent/src/port/prompt.rs crates/agent/src/adapters/rig/loop_.rs
git commit -m "feat(agent): report system prompt sections from the prompt builder"
```

---

### Task 3: 分段报告穿过 `PromptPackage` 与 agent 构建

**Files:**
- Modify: `apps/cloud/src/domains/agent/prompt/assistant.rs`（`PromptPackage` 定义与两个构造函数）
- Modify: `apps/cloud/src/domains/agent/session/chat/subagent.rs:594`、`apps/cloud/src/domains/agent/session/chat/service.rs:594`、`:621`（`PromptPackage` 字面量）
- Modify: `apps/cloud/src/domains/agent/pool/pool.rs:218-237`（`create`）
- Modify: `crates/agent/src/port/runtime.rs:11`（`AgentLoopConfig` 新字段 `envelope_sections: Vec<SectionTokens>`）
- Modify: `crates/agent/src/adapters/rig/loop_.rs`（优先用 `cfg.envelope_sections`，为空时回退到 builder 报告）
- Test: `apps/cloud/src/domains/agent/prompt/assistant.rs`（同级 tests）

**Interfaces:**
- Consumes: Task 2 的 `SectionTokens` 与 `build_with_report`。
- Produces: `PromptPackage { system_prompt: String, turn_input: String, sections: Vec<SectionTokens> }`。
- Produces: `AgentLoopConfig.envelope_sections: Vec<SectionTokens>`；`pool.create` 用 `prompt.sections.clone()` 填充。

- [x] **Step 1: Write the failing test**

在 `assistant.rs` tests 加一个不依赖 DB 的断言：用 `SystemPromptBuilder::empty()` + 两个静态段组装，断言 `sections` 名字与顺序（复用 Task 2 的 builder 报告，不重复造轮子）。

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-cloud prompt_package_carries_sections -- --nocapture`
Expected: FAIL — 字段不存在

- [x] **Step 3: Implement**

`PromptPackage` 加字段；`build_assistant_prompt_with_sources` 与 `with_resolved_sources` 用 `build_with_report` 拿报告填入；所有字面量补 `sections: Vec::new()`；`pool.create` 传入；`rig_loop_factory` 里 `let sections = if cfg.envelope_sections.is_empty() { report_sections } else { cfg.envelope_sections };`。

- [x] **Step 4: Run test to verify it passes**

Run: `cargo test -p tinyiothub-cloud prompt_package_carries_sections -- --nocapture`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/prompt/assistant.rs apps/cloud/src/domains/agent/pool/pool.rs apps/cloud/src/domains/agent/session/chat crates/agent/src/port/runtime.rs crates/agent/src/adapters/rig/loop_.rs
git commit -m "feat(harness): carry prompt sections into the agent envelope"
```

---

### Task 4: `turn/end.context.tokens` 输出分段

**Files:**
- Modify: `apps/cloud/src/domains/agent/session/runner.rs:972-983`（`context_payload`）
- Test: `apps/cloud/src/domains/agent/session/runner.rs:1533-1543`

**Interfaces:**
- Consumes: Task 2 的 `EnvelopeReport.sections`。
- Produces: `turn/end.context.tokens.sections` = `[{ "name": "...", "tokens": N }, ...]`；既有 `system/tools/messages` 三键不变。

- [x] **Step 1: Write the failing test**

`EnvelopeLoop::envelope_report` 里加 `sections: vec![SectionTokens { name: "harness".into(), tokens: 900 }]`，测试加：

```rust
assert_eq!(payload["context"]["tokens"]["sections"][0]["name"], "harness");
assert_eq!(payload["context"]["tokens"]["sections"][0]["tokens"], 900);
```

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-cloud turn_end_carries_envelope_context -- --nocapture`
Expected: FAIL — `sections` 为 `Null`

- [x] **Step 3: Implement**

`context_payload` 增加 `"sections": envelope.sections.iter().map(|s| json!({"name": s.name, "tokens": s.tokens})).collect::<Vec<_>>()`。

- [x] **Step 4: Run test to verify it passes**

Run: `cargo test -p tinyiothub-cloud turn_end_carries_envelope_context -- --nocapture`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/session/runner.rs
git commit -m "feat(harness): write prompt section tokens into turn end"
```

---

### Task 5: H0 验收（真实一轮）

**Files:** 无代码改动。

- [ ] **Step 1: 跑一轮真实对话/唤醒**（恢复内网模型后，或临时指向可用 provider）。
- [ ] **Step 2: 查最新 turn/end**

```bash
sqlite3 data/agents/ws-default-001/harness/harness.db \
  "SELECT json_extract(payload_json,'$.modelCalls'), json_extract(payload_json,'$.steps'), json_extract(payload_json,'$.context.tokens.sections') FROM session_events WHERE type='turn/end' ORDER BY seq DESC LIMIT 1;"
```

Expected: `steps` 有数；`sections` 里 `harness` 约 2000、`workspace` 约 1000、`snapshot` 约 1500，其余按实际。

- [ ] **Step 3: 记录基线**：把这一轮的分段写进设计文档 §2 的表格下方（作为 H1 删减依据）。
- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-12-12-harness-intelligence-design.md
git commit -m "docs(harness): record the measured envelope breakdown"
```


## 执行记录（2026-12-12）

- Task 1–4 已实现并提交；Task 5 等内网 provider 恢复后执行。
- 测试：
  - `cargo test -p agent --lib report` → 4 passed（含 `build_reports_each_non_empty_section`、`caller_supplied_report_wins_over_one_static_section`）
  - `cargo test -p tinyiothub-cloud turn_end_carries_envelope_context` → 1 passed
- Ruling: Task 3 没有给 `AgentLoopConfig` 加 `envelope_sections`，改为 `SystemPromptBuilder::from_static_with_sections` 携带调用方报告。理由：`AgentLoopConfig` 有 12 处字面量构造（测试与示例），而 builder 本来就是 prompt 组装的接缝，端口配置不动。代价：绕过 `pool.create` 直接构造 `AgentLoopConfig` 的调用方只会得到一段 `static` 分段。
- Ruling: `apply_subagent_assignment` 会往 system_prompt 追加固定段落，因此同步追加 `subagent_assignment` 分段，保持报告不计漏。代价：信封多一行。
- Ruling: `SystemPromptBuilder::build()` 改为委托 `build_with_report()`，行为不变，只有一条组装路径。代价：无。

### 终审处置（原 H0 评审）

- Important：重试不可见。`modelCalls` 现在在 `TurnEvent::Retry` 分支也 +1（一次重试通知 = 一次额外 provider 请求），并补测试断言 `modelCalls=2 / steps=1`。已修。
- Important：主路径没有 `memory` 分段。`build_full_system_prompt` 拆出 `build_full_system_prompt_parts`，`workspace` / `memory` / `context` 各自成段；新增 `package_reports_sections_with_a_memory_bucket` 测试。已修。
- Minor：补齐真实组装的 sections 断言（memory 分段测试 + `subagent_assignment` 分段断言）。已修。
- Minor：失败轮次没有 context —— 复核不成立：`runner.rs:873` 已在 Err 分支写入 `payload["context"]`。不改。
- Minor：caller-supplied report 可能与 prompt 漂移 —— 本阶段不加 `debug_assert`（分段之和与整段估算允许十几个 token 的取整差，断言容易误报）。记为 deferred。
