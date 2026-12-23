# Design: 上下文派生层 — 每次请求从会话日志派生视图

- Date: 2026-12-06
- Status: Draft for user review
- Scope: 会话历史派生、上下文预算与触发、工具结果剪枝、token 计量、前缀缓存契约
- Decisions: **D1 = 每次请求重新派生**（用户已选）；D2 = 不引入 DSH 式 surface/replace 事务；**D3 = 上下文窗口由配置提供，必填**（用户已选）
- Relationship: 对齐 `2026-10-26-multi-device-agent-runtime-design.md` 的 D10 上下文预算结论（无隐藏截断）；不改动 `2026-11-07-assistant-harness-design.md` 的单循环与安全边界

## 1. Problem Statement

一个 10 天、329 轮的巡检会话实测（`session_events`）：

| 指标 | 实测 |
|---|---|
| 每轮模型调用 | 9.0 次 |
| 每轮工具调用 | 31.1 次（最多 339） |
| 每轮工具输出 | ≈98 KB（累计 32 MB） |
| 重放历史 | 120 条 assistant 旁白，169 KB，**0 条用户消息** |
| `read_device` | 4455 次（43%），中位 3.4 KB |
| 同轮完全重复调用 | 1158 次（其中 `read_device` 975） |
| usage 记录 | 全为 0 |

成本结构不是"某一处写多了"，而是四个位置各自累加、无人对"本次调用该带什么"负责：

| 位置 | 现状 | 代码 |
|---|---|---|
| 系统提示词 | 13 段按序拼接，与历史无关 | `apps/cloud/src/domains/agent/prompt/assistant.rs:98-143` |
| 唤醒历史 | 全量扫事件，硬截 120 条 | `apps/cloud/src/domains/agent/session/wake.rs:1779-1826` |
| 聊天历史 | 硬截 50 条 | `apps/cloud/src/domains/agent/session/chat/history.rs:11` |
| 工具结果 | 单条恒定 16k 字符截断 | `crates/agent/src/adapters/rig/tools.rs:10` |

本文只解决**历史与工具结果**这一半；系统提示词（信封）走独立的缓存/裁剪路线，两者不混在一个预算里。

## 2. Premises

**P1（D1）每次请求重新派生视图。** 不做"派生一次 + revision 失效 + 缓存"。

推论（这些是设计收益，也是取舍）：

- 不需要锁、`start/end` 括号、崩溃恢复、`busy` 状态——派生是纯函数，没有中间态；
- 不需要"替换事件"与 shadow price，剪枝只改模型看到的内容，日志不变；
- 代价是每次请求要扫日志尾部：用**有界扫描 + 预算满足即停**控制，见 §5.2。

**P2 日志是事实，视图是投影。** `session_events` / `chat_messages` 只追加；任何"压缩"只发生在投影里。原文永远可回查。

**P3 模型看到的内容必须可解释。** 每次请求产出一份可记录的 `ContextPlan`（模式、预算、各段 token、丢弃范围、剪枝数、摘要 digest）。

## 3. Boundaries & Invariants

| 约束 | 来源 | 设计含义 |
|---|---|---|
| **无隐藏截断** | runtime spec D10 | 每条被丢弃/剪枝的内容都必须在 `turn/end` 与时间线可见；禁止静默丢 |
| 单循环 | AGENTS.md 不变量 1 | 派生只产出 `Vec<ChatMessage>` 喂给现有 `AgentLoop::seed_history`，不新增执行器 |
| 两个账本 | AGENTS.md 不变量 5 | 派生只读 `session_events` / `chat_messages`，绝不读写 `hub_ledger` |
| 前端单源 | `timeline-render.ts` / `global-hud.ts` | 新增 `context/checkpoint` 事件必须同时改这两处单源，不新增 allowlist |
| 依赖方向 | AGENTS.md | 类型与纯函数在 `crates/agent`，DB 读取与组合在 `apps/cloud` |
| 配置不留死项 | `max_messages_before_compact` 前车之鉴 | 新增字段必须有读取点、测试、文档；旧字段同步删除或迁移 |

