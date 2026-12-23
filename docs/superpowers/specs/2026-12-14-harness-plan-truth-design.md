# Harness 工作计划模型设计（v3，对标 DSH 的工作模型）

- 日期：2026-12-14（v3：2026-12-15）
- 状态：待确认（v3）
- 关系：接续 `2026-12-12-harness-intelligence-design.md` 的 H2；修"harness 逻辑不完整"的结构问题
- 参考：DSH 已安装版本 `docs/architecture.md`、`docs/subsystems/goal.md`、`docs/subsystems/plan.md`、`docs/subsystems/session-projection.md`、`docs/subsystems/compaction.md`、`docs/subsystems/skills.md`

## 0. v3 相对 v2 的变化

v2 回答的是"计划怎么落地和校验"；v3 回答的是"**计划是什么、它和轮次/输入/模型可见面/视图分别是什么关系**"。五个结构性补充：

| 变化 | 来自 DSH | 解决的问题 |
|---|---|---|
| 计划变成 **Goal 型持久对象**：phase + revision（CAS）+ rounds 上限 + 结构化 block reason；过程激活与持久阶段分离 | `goal.md` | 续跑、放弃、人工升级、防无限重试；并发写入用 revision 判定，不靠"假设串行" |
| **一个 inbox + claim**：唤醒/命令是输入，轮次认领输入；计划续跑是一次"续跑轮" | `architecture.md` §Turn flow、§Inbox | 事件唤醒与未结计划的竞态；输入排队与合并；谁在什么时候推进计划 |
| **投影单元**：纯同步 fold，框架驱动；客户端只收成品、不自己 fold；状态是 plain JSON、可校验、带 cursor/version | `session-projection.md` | UI/续跑/轮次结果统一数据源；不再各自在内存里算 |
| **模型可见面（surface）是投影**：计划如何给模型看、何时更新、前缀稳定、每次变化可回放 | `architecture.md` §Session log、`compaction.md` | 计划中途变化导致前缀缓存失效；模型看到的计划与日志不一致 |
| **事件目录 + 版本迁移**：事件有 schema 版本，读时迁移，永不改写已存 payload/digest | DSH 会话格式迁移 | 计划事件将来改字段不破坏回放与审计 |

v2 的七条修订（投影优先、状态机、证据、并发、续跑、迁移、归属与测试）全部保留，§1–§3.12 是它们的加强版。

## 0.1 P0 执行结果（2026-12-15）

P0 落地方式的重用决定：项目已有 `TurnProjection`（`crates/agent/src/harness/turn_projection.rs`）+ `session_projection_snapshots`（`apps/cloud/.../session/projection.rs`，version 2、cursor）——它已经是"纯同步 fold + 缓存 + version"的投影机制。P0 **扩展它**，不新建第二个 `plan` 单元：新增 `skill/loaded`、`skill/completed`、`tool/result` 的 fold 与 `ProjectedEvidence`/`item_started`（serde default，旧快照可读）。设计 §3.13 的 `harness/plan.rs` 是 P1 的转移函数目标。

回放命令（手动、不进 CI）：

```sh
TINYIOTHUB_PLAN_REPLAY_DB=data/agents/ws-default-001/harness/harness.db   TINYIOTHUB_PLAN_REPLAY_TURNS=200   cargo test -p tinyiothub-cloud --test plan_replay -- --ignored --nocapture
```

结果（最近 200 轮，200/200 带 agenda）：

| 指标 | 结果 |
|---|---|
| turn/end outcome 与 agenda-only fold 不一致 | 5 轮（recorded=partial，computed=completed，pending=[]） |
| pendingAgenda 不一致 | **0** |
| 已完成 item 总数 | 601（技能门后 586） |
| Completed 但无证据（item 开始后无成功工具结果） | 95（技能门后 94） |
| 自动结算的 `skill/completed` | 156 |

解读：

- **词表兼容**：pendingAgenda 0 差异，fold 能重放现有计划投影。
- **5 轮 outcome 差异全部可解释**：`recorded=partial` 但 agenda 全终态；这些轮的 `pendingTodos` 非空（例 `["告警管理","故障诊断"]`）。旧 outcome 同时看 todos，计划模型只看 agenda——这正是要确认的行为变更。
- **证据门被绕过**：技能门后 94/586 条 Completed 没有任何工具证据，同期有 156 条 runner 的 todo 自动结算事件。证据门只装在 `complete_skill`，自动结算路径没有证据检查。P1 必须让**所有**完成路径（包括自动结算）受证据约束，否则"完成"仍可无证据。
- 结论：P0 通过（词表兼容、差异可解释）；P1 的两项硬要求：终态只由转移函数产生（自动结算并入证据规则）、outcome 只由 agenda fold 决定（todos 只作模型视图）。

## 0.2 P1 执行结果（2026-12-15）

