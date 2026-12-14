# Harness 计划单一事实源设计（借鉴 DSH）

- 日期：2026-12-14
- 状态：待确认
- 关系：接续 `2026-12-12-harness-intelligence-design.md` 的 H2（循环纪律）；修的是"harness 逻辑不完整"的结构问题
- 参考：DSH（DeepSeek Harness）已安装版本 `docs/architecture.md`、`docs/subsystems/plan.md`、`docs/subsystems/compaction.md`、`docs/subsystems/skills.md`

## 1. 问题

本周六次修复都指向同一个缺口：**本轮计划没有对象**。它散在四处——`TURN_BRIEF.md`（Markdown）、runner 的局部 `agenda`、内存里的 `TodoStore`、内存里的 `SkillSequencer`，`turn/end` 再从其中两处现场推算结果。后果：

- 计划不持久化，崩溃或下一轮就丢；05:40 partial 后 06:22 又从全 pending 重新开始，没有续跑。
- 完成有两条路径（`complete_skill` 与 todo 全完成自动结算），加上 `turn/end` 的第三次推算，三处随时对不上。
- 模型可以改计划（替换 5 项 todo 为 3 项），harness 只能事后补检查（顺序、证据、技能门）。
- 同一个 `TURN_BRIEF.md` 同时服务定时巡检、事件唤醒、聊天展示，规则却各不相同。

## 2. 从 DSH 借鉴什么

DSH 的装配方式（Cordis 插件、profile/bundle）我们不照搬——TinyIoTHub 是 relay 范式，行为在 `apps/cloud`。值得借的是四条约束：

| DSH 的做法 | 出处 | 我们怎么用 |
|---|---|---|
| **日志是事实，视图是投影**：会话日志 append-only，`deriveMessages()` 从日志派生模型历史；"model-visible means logged" | `docs/architecture.md` §Session log | 计划状态全部落 `session_events`；UI 计划面板、续跑、轮次结果都从日志 fold，不在内存里各存一份 |
| **生命周期钩子**：`agent/pre-step`、`tools/pre-execute`、`tools/post-execute`、`agent/turn-stopping` 是瀑布/串行扩展点，拦截逻辑挂在钩子上，不包工具 | `docs/architecture.md` §Turn flow | 计划转移（开始/结算/顺序/证据）做成 `tools/pre-execute` 式的统一入口，替代本周的 `SkillGateTool`、顺序检查、证据检查、自动结算补丁 |
| **渐进披露**：`exit_plan_mode` 从首次选中 plan 状态的那一步起才加入工具声明，之后只变提示 | `docs/subsystems/plan.md` §The exit tool | 每个技能正文声明它需要哪些工具（frontmatter `tools:`）；模型只看到当前技能的工具 + harness 工具。工具 schema 从 5260 tokens 降到按技能最小集 |
| **计划模式是已记录状态、软引导**：`plan/mode` 是日志事件，可恢复、不改变审批与沙箱 | `docs/subsystems/plan.md` §Logged state | 我们借"已记录、可恢复"；**不借"软"**——物理运维的自主任必须硬约束（见 §5） |

DSH 的强项与边界（决定我们怎么"好用 100 倍"）：

- DSH 的 plan mode 是交互式的、软引导的；它假设人在旁边看计划。
- DSH 的会话日志是开发者的轨迹；没有"物理动作必须被验证"这一层。
- 我们的场景是 24/7 自主运维：无人值守、物理副作用、必须向人证明做没做、是否有证据、是否要升级。这三件事 DSH 不要求，也做不到。

## 3. 目标模型

一个 `Plan`，一个转移函数，一个完成函数。

```rust
pub struct Plan {
    pub plan_id: String,
    pub kind: PlanKind,              // Scheduled | Event | Manual
    pub source: String,              // turn brief / event summary 的摘要
    pub items: Vec<PlanItem>,        // 唯一事实
}

pub struct PlanItem {
    pub id: String,                  // 技能名，或事件的 item id
    pub title: String,
    pub status: PlanItemStatus,      // Pending | InProgress | Completed | Skipped | Blocked
    pub evidence: Vec<String>,       // tool/result 的 event_id，或设备回读证据
    pub summary: String,
}
```

**落日志**（新增事件，不改既有 payload 语义）：

| 事件 | 时机 | 说明 |
|---|---|---|
| `plan/set` | 轮次开始 | 由模板生成：定时=工作区 brief 的技能、事件=事件 brief、聊天=不生成 |
| `plan/item` | 状态转移 | `{planId, itemId, status, evidence, summary}`；每次转移一条，日志可回放 |
| `plan/end` | 轮次收尾 | `{planId, outcome, pending[]}`；`outcome` 就是 `fold(plan)` |

`agenda/set` / `agenda/update` 退化为 `plan/*` 的投影（前端单源仍只认 `timeline-render.ts` 与 `global-hud.ts`，不新增 allowlist；旧事件在过渡期由 projection 读时翻译）。

**一个转移函数**：技能加载、完成、跳过、证据校验都走同一个校验器；模型调 `get_skill` / `complete_skill` / `todo_write` 都是**请求**：

