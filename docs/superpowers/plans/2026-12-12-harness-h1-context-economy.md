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

### Task 3–8（按 2026-12-12 实测重排）

实测信封 13736 tokens（system 8476 + tools 5260）。按收益排序：

| 任务 | 现状 | 目标 | 手段 |
|---|---|---|---|
| Task 3 工具 schema 瘦身 | 5260 | ≤3600 | 描述压到"一句话 + 关键参数"，删示例；名字与参数不动 |
| Task 4 `session_events` 封顶 | 2641 | ≤1300 | `SESSION_EVENTS_MAX_CHARS` 8192 → 4096，保留"另有 N 条未列出" |
| Task 5 快照瘦身 | 1600 | ≤1100 | `SNAPSHOT_MAX_BYTES` 6144 → 4096，异常优先排序不变 |
| Task 6 `list_devices` 投影 | 19KB/次 | ≤2KB | 默认紧凑投影（id/name/status/zone/告警数），详情走档案 |
| Task 7 `get_device_profile` | 11.4KB/次 | ≤4KB | `include_docs` 默认 false |
| Task 8 记忆预算 | 本轮无 memory 段 | ≤600 | 独立常量，不动 suppression 复用的 4096 |

每个任务都要有预算测试（沿用 `estimate_tokens`）。Task 3、6、7 先量单工具 schema 与输出再改，避免砍掉选工具需要的语义。

验收：信封 ≤9.5k（system ≤6k + tools ≤3.6k），再逐步到 8.5k。

### 封顶实测（2026-12-12 19:54，同一模型、同一工作区）

| 段 | 封顶前 | 封顶后 | Δ |
|---|---|---|---|
| `session_events` | 2641 | 1305 | −1336 |
| `workspace_snapshot` | 1600 | 1171 | −429 |
| system 合计 | 8476 | **6710** | −1766 |
| tools | 5260 | 5260 | 0 |
| 信封合计 | 13736 | **11970** | −1766 |

结论：`SESSION_EVENTS_MAX_CHARS` 8192→4096 与 `SNAPSHOT_MAX_BYTES` 6144→4096 都按预期生效（上一轮测量误用了旧进程，已用 `lsof` 找到并重启后才取到真实数字）。

工具 schema 现在是信封最大单块（5260，占 44%）。下一步先做一个"每工具 schema token"测量，再按数据裁剪，避免盲砍描述导致工具选错。

---

### 完成状态（2026-12-15）

- Task 1、2、4、5 已完成（见上文提交与实测）。
- Task 3 由 P3/P3c 的渐进式工具披露取代：每次唤醒请求工具集 1042–1376 tokens；全量静态 schema 仍 >3600（聊天轮使用）。
- Task 6、7、8 已完成（`list_devices` 紧凑投影 + 20 条上限、`get_device_profile` `includeDocs` 默认 false + 事件封顶、prompt 记忆预算 600）。详见 `docs/superpowers/specs/2026-12-14-harness-plan-truth-design.md` §0.11。
- 未包含在计划表内、spec H1 仍列出的项：工具结果 `summary`、单轮工具结果累计预算、重复调用短路。