- **单一写入者**：runner 不再自己维护/修改 agenda；`agenda/update` 由 `SkillState::agenda()` 派生，在 `get_skill` / `complete_skill` 的 tool result 后统一发出；`turn/end` 的 outcome、pendingAgenda、`TurnCounts.partial` 只看计划。
- **删除自动完成**：todo 全完成的自动结算、final answer 的兜底结算都删除。完成只剩 `complete_skill`（带证据门）。`settle_started_agenda`、`todo_result_all_completed`、`agenda_key` 随之删除。
- **todos 回到视图**：`pendingTodos` 仍在 payload，但不再影响 outcome / incomplete / WakeOutcome；`WakeRunner` 的 `partial` 改从 `TurnCounts.partial`（计划 fold）来，不再读 TodoStore。
- **保留**：`SkillGateTool` 仍是"加载第一个技能前禁止工作工具"的守卫（读同一计划状态）；`SkillState` 类型保留，它现在就是计划的持有者——内存里不再有第二份 agenda。
- 测试：runner 11、skill_state 10、wake 41、tool 96、agent 150 全绿；实时验证（04:25 事件唤醒）2/2 完成、无 auto 结算、`pendingAgenda=[]`。
- 未做（按计划留到 P4）：写动作的 Verify（回读）证据；证据门目前只要求 ≥1 条成功工具结果。

## 0.3 P2 执行结果（2026-12-15）

- **跨轮计划**：新增 `plan.v1` 投影（`crates/agent/src/harness/plan.rs`、`apps/cloud/.../session/projection.rs`）。它只折 `agenda/set` 里 `planKind=scheduled` 的计划，按 `turnId` 归集 `agenda/update` 与 `skill/*`；事件/聊天轮次不创建、不替换它。持久化复用 `session_projection_snapshots`（version/cursor）。
- **续跑判定**（只在定时唤醒）：`sha256(TURN_BRIEF.md)` + 计划内每个技能的 version 组成模板；与未结计划模板一致、且 `rounds < 6` 时，把 `carried_items()` 作为本轮 agenda（`InProgress` 重置为 `Pending`），`rounds+1`。不一致或轮数用尽则开新计划。
- **写入**：`agenda/set` 增加 `planKind` / `template` / `rounds` 字段；runner 用 `SkillState::begin_resumed` 恢复已终态项（不重做），未完成项等模型重新 `get_skill`（顺序门仍生效）。
- **崩溃恢复**：重启后计划从日志 fold；被中断的 `InProgress` 续跑时按 `Pending` 重新开始（不拿半截证据计数）。
- 测试：`harness::plan` 4、`skill_state` 11、`projection` 11、`session::wake::` 41、`session::runner::` 11 全绿。
- 与设计的偏差：轮数用尽目前是"开新计划"，不是设计里的 `Blocked{rounds-exhausted}`；等 P3 的 surface/状态展示一起补。
- 未做：`Blocked{approval-pending}` 的恢复（P3）；手动/事件轮不续跑（按设计）。

### P2 现场观察（2026-12-15 04:47–04:52）

- 04:47 定时轮：`agenda/set` 带 `planKind=scheduled`、`template.briefHash`、`rounds=1`、5 items；`plan.v1` 快照生成（version 1）。事件轮只见 `planKind=event`，投影忽略。
- P1 删除自动结算后，04:40–04:42 出现 3 个事件轮 partial：模型过早调 `complete_skill` 被证据门拒绝，随后做了真实工具调用却忘记再次结算。为兼顾证据与体验，新增"final answer 时当前技能已有工具证据才自动结算"（`auto: true`），无证据不结算（`a45b2651`）。这是对"完成只剩 complete_skill"的修订：证据在，才允许兜底。
- 续跑端到端（partial 的定时计划 → 下一次定时唤醒）尚未在真实轮次观察到，等待下一次定时唤醒；fold/sequencer 的单测已覆盖。

## 0.4 P3 执行结果（2026-12-15）

- **技能声明工具**：技能 frontmatter 新增 `tools:`（逗号分隔）；`LoadedSkill.tools: Option<Vec<String>>`；`get_skill` 对未知工具名报错并回滚、成功时把声明写入 `SkillState`；`complete_skill` 自动接续时同样记录并过滤未知名。内置技能模板已声明（builtin rev 4，旧工作区副本随之更新）。
- **按请求收窄**：`AgentLoop` 新增 `tool_scope_slot()`；rig 适配器用 `RequestPatch.active_tools`（`on_completion_call` 钩子）只向模型声明当前技能工具 + harness 工具；runner 在 `get_skill` / `complete_skill` 的 tool result 后更新槽位。
- **实测**（日志 `scoped tool set advertised`）：全量 24 工具 = 5260 tokens；收窄后 **11 工具 / 2036 tokens**（告警管理）、**14 工具 / 2369 tokens**（故障诊断）——**−55% ~ −61%**，尚未达到 1.5k 目标。
- **现场修正**：唤醒轮一开始若只给 harness 工具，模型会去 `spawn_subagent` / `ask_user` 而不是 `get_skill`（07:15 事件轮实测）。已改为**开局全量工具**、由 SkillGate 强制先加载第一个技能；技能正文加载后才收窄。
- **偏差**：收窄是"声明层"的（模型看不到 schema），不是调度层强制——模型若凭记忆点名未声明工具仍会执行；强制拦截待工具声明补齐后再做（否则会误伤 watch 等未声明的常用工具）。
- 测试：skills 46、agent 154、tool 96、prompt 59、skills_seed 11、wake 41、runner 11 全绿。
- 下一步（P3b）：唤醒轮把 harness 可见集从 5 收到 3（get_skill / complete_skill / todo_write），并按技能正文收紧声明，再测 1.5k。