- `get_skill(x)` → 只能开始 `Pending` 且顺序允许的 item；否则返回指引（成功状态，不是错误）。
- `complete_skill(completed)` → 该 item 必须有 ≥1 条工具证据；否则只能 `skipped` / `blocked` 并写原因。
- `todo_write` → 只是视图（模型自用），**永远不改计划**；计划面板只读 `fold(plan)`。

**一个完成函数**：`fold(plan) -> Outcome`。全部 `Completed/Skipped/Blocked` → `completed`；任一项 `Pending/InProgress` → `partial`，并带 `pending[]`。轮次结果、UI 计划面板、下一轮续跑都调它，不再从 todos + agenda 各算一遍。

**续跑**：`partial` 时把 `plan` 留在会话里；下一次定时唤醒继承未完成的 item（从第一个 pending 继续），不重新从 brief 起 5 项。事件唤醒有自己的短计划，不碰这个未结计划（A 方案已确立的边界）。

**聊天**：无计划——没有顺序门、证据门、技能门；`/skill-name` 照旧。

## 4. 与本周补丁的关系

| 本周的补丁 | 在计划模型里的归宿 |
|---|---|
| `settle_started_agenda` 只结算 InProgress | 计划转移函数的一条规则（未开始不结算） |
| 事件唤醒自带 brief 与 agenda | `plan/set` 的模板选择（Event 模板） |
| 自动结算补发 `skill/completed` | 删除：结算只有 `complete_skill` 一条路，计划转移发事件 |
| 顺序强制 / 拒绝提示 | 转移函数的顺序校验（只对唤醒轮） |
| `complete_skill` 证据门 | 转移函数的证据校验 |
| `SkillGateTool` 技能门 | 改为转移函数的"工作类工具要求当前 item 为 InProgress"；工具包层退回纯权限/审批 |

实施完成后，`SkillSequencer` 的内存 `TurnSkills` 与 `TodoStore` 的计划权威都删除；todo 保留为模型自用的视图。

## 5. 凭什么比 DSH 好用 100 倍

DSH 是开发者会话级 harness；我们做的是运维大脑。可量化的差异：

| 维度 | DSH 的现状 | 我们的目标 |
|---|---|---|
| 计划可靠性 | 软引导，人可以随时改 | 计划即事实，未完成项必然 `partial` 并续跑；**0 假完成** |
| 动作证明 | 工具执行 + 沙箱 + 审批 | 每个物理动作绑定：计划 item ↔ 审批 ↔ Effect ↔ 设备回读证据；审计账本可回放 |
| 无人值守 | 会话驱动，用户在场 | 定时/事件唤醒、续跑、升级到人；无人值守也能收敛 |
| 上下文成本 | 全量工具声明 | 技能声明工具 → 只给当前技能的最小工具集；目标工具 schema ≤1.5k tokens |
| 可解释 | 会话日志 | 计划 + 证据 + 审计三视图合一，任何结论能指回"哪次工具结果" |

"100 倍"不是功能数，而是这五个指标：假完成 0、未完成必续跑、物理动作必验证、上下文按需、结论必有证据。这五条 DSH 的通用编码场景不要求，我们是产品必须做到。

## 6. 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | `plan/*` 事件 + `fold`；旧 `agenda/*` 读时翻译；不改行为 | 同一轮的事件流能投影出完全相同的计划面板；回放一致 |
| P1 | 计划作为唯一写入者：技能顺序/证据/完成走转移函数；删 `SkillSequencer` 内存状态与自动结算补丁 | `complete_skill` 无证据必拒；乱序必拒；无假完成 |
| P2 | 续跑：会话保留未结计划，定时唤醒从第一个 pending 继续 | 强制 partial 后下一轮继续，不重做已完成项 |
| P3 | 技能声明工具 + 渐进披露：`skill.tools` 进入工具准入 | 当前技能工具集 ≤ 1.5k tokens，工具名仍在 catalog 规范内 |
| P4 | 证据链：item 的 evidence 指向 tool/result event_id，物理动作绑定回读 | 每条 Completed 的 item 至少一条证据；写动作绑定 Effect/审批 |

先做 P0：它只加事件与投影，不改行为，可以在真实轮次上对比新旧投影，风险最低。P1 才切换写路径。

## 7. 约束

- 单循环（`SessionRunner`）不变；计划是循环的输入/输出，不是第二个执行器。
- 安全不搬家：policy / approval / Effect / 未知对账仍在工具层；计划模型只决定"该做什么、做完没"。
- 两个账本不变：`session_events` 是 UI 唯一时间线；`hub_ledger` 不喂 UI。
- 工具名与 `viewKey` 不变；技能声明工具只缩小"本轮可见集"，不新增别名。
- 不新增前端 allowlist；计划面板继续由 `timeline-render.ts` / `global-hud.ts` 单源渲染。
- AGENTS 不变量优先于本设计；冲突时以 AGENTS 为准。

## 8. 留给执行者的决定

- `plan/*` 事件字段的最终命名（`planId` 与既有 `turnId` 的关系）。
- 技能 frontmatter `tools:` 的缺省语义：缺省 = 全部工具，还是缺省 = 仅 harness 工具？（建议：缺省全部，沿用今天行为；声明后收紧。）
- 续跑时旧 `pending` 的理由文本如何展示（沿用 `pendingAgenda` 还是新字段）。
- 旧 `agenda/*` 事件的弃用时间点：需要覆盖前端的 `skill`/计划渲染测试。
