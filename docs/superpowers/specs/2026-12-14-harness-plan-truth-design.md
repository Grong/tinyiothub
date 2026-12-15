# Harness 计划单一事实源设计（v2，按评审修改）

- 日期：2026-12-14（v2：2026-12-15）
- 状态：待确认（v2）
- 关系：接续 `2026-12-12-harness-intelligence-design.md` 的 H2；修的是"harness 逻辑不完整"的结构问题
- 参考：DSH `docs/architecture.md`、`docs/subsystems/plan.md`、`docs/subsystems/compaction.md`、`docs/subsystems/skills.md`、`docs/subsystems/session-projection.md`

## 0. 评审修订记录

v1 评审的七条全部采纳，本版逐条落到章节：

| 评审意见 | v2 处理 |
|---|---|
| 先证明现有事件不够，不要加第二套词表 | §3.0 投影优先；§3.3 已有事件到 Plan 的映射；新事件只在折叠表达不了时加，且一次性替换（§3.9 切流） |
| 缺状态机、不变量、取消/崩溃语义 | §3.4 转移表与不变量；§3.5 并发、持久化、崩溃恢复 |
| "证据"是模型自证 | §3.6 类型化证据，由 runner 产出；证据契约进 P1（不再留到 P4） |
| 并发与持久化语义缺失 | §3.5 所有权、串行化、先落盘再生效 |
| 续跑语义没定 | §3.7 brief/skill 版本校验、superseded、证据时效 |
| 迁移与删除太激进 | §3.9 shadow 双跑、差异报告、回滚、删除期限；复用 session projection 注册（version/cursor） |
| 类型归属与测试策略缺席 | §3.2 模块归属；§3.10 测试策略（性质测试、历史回放、投影等价、迁移测试） |
| "100x" 是叙事不是验收 | §4 指标与基线（用技能门之后的数据当基线：0/52，不是 12/97） |

## 1. 问题与证据

本周六次修复都指向同一个缺口：**本轮计划没有对象**。它散在四处——`TURN_BRIEF.md`（Markdown）、runner 的局部 `agenda`、内存 `TodoStore`、内存 `SkillSequencer`；`turn/end` 再从其中两处现场推算结果。

真实数据（`data/agents/ws-default-001/harness/harness.db`，12-01 起，有 agenda 且 `completed` 的轮次）：

| 阶段 | completed 轮 | 结算数 < agenda 项 | 0 技能加载 |
|---|---|---|---|
| 技能门之前 | 97 | 12 | 6 |
| 技能门之后（12-14 06:30 起） | 52 | **0** | 0 |

**基线以技能门之后为准。** 假完成已被增量守卫压到 0；本设计要证明的增量是：续跑、证据可追溯、工具成本——不是"假完成"这个已经被压住的问题。

仍然成立、且门槛无法覆盖的缺口：

- 计划不持久化：崩溃或下一轮就丢；05:40 partial 后 06:22 又从全 pending 重新开始，没有续跑。
- 完成有两条路径（`complete_skill` 与 todo 全完成自动结算）+ `turn/end` 第三次推算，三处随时对不上。
- 模型可以改计划（替换 5 项 todo 为 3 项），harness 只能事后补检查。
- `TURN_BRIEF.md` 同时服务定时、事件、聊天展示，规则不同但同源。

## 2. 从 DSH 借鉴什么