## 0.5 P3b 执行结果（2026-12-15）

- **harness 可见集**从 5 收到 3（get_skill / complete_skill / todo_write，共 587 tokens）；`ask_user`、`spawn_subagent` 仅在聊天轮或技能声明时可见。
- **技能声明收紧**到正文实际用到的工具（alarm-management 4、troubleshooting 6、inspection 7、video-inspection 7、energy-saving 7；device-management 9 等未在定时轮次中）。
- **实测**（全量 24 工具 5260 tokens）：

| 技能 | 工具数 | tokens |
|---|---|---|
| alarm-management | 7 | **1437** ✓ |
| energy-saving | 10 | 1601 |
| troubleshooting | 9 | 1612 |
| video-inspection | 10 | 1634 |
| inspection | 10 | 1771 |

5 个定时技能里 1 个达到 ≤1.5k，3 个超 7%–9%，inspection 超 18%。余量主要在固定成本（get_skill 165 / complete_skill 169 / todo_write 253）与 schema 本身（alarm_list 267、read_device 233、search_knowledge 233、query_events 200）。

- **修掉一个竞态**：原先 runner 在事件转发任务里异步更新工具槽位，模型在 `complete_skill` 后立刻的下一次请求可能读到旧技能的工具集（08:33 的 video-inspection 因此误判"没有抓拍工具"而跳过）。改成 `ToolScopeProvider`：runner 在轮次开始安装闭包，rig 每次请求时**同步**读 `SkillState.active_tools`。08:47 的定时轮 5/5 全部完成（video-inspection 恢复 completed）。
- 测试：agent 154、tool 96、runner 11、prompt 59、skills 46、skills_seed 11、wake 41 全绿。
- 下一步（P3c）：裁剪大工具的 schema（todo_write / alarm_list / read_device / search_knowledge / query_events）而不是继续删能力工具，目标全部 ≤1.5k。

## 0.6 P3c 执行结果（2026-12-15）

- 裁的是**描述与 schema 文本**，不是能力工具：
  - todo_write 253→165、alarm_list 267→186、read_device 233→170、search_knowledge 233→149、query_events 200→138、get_skill 165→101、complete_skill 169→132。
- 实测（同一日志 `scoped tool set advertised`）：

| 技能 | 工具数 | tokens |
|---|---|---|
| alarm-management | 7 | **1042** |
| troubleshooting | 9 | **1214** |
| energy-saving | 10 | **1287** |
| video-inspection | 10 | **1320** |
| inspection | 10 | **1376** |

**5 个定时技能全部 ≤1.5k**；全量 24 工具 5260 → 1042–1376（−74% ~ −80%）。固定 harness 从 587 降到 398（get_skill 101 + complete_skill 132 + todo_write 165）。

- 验证：tool 96、prompt 59、alarm_mcp 4、session tools 10、agent 154、runner 11 全绿；09:06 定时轮 5/5 完成（outcome completed，pendingAgenda=[]，26 次模型调用 / 33 次工具调用）。
- 下一步：P4（写动作的 Verify 回读证据与 Effect/审批绑定）。

## 0.7 P4 执行结果（2026-12-15）

- `SkillState` 增加 `pending_write`：runner 在成功 tool result 上按 canonical 工具名分类——设备写（set_device / call_device / invoke_action / send_command / stop / run_composite）置位，任何成功的只读工具结果清除。
- 两条完成路径都受约束：`complete_skill(completed)` 在 `pending_write` 时拒绝（提示先读回，无法读回用 blocked）；final-answer 的带证据自动结算也要求 `!pending_write`。
- 现场验证（09:17 定时轮，24 次模型调用 / 36 次工具调用）：证据门在 video-inspection 上拒绝 2 次"写后未读回"，模型随后读回重试，**5/5 全部 completed**、`pendingAgenda=[]`。
- 测试：新增 sequencer 写→读回测试、complete_skill 拒绝/通过测试；tool 97、runner 11、wake 41 全绿。
- 边界（留待后续）：读回只要求"写之后有任意成功读"，尚未校验同一设备、也未把审批/Effect 引用写进证据；`alarm_acknowledge` 不按设备写处理。

## 0.8 P4b 执行结果（2026-12-15）

- **同一设备读回**：`mark_write(session, device)` 记录设备；`mark_read(session, device)` 只有在同一设备（或写操作本身没有设备）时才清 `pending_write`；不带设备的读（如 `list_devices`）不会清掉带设备的待读回。`complete_skill` 的拒绝文案带上设备 ID。
- **修正 P4 的误判**：`call_device(action="snapshot")` 是读，不是写；P4 曾因此在 video-inspection 上误拒 2 次。现在 snapshot 归类为读（结果中的证据仍算 work），P4b 现场为 0 次误拒。
- **现场验证**（09:55 定时轮）：21 次模型调用 / 29 次工具调用，inspection、video-inspection、alarm-management、energy-saving 完成，troubleshooting skipped，`pendingAgenda=[]`，读回误拒 0。写工具的读回门仍由单测覆盖并保留。
- 测试：sequencer 13、complete_skill 2、tool 97、runner 11 全绿。
- **未做（需要改工具/审批层）**：证据里的 approval / Effect 引用。`approval/requested`、`approval/resolved` 事件已存在且带 `approvalId`，但它们由审批层直接写 `session_events`，不经 runner 的 `TurnEvent` 流；要进 Plan 证据需要工具/审批层回写证据，属于下一项改动。