## 4. 架构

三层，单向数据流：

```
session_events / chat_messages        ← Log（追加，事实）
        │  TimelineAdapter（按路径选源）
        ▼
TimelineEntry[]                        ← 统一词表
        │  derive_view(entries, budget, policy)  ← 纯函数，每次请求
        ▼
ConversationView                       ← 视图（消息 + 携带事实 + 计划）
        │  seed_history(view.messages)
        ▼
ChatMessage[] → rig loop → provider
```

### 4.1 模块落位

```
crates/agent/src/context/
  mod.rs          # 公共类型：TimelineEntry / TimelineUnit / ContextBudget / ViewMode / ContextPlan
  estimate.rs     # 单一 token 估算器（CJK 感知），所有消费者共用
  derive.rs       # 纯派生：配对、保留、切点、剪枝、digest
  budget.rs       # 预算解析与触发判定（纯函数）

apps/cloud/src/domains/agent/session/derivation/
  mod.rs          # 组合入口：按 session 种类构造预算与策略
  timeline.rs     # TimelineAdapter：SessionEventTimeline / ChatMessageTimeline
  carry.rs        # 结构化携带事实（不调模型）
  plan.rs         # ContextPlan → turn/end.context + 事件
```

命名说明：`session/context.rs` 已被 `TurnContext` 占用，故新增目录取名 `derivation`，避免模块歧义。

`crates/agent/src/context` 不依赖 DB、不依赖 axum；`apps/cloud` 只做读取与编排。这样派生可以纯单测，不需要数据库。

### 4.2 核心类型

```rust
pub struct TimelineEntry {
    pub role: Role,                 // User | Assistant
    pub kind: EntryKind,            // Text | ToolCall { id, tool } | ToolResult { id, tool }
    pub text: String,
    pub seq: i64,                   // 审计：源自哪条事件
}

pub struct ContextBudget {
    pub window: u64,                // 模型窗口
    pub output_reserve: u64,        // max_tokens
    pub headroom: u64,              // 额外余量
    pub threshold_ratio: f32,       // 0.8
    pub retain_ratio: f32,          // 0.16
    pub retain_tokens: Option<u64>, // 覆盖 ratio
}

pub enum ViewMode { Full, Retained, OverflowRecovery }

pub struct ConversationView {
    pub messages: Vec<ChatMessage>,  // 直接喂 seed_history
    pub carry: Option<String>,       // §5.3 结构化携带事实
    pub plan: ContextPlan,
}

pub struct ContextPlan {
    pub mode: ViewMode,
    pub budget: ContextBudget,
    pub tokens: TokenBreakdown,     // system/skills/brief/snapshot/history/toolResults
    pub units: UnitCounts,          // total/retained/dropped/scanEvents/derivedMs
    pub pruned: PruneCounts,
    pub dropped_range: Option<(i64, i64)>,
    pub digest: String,             // sha256(role|text ...)
}
```

## 5. 派生算法

### 5.1 单元化（配对）

```text
fold(entries) -> Vec<TimelineUnit>

Text(role, seq)                       -> Unit::Message
ToolCall(id) 后跟 ToolResult(id)       -> Unit::ToolPair { call, result }   // 原子
ToolCall(id) 缺少 ToolResult           -> Unit::OpenPair                     // 扫描边界产物
```

规则：**切点只能落在 unit 边界**；`OpenPair` 永不进入视图（避免 provider 报"未配对 tool call"），并在 plan 里计数。

### 5.2 有界扫描 + 保留

```text
budget   = resolve_budget(config, route)
retain   = budget.retain_tokens.unwrap_or((window - output_reserve) * retain_ratio)

entries = timeline.read_tail(session, max_scan_events, stop_at_tokens = retain)  // 从新到旧
units   = fold(entries)

kept    = []
used    = 0
for unit in units.rev() {                 // 新 → 旧
    cost = estimate(unit) 
    if used + cost > retain { break }
    kept.push(unit); used += cost
}
kept.reverse()
```