| DSH 的做法 | 出处 | 我们怎么用 |
|---|---|---|
| 日志是事实，视图是投影；`deriveMessages()` 从日志派生；model-visible means logged | `architecture.md` §Session log | 计划从已提交事件 fold；UI 计划面板、续跑、轮次结果调同一个 fold |
| **投影注册**：`ctx.sessionProjections` 注册单元 fold 已提交事件，载体读 `snapshot()` | `architecture.md` §Projection seam、`session-projection.md` | Plan 作为注册的 projection（带 version/cursor），写进既有 `session_projection_snapshots`，不新造读路径 |
| 生命周期钩子：`agent/pre-step`、`tools/pre-execute`、`tools/post-execute`、`agent/turn-stopping` | `architecture.md` §Turn flow | 计划转移做成 `tools/pre-execute` 式统一入口，替代 `SkillGateTool`、顺序/证据检查、自动结算补丁 |
| 渐进披露：`exit_plan_mode` 从首次选中 plan 状态的那一步起加入工具声明 | `plan.md` §The exit tool | 技能声明所需工具（frontmatter `tools:`），当前技能最小工具集（P3） |
| 计划状态已记录、可恢复；崩溃用 start/end 锁事件变成可检测孤儿 | `plan.md` §Logged state、`compaction.md` §compaction/* events | 借"已记录、可恢复"和"锁事件"；不借"软引导"——物理运维的自主执行必须硬约束 |

DSH 不覆盖、我们必须自己定的：物理动作的证明（计划条目 ↔ 审批 ↔ Effect ↔ 回读证据）、无人值守下的续跑与升级。

## 3. 设计

### 3.0 原则

1. **投影优先**：Plan 首先是对已提交事件（`agenda/*`、`skill/*`、`tool/*`、`todo/*`、`turn/*`）的纯 fold，不新增词表。只有 fold 表达不了的事实才加事件/字段，并且一次性替换旧事件，不做长期双轨。
2. **先落盘，再生效**：计划转移只在事件 append 被确认后生效；任何内存态都不是权威。
3. **一个写入者**：计划由 harness 改；模型的动作（`get_skill` / `complete_skill` / `todo_write`）是请求，经校验后由转移函数执行。
4. **证据由 harness 产出**：模型不能自证。
5. **聊天无计划**：没有顺序门、证据门、技能门；`/skill-name` 照旧。

### 3.1 Plan 值对象

```rust
pub struct Plan { pub plan_id: String, pub kind: PlanKind, pub template: PlanTemplate,
                  pub items: Vec<PlanItem>, pub open_turn: Option<String> }
pub enum PlanKind { Scheduled, Event, Manual }
pub struct PlanTemplate { pub brief_hash: String, pub skill_versions: Vec<(String, String)> }
pub struct PlanItem { pub id: String, pub title: String, pub status: PlanStatus, pub evidence: Vec<Evidence>, pub summary: String }
pub enum PlanStatus { Pending, InProgress, Completed, Skipped, Blocked }
```

模板生成：定时 = 工作区 brief 的技能顺序；事件 = 事件 brief；聊天 = 不生成计划。计划不出现在聊天会话。

### 3.2 模块归属（按 AGENTS）

| 内容 | 位置 | 约束 |
|---|---|---|
| `Plan`/`PlanItem`/`PlanStatus`、纯 `fold`、转移校验 | `crates/agent/src/harness/plan.rs` | 纯值、纯函数，无 I/O、无 DB、无 axum |
| 事件形状、projection 注册、写入路径 | `apps/cloud/src/domains/agent/session/plan.rs` | 经 `Db` 门面写；不直接 SQL |
| 读取投影给前端 | 既有 session projection 机制（`session_projection_snapshots`） | 带 version/cursor；不新建读路径 |
| 证据类型 | `crates/agent/src/harness/plan.rs` | 与 `port::tool::ToolResult` 的类型对齐，不重复造 |

### 3.3 现有事件到 Plan 的映射（P0 的全部输入）

| 已提交事件 | fold 结果 |
|---|---|
| `agenda/set` | `Plan::new(kind, template)`，item 顺序 = 事件顺序 |
| `get_skill` 成功 / `skill/loaded` | 对应 item → `InProgress`；记录 item 开始时间 |
| `skill/completed` | 对应 item → `Completed` / `Skipped` / `Blocked`（来自事件 status） |
| `tool/call` + `tool/result`（非 harness 工具、成功） | 记为当前 `InProgress` item 的证据（类型见 §3.6） |
| `todo/write` | 只更新模型视图，**不改 Plan** |
| `turn/end` | 计算 `fold(plan)`，与 payload 的 `outcome`/`pendingAgenda` 对账（差异进回放报告） |
| `turn/start`、`turn/cancel`、失败 | Plan 生命周期：开始归属、关闭或保持打开（§3.5） |

`agenda/update` 保留为历史兼容输入：fold 必须能重放它；新轮次由计划转移写出同样的状态，但仅由转移函数产生（一个写入者）。

### 3.4 状态机（权威表）

状态：`Pending → InProgress → {Completed | Skipped | Blocked}`；计划级：`Open → Closed(completed | partial | cancelled | failed)`。

| 转移 | 触发（请求） | Guard | 副作用 |
|---|---|---|---|
| Pending → InProgress | `get_skill(x)` | x 是第一个 pending（唤醒轮，按顺序）；或 x 不在 agenda（ad-hoc）；聊天无计划 | 写 `skill/loaded`，item 开始时间 |
| InProgress → Completed | `complete_skill(completed)` | 自 item 开始后 ≥1 条类型化成功证据；且当前轮持有计划 | 写 `skill/completed`；同时关闭证据门 |
| InProgress → Skipped | `complete_skill(skipped)` | `summary` 非空 | 写 `skill/completed` |
| InProgress → Blocked | `complete_skill(blocked)` | `summary` 非空 | 写 `skill/completed` |
| Pending → Completed/Skipped/Blocked | — | **禁止**（除非由 harness 显式作废，见 §3.7） | — |
| Plan Open → Closed(completed) | 所有 item 终态 | `fold` | `turn/end` outcome=completed |
| Plan Open → Closed(partial) | 轮次结束仍有非终态 | `fold` | `turn/end` outcome=partial + pending |
| Plan Open → Closed(cancelled/failed) | 取消 / provider 失败 | 记录原因 | 保留未结 item，供续跑（§3.7） |

不变量（全部进性质测试）：

- 任一 Plan 同时至多一个 `InProgress`。
- `Completed` 必有 ≥1 条在本 item 开始之后的 harness 证据。
- 未开始的 item 不会被自动结算（`Pending` 不因 todo 全完成而变 `Completed`）。
- Plan 只关闭一次；关闭后不再有 item 转移。
- `fold` 是确定性的、幂等的、与重放顺序一致。

### 3.5 并发、持久化、崩溃

- **所有权**：计划归属创建它的会话轮次（`open_turn`）。会话轮次串行化沿用现有 session 请求锁；**P0 先核实该锁确实保证同会话轮次不并发**（现有 `runner`/`wake` 的既有约束），若不能保证，P1 前必须先补 session 级互斥。
- **事件唤醒**：有自己的短计划（`kind=Event`），同一会话最多一个 `open` 计划：事件轮次不接管已打开的定时计划；它要么等定时计划关闭，要么在会话空闲时运行。该规则需要在 P1 明确（现在按"事件唤醒不碰未结计划"）。
- **先落盘**：转移函数先 `append_session_event`，确认后改内存投影；append 失败则该转移不成立（与 DSH 的"durably committed then surface"一致）。
- **崩溃恢复**：不靠内存追状态。重启后从日志 fold 出开着的 Plan；`open_turn` 对应的轮次若已不在 running（`session_turns` 状态可查），把 `InProgress` 且未结算的 item 视为"本轮中断"：不标记完成，保持未结，下一次定时唤醒续跑（§3.7）。可选：写一条 `plan/recovered`（或复用 turn/end）记录这次恢复，供审计。
- **孤儿锁**：如引入 `plan/claim` / `plan/close` 这类锁事件，参照 DSH compaction：start 在操作前、end 在完成后，崩溃留下 unmatched start 即可检测。

### 3.6 证据模型（P1，不再放 P4）

```rust
pub struct Evidence { pub event_id: String, pub kind: EvidenceKind,   // Read | Write | Verify
                      pub tool: String, pub thing_id: Option<String>,
                      pub effect_id: Option<String>, pub approval_id: Option<String>,
                      pub at: String }
```

- 由 runner 在记录 `tool/result` 时产出并附到当前 `InProgress` item；**模型不能传入**。
- 计数口径：只算非 harness 工具（排除 `get_skill` / `complete_skill` / `todo_write` / `ask_user`）的成功结果；失败结果不算。
- 写动作：`Completed` 需要 `Verify`（设备回读）证据；只有 `Write` 没有回读时，item 不能算完成（沿用"每个设备动作被回读验证"的不变量）。
- 证据时效：必须晚于本 item 的开始时间；续跑时上一个轮次的证据保留，但设备读数的时效性在 P2 另定（不冒充当前值）。
- `Skipped` / `Blocked` 不需要证据，但原因必须非空并展示在 UI。

### 3.7 续跑与计划生命周期

- Plan 记录 `template.brief_hash` 与各技能版本。下一个定时唤醒：
  - 存在 `open` 且未关闭的定时 Plan，且 `brief_hash` 与当前工作区 brief 一致、pending item 的技能版本未变 → **续跑**：保留 done 的 item 与证据，从第一个 `Pending`/`InProgress` 继续。
  - brief 或技能变了 → 旧 Plan 以 `superseded`（带原因）关闭，按当前 brief 新建 Plan。
  - 事件唤醒不续跑定时 Plan；自己的 Plan 在该轮内关闭（或按 §3.5 规则处理）。
- 续跑不重做已完成的 item；`InProgress` 被中断的 item 在续跑时重新开始，不保留"半完成"的证据去计数。
- 关闭后 Plan 保留在日志里用于回查；UI 显示的是当前计划，不堆积旧计划。

### 3.8 工具准入与渐进披露（P3）

- 技能 frontmatter 增加 `tools:`（工具规范名列表）；缺省 = 全部可见工具（保持今天行为）。
- 模型可见集 = 当前技能声明的工具 + harness 工具（`get_skill` / `complete_skill` / `todo_write` / `ask_user` / `spawn_subagent`）；ad-hoc 技能未声明时仍是全量。
- 工具名必须属于 `tools::catalog::TOOL_CATALOG`；未知名字在技能加载时报错，不静默忽略。
- 准入只缩小可见集，不改安全边界；写工具仍走权限/审批/Effect。
- 验收：当前技能工具集 ≤1.5k tokens（现在 5.3k）。

### 3.9 切流与清理

- **P0（只读）**：注册 `plan` projection（version/cursor），从现有事件 fold；不改写路径、不改 UI 行为，只产出回放报告。
- **P1（写入者切换）**：runner 以 `fold(plan)` 为唯一权威；技能/证据/顺序经转移函数（`tools/pre-execute` 式统一入口）；自动结算和 `SkillGateTool` 删除。切换前 shadow 双跑至少 40 轮，差异报告为 0 才切；保留一个配置开关作为回滚路径，**两周内删除开关**。
- 旧 `agenda/*` 只作为历史输入；新轮次由转移函数写事件。若折叠表达不了某个必要事实（例如类型化证据），新增字段/事件必须一次性替换，且给出迁移测试。
- 删除项：`SkillSequencer` 的内存 `TurnSkills`、todo 自动结算、`SkillGateTool`、相关前端 allowlist（如有）。删除前跑投影等价测试。
- 复用 `session_projection_snapshots` 的 version/cursor；不新造读路径。

### 3.10 测试策略

- **性质测试**（`crates/agent` 纯函数）：`fold` 确定性、幂等、与合法转移序列一致；不变量（§3.4）随机序列 fuzz。
- **历史回放**：取真实 DB 最近 ≥100 轮，fold 出 outcome/pending，与已记录的 `turn/end` 对账；差异必须解释（这会抓到 12/97 那类假完成）。回放作为 CI 外的报告脚本，不进 DB 写路径。
- **投影等价**：同一历史事件流，新旧投影的计划面板输出一致（P1 前必须绿）。
- **迁移/续跑**：brief hash 变化、技能版本变化、崩溃中断、两个轮次并发、事件中断定时计划。
- **端到端**：定时轮 5/5、事件轮 2/2、跳过必须有原因、乱序被拒、无证据被拒、续跑不重做。
- 现有测试：`session::tool_guard`、`tool::*`、`session::wake`、`session::runner` 作为回归门槛保留。

## 4. 指标与基线（替代“100x”叙事）

| 指标 | 基线（技能门后） | 目标 |
|---|---|---|
| 假完成率（completed 轮中未结算 item 占比） | 0/52 | 保持 0 |
| 续跑成功率（可续跑的 partial 中正确从 pending 继续） | 未测量 | 100%（P2） |
| 证据覆盖（Completed item 至少一条类型化证据） | 未测量（当前只有说明文字） | 100%（P1） |
| 当前技能工具 schema tokens | 5263（全量） | ≤1500（P3） |
| 全跳过的轮次占比 | 未测量 | 告警阈值 + 人工升级 |

## 5. 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 只读 Plan projection + 历史回放 + 状态机测试 | 回放 ≥100 轮差异可解释；不变量测试绿 |
| P1 | 转移函数成为唯一写入者；类型化证据；删除自动结算与技能门 | 无证据/乱序必拒；shadow 差异 0 后切 |
| P2 | 续跑（brief/skill 版本校验、crash 恢复） | partial 后续跑，不重做已完成项 |
| P3 | 技能 `tools:` + 渐进披露 | 当前技能工具集 ≤1.5k tokens |
| P4 | 证据 ↔ Effect/审批绑定与回读（若 P1 未覆盖） | 写动作完成必须有回读证据 |

## 6. 约束

- 单循环（`SessionRunner`）不变；计划是循环的输入/输出，不是第二个执行器。
- 安全不搬家：policy / approval / Effect / 未知对账仍在工具层；计划只决定"该做什么、做完没"。
- 两个账本不变：`session_events` 是 UI 唯一时间线；`hub_ledger` 不喂 UI。
- 工具名与 `viewKey` 不变；技能声明工具只缩小本轮可见集。
- 不新增前端 allowlist；计划面板继续由 `timeline-render.ts` / `global-hud.ts` 单源渲染。
- AGENTS 不变量优先于本设计。

## 7. 留给执行者的决定

- 现有 session 请求锁是否足以保证同会话轮次不并发（P0 核实；不足则 P1 前补）。
- 类型化证据的产生点放在 runner 的 tool/result 处理处还是工具层（倾向前者，模型不可见）。
- `superseded` 的呈现方式（UI 里旧计划是否展示一行"已作废"）。
- `tools:` 缺省全量还是仅 harness（建议全量，沿用今天行为）。
- 事件唤醒与未结定时计划重叠时的确切调度规则（P1 定）。