## 0.9 收口清理（2026-12-15）

- `SkillSequencer` 更名为 **`SkillState`**（`session/skill_state.rs`）——它已经不只是排序器，而是会话技能状态的唯一写者（order/active/evidence/pending_write/declared tools）。
- **`SkillGateTool` 包装器删除**，技能门变成 agent loop 的 **pre-execute hook**：`ToolGate` + `ToolGateHook`（`on_tool_call` 返回 `Skip(reason)`），runner 在唤醒轮安装、聊天轮清空；判定逻辑在 `session/skill_gate.rs`（`gate_message`），带单测。`apply_permission_guard` 不再对每个工具再包一层 gate。
- 顺带修正：被拦下的工作工具以前以 `success:true` 返回，会被 runner 当成"有工具结果"；现在走 `Skip(reason)`，不再算证据。
- 测试：agent 154、tool 97、session 449 全绿。
- 备注：第 1 节与第 4 节中关于 `SkillGateTool` 的旧描述是历史记录，已被本节替代。

## 0.10 P4c 执行结果（2026-12-15）

- `SkillState` 按 active skill 记录 `approvals` 与 `effects`；`SkillEvidence` 随 `skill/completed` 发出（`complete_skill` 与 final-answer 自动结算两条路径都带）。
- 审批引用：`PermissionGuardTool`（ask 模式下批准后）把 `approvalId` 写入当前技能的 evidence；full_access/denied/只读路径不产生。
- Effect 引用：runner 从工具结果里提取 `effectId` / `effect_id` / `effectIds` 并记录。
- 现场（11:01 定时轮）：5/5 completed，每条 `skill/completed` 都带 `evidence: {"approvals":[],"effects":[]}`——当前 full_access 无审批、现有工具结果也没有 effectId，所以为空；字段与两条写入路径已验证。
- 测试：tool_guard 6（含"批准后 approvalId 进入 evidence"）、tool 97、runner 11、agent 154、新增 skill_state/complete_skill evidence 用例。
- 剩余：审批通过后 `call_device` 的 `confirmationToken` 确认路径只回 token，不回 effectId；要让 Effect 引用稳定非空，需要确认/autonomous 路径把 effectId 回写到工具结果。

## 0.11 H1 完成记录（2026-12-15）

- **Task 3 工具 schema**：P3/P3c 后，唤醒轮每次请求的工具集为 1042–1376 tokens（全量 24 工具 5260 → 单次最多 1376）；Task 3 的"全量 ≤3600"静态目标未达成，但工作流请求已远低于它。聊天轮仍用全量工具集。
- **Task 6 `list_devices` 投影**：新 `ListDevicesTool`，输出仅 `id/name/status/online/zone/alarmCount`，默认 `limit=10`、最大 20；告警数用一条分组 SQL 批量查询（`Db::count_active_alarms_by_things`）。11:34 实测：19KB → 3.6KB（模型传 `limit=50`、41 个对象）；按 20 条上限约 1.8KB；12:05 模型过滤后 1 条 203B。
- **Task 7 `get_device_profile`**：`includeDocs` 默认 false（只回文档元数据，实测 643B）；同时把 `recentEvents` 从 20 条（6.8KB）收到 5 条。11:34 实测 11.2KB（20 条事件、文档仅元数据）；12:05 模型显式 `includeDocs=true` 时 7.6KB（事件 5 条）。4KB 目标未达成——属性定义 1.9KB 与基础字段仍在，文档正文与事件已按需/封顶。
- **Task 8 记忆预算**：新增 `MEMORY_PROMPT_TOKEN_BUDGET = 600`，仅用于 prompt；`PROFILE.md` 按 token 预算截断并带截断标记；suppression 仍用 `MEMORY_MAX_TOKENS = 4096`（不改变抑制判断）。
- **现场（12:05 定时轮）**：11:50 轮在 inspection 后提前收尾（partial，pending 4）；12:05 轮经 P2 续跑恢复该计划（`rounds=2`，carried 4 项），4/4 完成，outcome completed、`pendingAgenda=[]`、22 次模型调用 / 29 次工具调用——P2 续跑第一次在实盘走到。
- 测试：prompt 60、thing 107、tool 99、runner 11；新增投影/文档策略/事件封顶/记忆截断单测。
- **H1 计划之外仍未做**（spec H1 第 5b/6/7 条）：工具结果 `summary` 字段、单轮工具结果累计 8k 预算、重复调用短路。

## 0.12 “每轮第一个卡片是 list_devices”的原因与最终方案（2026-12-17）