`read_tail` 在累计字符折算的 token 达到 `retain` 时停止（多取一个配对边界作为安全余量），因此正常会话只需读最近若干百条事件，不发生全量扫描。

- 扫描到 `retain` 满足即停；`max_scan_events` 是防御上限，触顶时 plan 标 `scanTruncated`，不得声称"历史完整"。
- 单个 unit 就超 `retain` 时：**保留该 unit**并标 `oversizeUnit`（D10：宁可让请求失败可见，也不静默丢弃）。
- `estimate()` 是唯一估算器：ASCII 约 `chars/4`，CJK 约 `chars/1`，与 provider 的精确计量并用（见 §8）。

### 5.3 携带事实（替代"重放 120 条旁白"）

被丢弃的前缀不直接消失，替换为**结构化摘要**（不调模型，确定性）：

```markdown
## 跨轮携带
- 上轮结论：<turn/end.text 首行，≤200 字>
- 未结事项：<pendingTodos ∪ pendingAgenda>
- 待审批：<open approvals 的动作摘要 + 数量>
- 已省略历史：seq 1000–12000，共 42 条消息 / 7 个工具调用
```

数据源全部是既有结构化事实，不从散文里重放。`carry_facts=false` 时退化为一行省略标记（仍显式）。

### 5.4 模式选择

| 模式 | 条件 | 行为 |
|---|---|---|
| `Full` | `projected ≤ threshold` | 全部保留，不剪枝 |
| `Retained` | `projected > threshold` | 按 §5.2 保留 + §5.3 携带事实 + §7 剪枝 |
| `OverflowRecovery` | 收到 `context_too_large`（本地预检，`ContextTooLarge`）或 provider 侧 context-limit 400 | 一次最大收缩重试（`retain` 折半），不做第二次 |

说明：本地预检只在 `require_context_budget=true` 时触发（当前默认关闭）。P0 不改这个默认值；provider 侧 context-limit 的分类是适配层新增工作（现无 `CONTEXT_WINDOW_EXCEEDED` 归一化），在 P2 一并补上，未分类前只做本地预检这一条路。

## 6. 预算与触发

```text
threshold = min(floor(W * threshold_ratio), W - O - headroom)
retain    = retain_tokens 或 floor((W - O) * retain_ratio)
```

- `W` 由配置提供（`[minimax] context_window`，环境变量 `TINYIOTHUB__MINIMAX__CONTEXT_WINDOW` 覆盖）；`O` 取路由 `max_tokens`，缺省用适配器默认值。**P0 阶段 `context_window` 可选**（只拒绝非法值，现有部署不受影响）；**P2 起 `context.enabled=true` 时必填**，缺失即启动失败——窗口猜错会让所有阈值失去意义。
- `context_window == 0`、`W - O - headroom <= 0`、`retain >= threshold` 都属于配置错误，启动期 fail fast 并指出字段名。
- `estimated` 只表示 token 计数走启发式估算（未走 provider tokenizer），不再表示"窗口未知"。
- 预算解析走既有 `BudgetSeam` 形态（`thing_agent/seams/budget.rs`），接入同一条预算链，不新建第二套。
- 预算与触发全部是纯函数，`crates/agent/src/context/budget.rs` 单测覆盖。

## 7. 工具结果剪枝（触发式）

只在 `Retained` / `OverflowRecovery` 下执行；`Full` 模式**不动**，避免正常会话行为漂移。

```text
if result_text.chars() > prune_threshold {
    result_text = head(prune_head)
                + "\n\n[... tool result middle pruned: N 字符 ...]\n\n"
                + tail(prune_tail)
}
```

- 默认 `8192 / 4096 / 1024`（Unicode code point 计量，不切 surrogate pair）。
- 裁剪对象是**投影**；`session_events.tool/result` 原文（已有 64k 上限）不变，可回查。
- 裁剪按工具累积，plan 记录 `pruned.results` 与 `pruned.freedTokens`。

## 8. 计量（三视图）

现有 `turn/end.usage` 只有一个聚合值且恒为 0。改为三视图：

