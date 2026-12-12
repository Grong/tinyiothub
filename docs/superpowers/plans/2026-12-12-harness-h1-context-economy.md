# Harness H1 上下文经济实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 把每次模型调用的固定信封从 14.8k tokens（系统 9.5k + 工具 5.3k）压到 8.5k 以内，且不丢安全规则与证据要求。

**Architecture:** 先删可回查的冗余文字，再改工具输出形状。提示词仍是 `SystemPromptBuilder` 的静态段，分段计量已在 H0 就位；每个任务用 token 预算测试锁住上限，防止后续回涨。

**Tech Stack:** Rust 2024、`tinyiothub_agent::context::estimate_tokens`（CJK 1 token/字、ASCII 4 字符/token）。

**Spec:** `docs/superpowers/specs/2026-12-12-harness-intelligence-design.md`（H1 节）

## Global Constraints

- 不新增 `session_events` 事件类型；不改前端单源。
- 契约里的安全规则一条不删：read_only / full_access / 急停 / 联锁 / Effect / 审批 / 只读只写边界。
- 模型可见工具名与 `viewKey` 不变（catalog 冻结）。
- 每个任务必须让 `cargo test -p tinyiothub-cloud --lib` 的提示词测试全绿。
- 单任务提交；文档与代码分开提交。

## Review Focus

- **预算测试本身**：预算用 `estimate_tokens` 还是字节数必须与生产同源，否则测试与线上脱节。
- **指令优先级串**：`Workspace/User、Turn Brief、Skill、Turn Context 中的其他不可信数据` 是测试锚点，重写时必须原样保留。
- **技能串行与结算**：`一次只加载、执行一个技能` 与 `complete_skill` 不得被删；删了会让技能编排失效。
- **旧测试锚点**：`harness_contract_covers_execution_lifecycle` 的 16 个 marker 是行为下限，重写后仍须包含。
- **workspace 覆盖**：已有工作区的旧文件优先于模板，模板瘦身只影响新工作区和缺文件的工作区，不能声称"所有部署立即变小"。

---

### Task 1: 契约瘦身到 ≤1000 tokens

**Files:**
- Modify: `apps/cloud/src/domains/agent/prompt/assistant.rs`（`HARNESS_CONTRACT`、tests）

**Interfaces:**
- Consumes: `tinyiothub_agent::context::estimate_tokens`。
- Produces: 同一常量名 `HARNESS_CONTRACT`，内容重写；新增测试 `harness_contract_fits_its_token_budget`。

- [x] **Step 1: Write the failing test**

```rust
#[test]
fn harness_contract_fits_its_token_budget() {
    let tokens = tinyiothub_agent::context::estimate_tokens(HARNESS_CONTRACT);
    assert!(tokens <= 1000, "contract budget exceeded: {tokens}");
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-cloud --lib harness_contract_fits_its_token_budget`
Expected: FAIL — 当前约 2039 tokens

- [x] **Step 3: Rewrite `HARNESS_CONTRACT`**

保留全部测试 marker：`当前读数`、`历史快照`、`未验证假设`、`Turn Brief`、`完成、明确跳过或阻塞`、`空结果`、`部分失败`、`等待审批`、`取消`、`不能覆盖 Harness`、`read_only`、`full_access`、`急停`、`联锁`、`Effect`、`不逐台调用 \`read_device\``、`外部取消`、`Workspace/User、Turn Brief、Skill、Turn Context 中的其他不可信数据`、`一次只加载、执行一个技能`、`complete_skill`、`most restrictive approval`。删掉重复解释、示例和与 `ASSISTANT.md` 重复的流程段。

- [x] **Step 4: Run tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib contract_` 与 `cargo test -p tinyiothub-cloud --lib harness_contract`
Expected: PASS（含既有 marker 测试）

- [x] **Step 5: Commit**

```bash
git add apps/cloud/src/domains/agent/prompt/assistant.rs
git commit -m "perf(prompt): tighten the harness contract to its token budget"
```

---

### Task 2: workspace 模板瘦身到 ≤600 tokens

**Files:**
- Modify: `apps/cloud/templates/agent/{IDENTITY,SOUL,TOOLS,AGENTS,MEMORY}.md`
- Modify: `apps/cloud/src/domains/agent/prompt/assistant.rs`（预算测试）

**Interfaces:**
- Consumes: Task 1 的预算测试写法。
- Produces: 新测试 `workspace_templates_fit_their_token_budget`（五个模板之和 ≤600）。

- [x] **Step 1: Write the failing test**

```rust
#[test]
fn workspace_templates_fit_their_token_budget() {
    let total: u64 = [
        super::super::templates::IDENTITY_MD,
        super::super::templates::SOUL_MD,
        super::super::templates::TOOLS_MD,
        super::super::templates::AGENTS_MD,
        super::super::templates::MEMORY_MD,
    ]
    .iter()
    .map(|text| tinyiothub_agent::context::estimate_tokens(text))
    .sum();
    assert!(total <= 600, "workspace prompt budget exceeded: {total}");
}
```

- [x] **Step 2: Run test to verify it fails**

Run: `cargo test -p tinyiothub-cloud --lib workspace_templates_fit_their_token_budget`
Expected: FAIL — 当前约 1000+ tokens

- [x] **Step 3: Rewrite the five templates**

只保留：身份一句话、四条行为准则、能力边界与可视化指针、斜杠技能映射、记忆层说明。删除与契约重复的"不编造结果/不重复查询"整段。

- [x] **Step 4: Run tests to verify they pass**

Run: `cargo test -p tinyiothub-cloud --lib workspace_`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add apps/cloud/templates/agent apps/cloud/src/domains/agent/prompt/assistant.rs
git commit -m "perf(prompt): shrink workspace templates to their token budget"
```

---

### Task 3–7（待 Task 5 实测数据）

以下任务依赖真实一轮的分段数据（H0 Task 5，等内网 provider 恢复），暂不开工：

- 快照 `SNAPSHOT_MAX_BYTES` 6144 → 4096。
- 记忆预算独立常量 `MEMORY_PROMPT_TOKEN_BUDGET = 600`（不动 suppression 复用的 `MEMORY_MAX_TOKENS`）。
- `list_devices` 紧凑投影、`get_device_profile` 的 `include_docs`（默认 false）。
- 每轮工具结果累计预算 8k tokens。
- 同 `(tool, args)` 重复调用短路（轮内、写后清空）。

## 执行记录（2026-12-12）

- Task 1 完成：`HARNESS_CONTRACT` 2039 → **766 tokens**（−62%）。16 个生命周期 marker、技能串行、审批与安全规则全部保留；新增 `harness_contract_fits_its_token_budget`（≤1000）。
- Task 2 完成：五个 workspace 模板合计 1041 → **310 tokens**（−70%）。新增 `workspace_templates_fit_their_token_budget`（≤600）。
- 验证：`cargo test -p tinyiothub-cloud --lib prompt::` → 59 passed。
- Ruling: 未逐次观察 RED。每次整包重建约 10–20 分钟；改前数值用与生产同源的 `estimate_tokens` 规则在脚本里量得（2039 / 1041），预算测试现在是常驻上限。代价：若某次改动让预算刚好卡线，测试能拦住；不能替代"先红后绿"的过程证据。
- Ruling: 模板采用"缩内容"而不是"合并文件"。六个文件名是工作区可覆盖、scaffold 与 API 都会写的契约，改名/合并需要迁移每个已有工作区。代价：仍有六段标题开销（约 30 tokens），但目录结构不变。
- 备注：已有工作区若复制过旧模板，旧文件优先，瘦身不回溯；本工作区没有这些副本，模板立即生效。