- **原因 1（技能门前置尝试）**：唤醒轮开局暴露全部工具，模型先调 `list_devices`；技能门用 `Skip` 拦下后只落一条 `tool/result`（没有 `tool/call`），位置在 `get_skill`/`skill/loaded` 之前。story-map 给每条工具结果建卡，于是这张“未执行”的 list_devices 成了本轮第一张卡，且 viewKey 是 `device.list`，看起来像一次成功扫描。
- **原因 2（缺少“头”）**：加载 inspection 后第一步就是设备范围扫描 `list_devices`；模型写的开场说明（如“巡检技能已加载，开始执行。先列出设备检查离线情况：”）此前**不进入 story-map**（只把最后一段 assistant 文本当结论），所以用户只看到一张没有来由的设备清单卡。
- **试过并回退的方案**：把第一个技能前的可见工具缩到只剩 `get_skill`。结果 08:30–09:16 连续 4 轮 partial：模型在只看到 get_skill 时把工具调用写成正文文本，或在加载技能后声称“本轮可用工具受限（无设备清单/告警查询工具）”（日志显示实际请求带了 10 个工具）。属于模型对动态工具清单切换的不稳定反应，已回退：**第一个技能前保持全量工具**，技能门照旧拦截。
- **最终方案**：
  1. 前端 timeline 丢弃技能门 Skip 结果（`未执行 … 本轮 Agenda 有 …`），不建卡；pre-skill 的 list_devices 尝试不再出现在 story-map。
  2. story-map 每轮把**第一段 assistant 说明**渲染成“本轮开场”计划卡（位于技能卡之后、第一张工具卡之前）；只在有多段 assistant 文本时生成，避免与最终结论重复。
  3. inspection 的范围扫描保留（它是证据），但现在位于“本轮开场”之后：读者先看到本轮要做什么，再看到 list_devices。
- **验证**：09:32 定时轮 5/5 完成，15 次模型调用 / 25 次工具调用；门拦截 1 次但卡片不显示；第一段 assistant 文本是“巡检技能已加载，开始执行。先列出设备检查离线情况：”，随后才是 list_devices；08:30–09:16 的 partial 回归消失。前端 493 tests 通过。
- **可选后续**：把开头的 `list_devices` 再折叠成技能卡上的“扫描范围”chip（或让 inspection 用快照/一次 get_thing_tree 代替多次 list_devices）。

## 1. 问题与基线

**一句话问题**：本轮计划没有"对象"。它散在 `TURN_BRIEF.md`、runner 的局部 `agenda`、内存 `TodoStore`、内存 `SkillState` 四处；`turn/end` 从其中两处现场推算结果。计划没有身份、不能跨轮存活、不能拒绝过期写入、模型能看到的内容与日志不一致。

真实数据（`data/agents/ws-default-001/harness/harness.db`，12-01 起，有 agenda 且 completed 的轮次）：

| 阶段 | completed 轮 | 结算数 < agenda 项 | 0 技能加载 |
|---|---|---|---|
| 技能门之前 | 97 | 12 | 6 |
| 技能门之后（12-14 06:30 起） | 52 | **0** | 0 |

**基线以技能门之后为准**：假完成已被增量守卫压到 0。本设计的增量是续跑、证据、模型可见面与并发正确性。

## 2. DSH 的五个模式（借什么）

| 模式 | DSH 的原文要点 | 我们采用什么 |
|---|---|---|
| Goal 持久化 | `GoalPhase = active/paused/blocked/complete`；`GoalRef{id, revision}` CAS；`maxGoalRounds`/`roundsStarted`；blocked 带 `{code, message}`；activation 是进程内、不持久化 | Plan 复用它：持久 phase、revision、rounds、结构化 block；**进程内激活与持久阶段分开**，重启不会误续跑 |
| 单 inbox + claim | "One inbox feeds the driver"；turn 开头 claim 下一条输入 + 一条排队消息；注入内容等待唤醒消息 | 复用现有 `task_wake_outbox` / `commands` 作为 inbox，不新造队列；只定义"谁在什么时候认领" |
| 投影单元 | 注册单元是**纯同步 fold**；框架订阅一次、把每个已提交事件喂给每个单元；domain 不持有订阅；客户端不 fold，只收成品；state 必须 plain JSON（可直接持久化缓存）；保存状态校验（stateSchema） | 一个 `plan` 单元；P0 从现有事件 fold；状态可缓存、可校验、带 cursor/version |
| 模型可见面 | "model-visible means logged"；`deriveMessages()` 从日志派生；surface 变更（replace）是日志里的操作 | 模型看到的计划是投影的 surface，只能按规则更新、每次都记录；不临时拼提示词 |
| 事件版本与迁移 | 会话格式有版本、相邻迁移、已发布内容永不改写 | 计划事件进事件目录，带 schema 版本；读时迁移；不改写 payload/digest |

**不借**：Cordis 插件体系、plan mode 的"软引导"（物理运维必须硬约束）、多 provider 抽象（我们已有 provider registry）。

## 3. 模型

### 3.1 三层对象

```
Plan（持久工作单）           Turn（执行尝试）                Evidence（事实）
phase / revision / rounds    inbox claim → steps → tools    类型化、由 harness 产出
items（技能级）              item 状态只在提交点改变          read / write / verify / subagent
        └──────────── fold(Plan) ← 已提交事件 ←────────────┘
```

- **Plan**：本轮要做什么。跨轮存活；有身份、版本和轮数上限。
- **Turn**：一次执行尝试。认领输入；可以成功、部分、取消、失败、等待审批；不拥有计划。
- **Evidence**：harness 记录的事实。模型不能产生、不能自证。
- 三者只通过事件连接；任何视图都是 fold。

### 3.2 Plan（持久工作单）