| 视图 | 含义 | 来源 |
|---|---|---|
| `billed` | provider 实际计费 | `usage` 事件（需开 `stream_options.include_usage`） |
| `projected` | 下次请求的预估压力 | 唯一估算器 + 信封各段 |
| `breakdown` | 构成（system / skills / brief / snapshot / history / toolResults） | 派生时逐段累计 |

```jsonc
// turn/end 新增（既有字段不变）
"context": {
  "mode": "retained",
  "budget": { "window": 0, "threshold": 0, "retain": 0, "outputReserve": 0, "headroom": 0 },
  "tokens":  { "system": 0, "skills": 0, "brief": 0, "snapshot": 0, "history": 0, "toolResults": 0 },
  "units":   { "total": 0, "retained": 0, "dropped": 0, "scanEvents": 0, "derivedMs": 0 },
  "pruned":  { "results": 0, "freedTokens": 0 },
  "droppedRange": [0, 0],
  "digest": "sha256:…",
  "estimated": true
}
```

- `digest` = 视图内容的 sha256，使"模型到底看到了什么"可审计、可做黄金测试。
- 不新增事件类型即可落地；`step` 侧复用既有 `usage { inputTokens, cachedInputTokens, outputTokens, costUsd }`，只让它变成真实数字。

## 9. 缓存契约

1. **单轮内前缀稳定**：同一 turn 的多次调用，preamble 必须字节一致；加测试断言每次 `assemble` 的 hash 相同。
2. **稳定性排序**：`Stable`（harness / assistant / workspace）在前，`PerTurn`（skills / brief / snapshot）居中，`Volatile`（日期 / channel media / 事件）在末尾。新增 section 必须声明 stability，顺序测试强制。
3. **每个改动声明 KV cache 影响**：派生视图、剪枝、checkpoint 各自的失效范围写进 PR 描述；`cachedInputTokens` 用于验证，不用于猜测。
4. 显式缓存断点（Anthropic 式 `cache_control`）留到 P5，按 provider 能力接入；MiniMax 走隐式前缀缓存，只观测不承诺。

## 10. 配置

```toml
[minimax]
context_window = 200000        # 模型上下文窗口；env 覆盖；为 0 启动失败；P2 起启用派生层时必填

[agent.context]
enabled = true                 # false = 回退到现 120/50 条 reseed
shadow = false                 # true = 只派生并记录，仍用 legacy reseed（P1 影子期）
mode = "auto"                  # auto | full
threshold_ratio = 0.8
retain_ratio = 0.16
retain_tokens = 0              # 0 = 用 ratio
headroom_tokens = 8192
tool_prune = true              # P4 开关；Full 模式不受影响
tool_prune_threshold_chars = 8192
tool_prune_head_chars = 4096
tool_prune_tail_chars = 1024
checkpoint_summary = false     # P5 开关：模型摘要 checkpoint
carry_facts = true
max_scan_events = 4000
```

每个开关都必须有读取点与至少一条测试：`enabled` / `shadow` / `tool_prune` / `checkpoint_summary` 是灰度用的四个，其余是参数。无读取点的字段不允许合入（对齐 §3「配置不留死项」）。

- 删除 `AgentSettings.max_messages_before_compact` / `enable_compaction`（当前无读取点），serde 别名映射到 `context.enabled` 一个版本后移除。
- 配置解析集中在 `crates/core/src/config.rs`，校验在启动期完成，错误信息指出字段名。

## 11. 失败模式与救援

| 失败 | 检测 | 处理 | 用户可见 |
|---|---|---|---|
| 窗口未配置（`context.enabled=true` 时） | 启动期校验（配置 + env） | fail fast，指出 `context_window`；P0 仅拒绝非法值 | 启动日志 |
| 扫描触顶 | `scanEvents == max` | 标 `scanTruncated`，不声称完整 | 携带事实里写"历史扫描受限" |
| 单元超预算 | `cost > retain` | 保留 + `oversizeUnit` | 时间线提示 |
| 派生失败 | 纯函数返回错误 | 回退 legacy reseed，发 `context/error` | 可见 |
| 上下文溢出 | `context_too_large` 或 provider 返回 context-limit 400 | 一次最大收缩重试 | 可见 |
| 摘要缺失（P4 未就绪） | 无 checkpoint | 用 §5.3 结构化携带 | 无感 |