```rust
pub struct Plan {
    pub plan_id: String,
    pub revision: u64,                 // 每次接受的转移 +1；写入带 expected_revision（CAS）
    pub kind: PlanKind,                // Scheduled | Event | Manual
    pub phase: PlanPhase,              // Open | Blocked | Closed
    pub block: Option<BlockReason>,    // 仅 Blocked：{ code, message }
    pub rounds: u32,                   // 已认领的续跑轮
    pub max_rounds: u32,               // 自动续跑上限（默认按 kind）
    pub template: PlanTemplate,        // brief_hash + 技能版本
    pub items: Vec<PlanItem>,
}
pub struct PlanItem { pub id: String, pub title: String, pub status: PlanItemStatus,
                       pub evidence: Vec<Evidence>, pub summary: String }
pub enum PlanItemStatus { Pending, InProgress, Completed, Skipped, Blocked }
pub struct BlockReason { pub code: String, pub message: String }
```

`PlanPhase` 与 `GoalPhase` 对齐但语义本地化：`Open`（可推进）/`Blocked`（有一个 code 说清为什么停，比如 `approval-pending`、`brief-changed`、`needs-human`）/`Closed`（有结果，终态）。终态结果由 `fold` 给出：`completed | partial | cancelled | failed`。

**为什么要有 rounds + max_rounds**：续跑不能无限循环；`max_rounds` 用完仍未终态 → Plan `Blocked{code: "rounds-exhausted"}`，升级给人。这与 DSH `maxGoalRounds` 一致。

### 3.3 Inbox 与 claim

- 唤醒（定时/事件）与命令本来就是输入。**复用现有队列**，不新建 inbox 表；本节只规定语义：
  - 同会话同一时刻至多一个 turn 认领输入（核实并复用现有 session 请求锁；不足则在 P1 前补）。
  - 事件唤醒认领自己的输入 → 建 `kind=Event` 的短 Plan（不接管未结定时 Plan）。它的 Plan 在该轮内关闭。
  - 定时唤醒认领输入时，若存在 `Open`/`Blocked(approval-pending)` 的定时 Plan 且模板一致 → 这是**续跑轮**（rounds+1），从第一个未终态 item 继续；否则新建。
  - 轮次结束且定时 Plan 仍 `Open` 且还有 rounds 余额 → 允许下一次定时输入认领它。
  - 输入在轮次进行中到达 → 排队（现有 outbox 语义），不中断当前 turn。
- 计划切换（event 插队）不影响定时 Plan 的持久状态；事件 Plan 关闭后定时 Plan 原样等待下一次认领。

### 3.4 状态机

Item（`Pending → InProgress → {Completed | Skipped | Blocked}`），Plan（`Open → Blocked → Open`；`Open|Blocked → Closed`）。

| 转移 | 触发（模型请求或 harness） | Guard | 副作用 |
|---|---|---|---|
| Pending → InProgress | `get_skill(x)` | x 是本轮该走的第一项（唤醒轮按顺序）；或 x 不在 agenda（ad-hoc）；聊天无 Plan | 提交 `skill/loaded`；记 item 开始时间 |
| InProgress → Completed | `complete_skill(completed)` | 自 item 开始后 ≥1 条成功证据；写动作还需 Verify；current turn 持有 Plan 且 revision 匹配 | 提交 `skill/completed`，revision+1 |
| InProgress → Skipped / Blocked | `complete_skill(skipped/blocked)` | summary 非空 | 提交 `skill/completed`；Blocked 带 code |
| Pending → 终态 | — | 禁止自动发生 | — |
| Plan Open → Blocked | 等待审批、brief 变化、rounds 用尽、需要人 | 写入 `{code, message}` | 轮次以明确阻塞原因结束 |
| Blocked → Open | 审批决定、brief 恢复、人工继续 | revision 匹配 | 下一次认领从断点继续 |
| Plan → Closed | fold 为终态 | 所有 item 终态，或取消/失败 | 写终态结果 |

**不变量**（全部做性质测试与回放断言）：

1. 任一 Plan 同时至多一个 `InProgress`。
2. `Completed` 必有 ≥1 条在本 item 开始之后的 harness 证据；写动作必有 Verify。
3. `Pending` 不会因 todo 全完成而变成 `Completed`。
4. 每次转移带 `expected_revision`；revision 不匹配即拒绝（不覆盖别人的转移）。
5. Plan 只关闭一次；关闭后不接受 item 转移。
6. `fold` 纯、同步、确定、幂等；重放结果与记录一致。
7. 聊天会话没有 Plan，也没有任何计划门。

### 3.5 证据模型（P1）

```rust
pub struct Evidence {
    pub event_id: String,
    pub kind: EvidenceKind,              // Read | Write | Verify | Subagent
    pub tool: String,
    pub thing_id: Option<String>,
    pub effect_id: Option<String>,       // 指向 Effect 账本的 id，不复制其状态
    pub approval_id: Option<String>,
    pub session_id: Option<String>,      // Subagent 证据来自子会话
    pub at: String,
}
```

- **产出者**：runner 在记录 `tool/result` 时创建并附到当前 `InProgress` item；模型不可传入。
- **口径**：非 harness 工具（排除 `get_skill`/`complete_skill`/`todo_write`/`ask_user`）、成功、在当前 item 开始之后。
- **写动作**：`Completed` 需要 `Verify`（设备回读）；只有 `Write` 不算。
- **审批**：等待审批时 Plan 进入 `Blocked{code:"approval-pending"}`，轮次结束；审批通过后下一次认领续跑，`approval_id` 进入证据，随后由回读构成 Verify。
- **Subagent**：子会话的结算结果以 `EvidenceKind::Subagent` + `session_id` 进入父 item 的证据；子会话不继承父 Plan。
- **Skipped/Blocked**：不需要证据，但原因非空并展示。
- **时效**：续跑时上一轮证据保留；设备当前值以新读取为准，不复用旧值冒充当前（沿用不变量"旧值不能冒充当前值"）。

### 3.6 模型可见面（surface）

- 模型每步看到的计划是一个**派生 surface**，不是每个工具调用现场拼提示词：只列 item 标题/状态/当前项，不带证据明细；`Blocked` 显示 code。
- 计划 surface 只在**step 边界**改变（同一 step 内不变），保证同轮内前缀稳定；改变时写一条日志，之后才在下一步生效（对应 DSH 的 "committed before surfaced"）。
- 已终态 item 在 surface 中压缩成一行统计，避免把已完成项一遍遍塞回上下文（与 compaction 的 surface replace 同思路）。
- 聊天无 surface。

### 3.7 投影单元

- 一个注册的 `plan` 单元：`apply(state, event)` 纯同步；状态 plain JSON（可缓存、可校验）；带 `version` 与 `cursor`（最后折叠的 seq）。
- 框架驱动 fold（沿用现有 session projection 机制与 `session_projection_snapshots`）；domain 不持有订阅；UI 只收快照，不 fold 事件。
- 轮次结果、续跑、UI 计划面板都从同一 fold 状态读取；`turn/end` 不再自己算 outcome。
- P0 不改写入路径：只注册单元并从现有事件 fold；P1 才让转移函数写事件。

### 3.8 现有事件 → Plan 映射（P0 的全部输入）

| 已提交事件 | fold |
|---|---|
| `agenda/set` | `Plan::new(kind, template)`；item 顺序 = 事件顺序 |
| `skill/loaded`（或 `get_skill` 成功） | item → `InProgress`，记开始时间 |
| `skill/completed` | item → `Completed` / `Skipped` / `Blocked`（来自 status） |
| `tool/call`+`tool/result`（非 harness、成功） | 当前 `InProgress` item 的证据 |
| `todo/write` | 模型视图；不改 Plan |
| `turn/start` / `turn/end` / cancel / failure | 认领、关闭、保持打开；续跑计数 |
| `agenda/update` | 历史兼容输入；新轮次只由转移函数产生 |

### 3.9 并发、恢复、崩溃

- **写入权**：转移带 `expected_revision`；revision 过期即拒绝（CAS）。这把"同会话串行"从假设变成被验证的约束。
- **先落盘**：事件 append 成功后才更新投影/内存；append 失败则转移不成立。
- **崩溃**：重启后从日志 fold 出 `Open` Plan；归属的 turn 已不在 running 时，`InProgress` 未结算的 item 视为中断，不标完成、保持未结，下一次认领续跑。若引入锁事件，照 DSH compaction：start 在前、end 在后，崩溃留下 unmatched start 可检测。
- **重试上限**：`max_rounds` 用尽 → `Blocked{rounds-exhausted}`，不再自动续跑（避免无限 loop）。
- **阻塞升级**：`Blocked` 必须带 code + message，前端与通知使用 code 路由（例如审批待办 vs 需要人）。

### 3.10 续跑

- 定时 Plan 的 `template` 记录 `brief_hash` 与各技能版本；下一次定时输入认领时：
  - 一致且还有 rounds 余额 → 续跑：保留终态 item 与证据，从第一个未终态 item 继续；
  - brief 或技能变了 → 旧 Plan 关闭为 `superseded`（`Blocked{code:"brief-changed"}` 后按规则关闭）；按当前 brief 新建；
  - rounds 用尽 → `rounds-exhausted`。
- 被中断的 `InProgress` item 续跑时重新开始；不拿半截证据计数。
- 事件 Plan 不续跑。
- 关闭后的 Plan 留在日志用于回查；UI 只展示当前 Plan。

### 3.11 工具准入与渐进披露（P3）

- 技能 frontmatter `tools:`：工具规范名列表；缺省 = 全部可见工具（保持今天行为）；`get_skill`/`complete_skill`/`todo_write`/`ask_user`/`spawn_subagent` 永远可用。
- 当前可见集 = 当前技能的 `tools` + harness 工具；未知工具名在技能加载时报错。
- 工具名只允许 `tools::catalog::TOOL_CATALOG` 中的规范名；准入只缩小可见集，不改安全边界。
- 验收：当前技能工具 schema ≤1.5k tokens（现 5.3k）。

### 3.12 事件目录与版本

- 计划相关事件进事件目录（名称、payload schema、`schema_v`）；读取侧按版本迁移；**改写已存 payload/digest 不允许**（沿用 `viewKey` 历史行读时投影的先例）。
- 不新增前端 allowlist；计划面板继续由 `timeline-render.ts` / `global-hud.ts` 单源渲染。

### 3.13 模块归属