## 12. 测试

| 层 | 用例 |
|---|---|
| 单元 | 配对/切点/去重/确定性（同输入同 digest）/CJK 估算单调 |
| 契约 | 视图 token ≤ retain + 单单元；绝不切断 tool pair；省略必有标记 |
| 配置 | `context_window` 缺失/为 0、`retain ≥ threshold`、`W−O−headroom ≤ 0` → 启动失败并指出字段 |
| 黄金 | 200 条事件 fixture → digest + 各段 token 快照 |
| 集成 | 33k 事件会话派生 < 50 ms；`scanEvents` 有界 |
| 回归 | 工具调用/轮、同轮重复率、轮次完成率（基线 31.1 / 1158 / 98.5%） |
| eval | `runtime_eval` 不变；`evals/scenarios.json` 新增 `context_budget` 场景 |

## 13. 灰度与回滚

| 阶段 | 内容 | 开关 | 回滚 |
|---|---|---|---|
| P0 | `include_usage` + 三视图 + `turn/end.context`（仅观测） | 无 | 纯增量 |
| P1 | 影子派生：算视图、只记录 token 与 digest，仍用 legacy reseed | `shadow=true`（`enabled` 仍 false） | `shadow=false` |
| P2 | 唤醒路径启用派生视图 | `enabled=true`、`shadow=false` | `enabled=false` |
| P3 | 聊天路径启用 | 同上 | `enabled=false` |
| P4 | 工具结果剪枝 | `tool_prune=true` | `tool_prune=false` |
| P5 | checkpoint 摘要（`context/checkpoint` 事件，时间线可见） | `checkpoint_summary=true` | `checkpoint_summary=false` |
| P6 | 显式缓存断点 | 按 provider | 关 flag |

P1 影子运行至少 48 小时，对比 legacy 与派生的 token 分布，再翻 P2。

## 14. 风险与取舍

| 风险 | 影响 | 缓解 |
|---|---|---|
| 丢连续导致重复劳动 | 工具调用/轮上升 | 以重复率与完成率为回归门禁，任何一项变差即回退 |
| 扫描成本 | 每次请求 O(tail) | 有界窗口 + 预算满足即停 + `derivedMs` 指标 |
| 估算偏差（CJK/JSON） | 预算误判 | 单一估算器 + `estimated` 标记 + provider 精确计量校准 |
| 摘要质量（P5） | 上下文失真 | 结构化携带先行；摘要只作为补充，不替换事实 |
| D10 冲突 | 违反"无隐藏截断" | 每次省略都在 plan 与时间线显式出现 |

与 DSH 的取舍：DSH 用 surface/replace 事务换取增量与可回放；我们选无状态派生，换来无锁、无崩溃恢复，代价是每次请求重算尾部。**这是有意的取舍，不是能力缺口**，bounded scan 是它的护栏。

## 15. 明确不做

- 不引入 DSH 的 `compaction/start|end` 括号、surface 替换、shadow price。
- 不做 model-facing 压缩工具（DSH 也未做）。
- 不做向量召回式记忆挤出历史。
- 不在派生视图里回放 tool call 结构（`ChatMessage` 只承载文本；扩展 port 属于后续独立议题）。
- 不引入新依赖做精确分词（复用既有 `tokenize_url`，缺失时用估算）。

## 16. 开放决策

1. **聊天路径的数据源**：保留 `chat_messages`（无工具对）还是在 P3 统一到 `session_events`。建议先保留，P3 后评估。
2. **摘要模型**（P5）：同路由模型（缓存友好）还是更便宜的小模型。建议同路由。
3. **`oversizeUnit` 的最终行为**：显式失败还是允许超预算发送。建议显式失败，符合 D10。

> D3 已关闭"窗口从哪来"：由 `[minimax] context_window` 提供。部署时需要填真实值，但那属于运维配置，不再是设计待决项。