| 内容 | 位置 | 约束 |
|---|---|---|
| `Plan`/`PlanItem`/`Evidence`、纯 `fold`、转移校验 | `crates/agent/src/harness/plan.rs` | 纯值、纯函数；无 I/O、无 DB、无 axum |
| 事件写入、projection 注册、认领与续跑编排 | `apps/cloud/src/domains/agent/session/plan.rs` | 经 `Db` 门面写；不直接 SQL |
| 队列（inbox） | 现有 `task_wake_outbox` / `commands` | 不新建队列 |
| 读路径 | 现有 session projection + `session_projection_snapshots` | 带 version/cursor，不新建读路径 |

### 3.14 切流与清理

- **P0 只读**：注册 `plan` 单元，从现有事件 fold；不改写入、不改 UI、不改行为；产出历史回放报告。
- **P1**：runner 以 fold 为唯一权威；转移函数统一入口（`tools/pre-execute` 式）；证据由 runner 产出；删除自动结算、`SkillGateTool`、`SkillState` 内存状态；shadow 双跑 ≥40 轮且差异 0 才切；回滚开关两周内删除。
- **P2**：续跑（inbox 认领、rounds、模板版本、崩溃恢复）。
- **P3**：技能 `tools:` 与渐进披露。
- **P4**：Evidence ↔ Effect/审批回读的强绑定（若 P1 未覆盖）。

### 3.15 测试策略

- 纯函数性质测试：fold 确定性/幂等/顺序一致；随机合法转移序列不变量；revision CAS 拒绝过期写入。
- 历史回放：≥100 轮，fold outcome/pending 与记录对账（能抓到 12/97 那类假完成）。
- 投影等价：新旧投影对同一历史输出一致（P1 前绿）。
- 迁移/续跑：brief hash 变化、技能版本变化、崩溃中断、事件打断定时 Plan、rounds 用尽、审批等待后恢复。
- 端到端：定时 5/5、事件 2/2、乱序拒、无证据拒、续跑不重做。
- 回归门槛：`session::tool_guard`、`tool::*`、`session::wake`、`session::runner` 现有测试保留。

## 4. 指标与基线

| 指标 | 基线（技能门后） | 目标 |
|---|---|---|
| 假完成率（completed 轮中未结算 item 占比） | 0/52 | 保持 0 |
| 续跑成功率（可续跑 partial 正确从 pending 继续） | 未测量 | 100%（P2） |
| 证据覆盖（Completed item 至少一条类型化证据） | 未测量 | 100%（P1） |
| 当前技能工具 schema tokens | 5263 | ≤1500（P3） |
| 阻塞可解释率（Blocked 带 code+message） | 未测量 | 100% |
| rounds 用尽后仍卡住 | 未测量 | 0 自动续跑无限循环 |

## 5. 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 只读 `plan` 投影 + 历史回放 + 状态机/性质测试 + rounds 字段在 fold 里可计算 | 回放 ≥100 轮差异可解释；不变量绿 |
| P1 | 转移函数唯一写入者；类型化证据；CAS；删除自动结算/技能门 | 无证据/乱序/过期拒绝；shadow 差异 0 |
| P2 | inbox claim、续跑、blocked/approval 恢复、rounds 上限 | partial 后续跑不重做；重启用日志恢复 |
| P3 | 技能 `tools:` 准入 | 当前技能工具 ≤1.5k tokens |
| P4 | Evidence ↔ Effect/审批回读强绑定 | 写动作完成必有 Verify |

## 6. 约束

- 单循环（`SessionRunner`）不变；Plan 是循环的输入/输出。
- 安全不搬家：policy / approval / Effect / 未知对账仍在工具层；Plan 只决定"该做什么、做完没"。
- 两个账本：`session_events` 是 UI 唯一时间线；`hub_ledger` 不喂 UI；Evidence 只引用 Effect id，不复制其状态。
- 工具名与 `viewKey` 不变。
- 聊天无 Plan。
- 不新增前端 allowlist；计划面板继续单源渲染。
- AGENTS 不变量优先。

## 7. 为什么这是"好用 100 倍"而不是"抄 DSH"

| 维度 | DSH | 我们 |
|---|---|---|
| 计划权威 | 软引导 + 人在场 | 持久 Plan + revision CAS + 硬转移 |
| 无人值守 | 会话驱动 | inbox 认领 + 续跑 + rounds + blocked 升级 |
| 物理动作 | 工具 + 沙箱 + 审批 | Plan item ↔ 审批 ↔ Effect ↔ 回读证据；完成不可自证 |
| 上下文 | 全量声明 + 渐进披露 | 技能声明工具 + 计划 surface 前缀稳定 |
| 结论可解释 | 会话日志 | 计划 + 证据 + 审计三视图，`fold` 从日志重放 |

## 8. 留给执行者的决定

- 现有 session 请求锁是否足够保证同会话轮次不串（P0 核实，不足则 P1 前补）。
- `waiting approval` 用 Plan `Blocked{approval-pending}` 还是 item 级 `Blocked`（建议 Plan 级，轮次结束时整个 Plan 停止）。
- 计划 surface 是否复用 `user/message`（DSH compaction 的做法）还是独立 system section；两者都要做前缀稳定测试。
- 事件目录里 plan 事件的最终命名与 `schema_v` 初始值。
- `tools:` 缺省全量还是仅 harness（建议全量，沿用今天行为）。
