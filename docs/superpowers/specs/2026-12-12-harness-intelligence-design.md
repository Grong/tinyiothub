# Harness 智能度提升设计（不动模型）

- 日期：2026-12-12
- 状态：已批准（2026-12-12）；实施从 H0 开始，验收覆盖全部场景（不做单场景北极星）
- 范围：AI 大脑的 harness 层——上下文信封、工具输出、循环纪律、失败透明、学习闭环
- 明确不做：更换模型、改写架构、新增第二个循环

## 1. 意图

用户反馈"AI 大脑 harness 体验太差、不太聪明"，选择**只做 harness 提效、不动模型**。
本文把"不聪明"拆成可测量的四类症状，给出只改 harness 的改造方案与验收门槛。

## 2. 实测基线

数据来源：`data/agents/ws-default-001/harness/harness.db`（608 个 turn，2026-11-19 → 12-12）。

| 指标 | 实测 | 症状 |
|---|---|---|
| 轮次到达模型 | 147 / 608（24%） | 经常报错/没反应（461 轮在模型前失败：459×429 配额、9×401、2×409 模型未加载） |
| 真正跑起来的轮次完成率 | 111 / 147 ≈ 76% | 复杂任务做一半（6 partial、13 failed-after-model） |
| 完成轮次模型调用 | 25.7（`Usage` 计数，最高 46）/ 23.0（`step/start` 计数，最高 37） | 简单任务绕圈；两个计数器口径不一致 |
| 完成轮次工具调用 | 平均 83.9，最高 147 | 循环浪费 |
| `read_device` 占比 | 5082 / 11658 = 44% | 读数据多、结论少 |
| 完全重复的工具调用 | 1318 / 11658 = 11% | 换汤不换药 |
| 每次调用固定信封 | 系统 9518 + 工具 schema 5260 tokens | 131k 窗口的 11% 是重复支付 |
| 工具结果体积 | `list_devices` 11.8KB、`get_device_profile` 11.4KB、`read_device` 2.5KB | 上下文被原始数据淹没 |
| usage 上报 | 12-07 起 11/111 轮非零，其余 `inputTokens: 0` | 成本与质量不可度量 |

### 实测信封（2026-12-12 19:39，`qwen4-35b-a3b-gsq-rco-iq3_s`，一轮完成的巡检唤醒）

| 段 | tokens |
|---|---|
| `session_events` | 2641 |
| `workspace_snapshot` | 1600 |
| `workspace` | 1076 |
| `turn_brief` | 1015 |
| `harness` | 766 |
| `skills` | 650 |
| `assistant` | 435 |
| `safety` | 145 |
| `channel_media` | 95 |
| `datetime` | 51 |
| **system 合计** | **8476** |
| **tools** | **5260** |
| **信封合计** | **13736** |

该轮 5 次模型调用、5 个 step、6 次工具调用（`todo_write`×2、`list_devices`、`alarm_list`、`read_device`、`query_events`），结论正确，还发现一条 11 月遗留的过期离线标签。`list_devices` 单次结果 19KB。

契约瘦身已验证：`harness` 从 2039 → 766。封顶后同模型实测：`session_events` 2641→1305、快照 1600→1171、system 8476→**6710**、信封 13736→**11970**；工具 schema（5260，占 44%）成为最大单块。**H1 优先级据此改写**：最大块不再是契约，而是 `session_events`（2641）、工具 schema（5260）、快照（1600）。

三个结构性原因：

1. **信封太重**：系统提示 9.5k + 工具 schema 5.3k，每轮 26 次调用重复支付；131k 窗口里真正留给"证据"的空间被挤压。
2. **数据太原始**：工具默认返回全量，模型没有"先摘要、再下钻"的入口，被迫逐台读、逐条读。
3. **循环缺纪律**：计划只在 `TURN_BRIEF.md` 存在时生成；重复守卫第 3 次才提醒、第 8 次才硬停；工具串行执行（`tool_concurrency(1)`）。

## 3. 目标与非目标

目标（全部可测）：

- 每次调用固定信封 ≤ 7.5k tokens（系统 ≤ 5k，工具 schema ≤ 2.5k）；H1 后先到 ≤ 8.5k
- 完成轮次模型调用 P50 ≤ 12、P90 ≤ 18；工具调用 P50 ≤ 30
- 完全重复调用 ≤ 2%
- 真正跑起来的轮次完成率 ≥ 90%
- usage 100% 有数；每轮信封/历史/工具结果分段可查
- live eval 任务成功率相对基线 +20 个百分点

非目标：

- 不换模型、不接第二个 provider、不做模型路由（用户已选）
- 不改 `SessionRunner` 的单循环结构，不加第二个执行器
- 不合并/重命名模型可见工具（catalog 冻结）
- 不做语义检索式记忆（H1 只做预算与相关性过滤）
- 不修内网模型服务（属于运维依赖，见 §10）

## 4. 备选方案与选择

| 方案 | 内容 | 取舍 | 结论 |
|---|---|---|---|
| A 换模型优先 | 1 天接强模型 | 体感快，但按 26 次调用/轮放大成本，harness 低效被掩盖 | 用户否决 |
| B 架构重写 | 重做上下文与工具抽象 | 风险高、见效慢，数据不支持（瓶颈在信封与循环，不在架构） | 否决 |
| **C harness 提效** | **信封减重 + 工具摘要 + 循环纪律 + 失败透明 + 学习闭环** | **不动模型，收益有天花板；但可与任何模型叠加，且每项都可测** | **采用** |

## 5. 必须守住的不变量

- 单循环：所有改造挂在既有 `SessionRunner` / `AgentLoop` 钩子上，不新增执行器。
- 安全不搬家：policy / approval / Effect / 未知对账仍在工具层；H2 的计划门与重复门只影响"是否执行"，不绕过任何安全门。
- 工具展示权威：不改 `viewKey` 与 catalog 规范名；输出加摘要字段即可，前端按 `viewKey` 渲染不变。
- 两个账本：只读 `session_events`，不写 `hub_ledger`。

## 6. 方案总览

```text
H0 可观测 ──► H1 上下文经济 ──► H2 循环纪律 ──► H4 学习闭环
                    │                  │
                    └──► H3 失败透明 ◄──┘
```

| 工作包 | 工期 | 解决的症状 |
|---|---|---|
| H0 可观测与分段计量 | 2 天 | 所有后续工作的前提 |
| H1 上下文经济 | 5–7 天 | 读一堆数据但结论空 |
| H2 循环纪律 | 5–7 天 | 绕圈、做一半、重复调用 |
| H3 失败透明 | 2 天 | 经常报错/没反应 |
| H4 学习闭环 | 持续 | 让前四项每周复利 |

## 7. 详细设计

### H0 可观测与分段计量（2 天）

1. **统一模型调用计数**：`turn/end.modelCalls`（按 `Usage` 事件）与 `step/start` 口径不一致（25.7 vs 23.0）。定一个规范计数（建议：向 provider 发起的请求数），另一路只做对账；所有验收指标都用这一个数。
2. **确认 usage 语义**：`crates/agent/src/adapters/rig/provider.rs:1200` 已发送 `stream_options.include_usage`，12-07 起已有 11 轮非零。补的是"非零才算有数"的判定与回填说明，不是从零接线。
3. **信封分段**：`turn/end.context.tokens` 现在只有 `system / tools / messages` 三个桶。按 builder 实际段名记录：`harness / assistant / workspace / skills / turn_brief / short_term / resolved_memory / workspace_snapshot / session_events / closed_source_items / datetime / channel_media`（空段不记）。写入同一个 payload，不新增事件类型，不破坏前端单源。先量化，再决定删哪段。
4. **验收**：任一轮次都能回答"这次调用 9518 的 system 里，哪段占多少"。

落点：`crates/agent/src/adapters/rig/loop_.rs`（EnvelopeReport）、`apps/cloud/src/domains/agent/session/runner.rs`（turn/end 写入）。

### H1 上下文经济（5–7 天）

先量后删。按 token 估算器实测的系统信封构成（CJK 按 1 token/字）：

| 段 | 实测/上限 | 处置 |
|---|---|---|
| `HARNESS_CONTRACT` | ≈2039 | 最大块：去重 + 断言化 → ≤1000 |
| workspace 六件文件 | ≈1041 | 合并 IDENTITY/SOUL；TOOLS 与 catalog 重复部分删除 → ≤500 |
| workspace 快照 | ≤6144 字节 ≈1.5–2k | 只带"异常 + 本轮相关"设备 → ≤4KB |
| 记忆层 | ≤819（`MEMORY_MAX_TOKENS/5`） | 相关性过滤 → ≤600 |
| 技能索引 | ≈350 | 保持（模板全是 index/trigger，无 always 正文注入） |
| `ASSISTANT.md` | ≈434 | 与 contract 去重后保留场景部分 |

按顺序做，每步独立可回滚：

1. **契约去重**：`HARNESS_CONTRACT` 与 `ASSISTANT.md` 在"停止条件、证据、不要重复读"三处重复；长解释改断言式规则，示例外移到技能正文。
2. **workspace 文件合并**：IDENTITY + SOUL 合并；TOOLS.md 只留"能力边界"，工具清单以 catalog 为准，不复述。
3. **快照瘦身**：`SNAPSHOT_MAX_BYTES` 6144 → 4096，排序规则不变（异常优先），正常设备只留一行统计。
4. **记忆预算独立**：新增 prompt 专用常量 `MEMORY_PROMPT_TOKEN_BUDGET = 600`，与 `MEMORY_MAX_TOKENS` 解耦（后者被 suppression 决策复用，直接调小会改变抑制判断）；`PROFILE.md` 同样受该预算约束（当前绕过预算）。
5. **工具输出默认摘要**：
   - `list_devices` 输出改为紧凑投影（id/name/status/zone/告警数），详情走 `get_device_profile`；`limit` 保留。
   - `get_device_profile` 新增 `include_docs`（默认 false），文档正文按需带（11.4KB 的主因）。
   - 所有工具结果加 `summary` 字段，原文仍在 `session_events`（可回查）。
6. **每轮工具结果累计预算**：同一轮合计 ≤ 8k tokens；超出后新结果降级为摘要 + "指定 id 重读原文"。
7. **重复调用短路**：同 `(tool, args)` 第二次直接返回上次结果 + "结果未变，已缓存（cachedAt=…）"，不进入模型往返。**只在本轮内生效**；本轮任何写工具成功后清空缓存；跨轮不缓存，避免把旧状态当当前证据。存量数据里可省 11% 调用。

不改的：工具名、`viewKey`、`read_device` 的语义（它是证据入口，不删）。

验收：信封 ≤ 8.5k tokens，单轮 P50 模型调用 ≤ 15。

### H2 循环纪律（5–7 天）

1. **计划门放进 ToolGuard**：不新增 hook——guard 是唯一能看到"本轮第几次调用、是否已出现 `todo_write`"的地方。`plan_required` 由组合层写入 `ToolGuardPolicy`（无端口改动）；启用且第 4 次调用前没有 ≥2 项 `todo_write` 时 `Skip` 并提示先写计划。简单单步任务（1 个技能、无 Turn Brief）不启用。
2. **重复守卫前移**：`REPEAT_THRESHOLDS` 从 `[3,5,8]` 改为 `[2,3,6]`；第 2 次 Skip 时附上"上次结果摘要（前 200 字）"，第 3 次要求"改变策略或说明阻塞"，第 6 次硬停。**不重新引入轮次级预算**（尊重 2026-11-11 移除 execution budgets 的决定）。
3. **结论门**：每批工具结果后要求一条 `finding`（≤100 字）再允许下一批。实现为软约束：连续 3 批无正文输出才注入提醒，避免打断正常流。
4. **结束门审计（2026-12-12 已修）**：实测发现 `todo_write` 全完成会把**未加载**的 Agenda 项一律标 completed——告警唤醒打断巡检时，5 项全部被假完成，`pendingAgenda` 为空。已改为只结算 `InProgress` 项，未开始的保持 pending，轮次落 `partial`。
5. **唤醒分型（2026-12-12 已修）**：事件/告警唤醒自带事件 brief（告警用 `alarm-management` + `troubleshooting`，watch/thing_event 用 `troubleshooting`），定时唤醒继续用工作区巡检 brief；brief 与 agenda 同源，事件轮次不再声称巡检完成，巡检留给下一次定时唤醒。
6. **技能顺序与完成证据（2026-12-14 已修）**：唤醒轮次按 Agenda 顺序加载技能，抢跑加载返回"未加载"指引（成功状态，不产生红色失败卡）；`complete_skill` 在技能加载后没有任何工具结果时拒绝 `completed`，只能 `skipped` / `blocked` 并写原因。聊天轮次不受顺序限制——`TurnContext.enforce_agenda_order` 只在唤醒路径打开。
7. **技能门（2026-12-14 已修）**：唤醒轮次在加载第一个 Agenda 技能之前，工作类工具（设备读写、查询、知识检索等）一律返回"未执行…先加载技能「X」"的指引，不落执行；`get_skill` / `complete_skill` / `todo_write` / `ask_user` 豁免。聊天轮不受限（`TurnContext.enforce_agenda_order` 只在唤醒路径打开）。这堵住了"模型跳过 `get_skill`、用原始工具干完整轮、Agenda 全部 pending"的路径。
8. **不做工具并发**：`ToolCallIdSlot` 是单个 `Arc<Mutex<Option<String>>>`，并发兄弟调用会互相覆盖 durable `tool_call_id`（`loop_.rs:294-299`），且 `tool_concurrency` 是整轮统一旋钮。每调用 id 路由是前置条件，本方案不含——延迟优化留到后续单独立项。

验收：完成轮次模型调用 P50 ≤ 12、P90 ≤ 18；工具调用 P50 ≤ 30；守卫触发率 < 1%。

### H3 失败透明（2 天）

1. **启动健康检查**：bootstrap 探测 `GET {base_url}/models`（当前没有这个探测）。模型不在列表 → 常驻横幅，并在**开轮之前**拦截：定时唤醒留在 `task_wake_outbox` 等下一轮，不写失败的 turn；前台对话直接返回可操作提示。
2. **不新增 outcome 枚举值**：`TurnOutcome` 只有 `Completed / Cancelled / Failed`，且前端状态文案是单源 allowlist。保持枚举不变，在 `turn/end` 加 `errorClass`（`infra / quota / model / logic`）与 `retryable`，用既有 `failed` 承载。
3. **失败分类**：`map_stream_error`（现在只做 `to_string()`）解析 429 / 401 / 409 / context-too-large，写入 `errorClass`；quota 与会话前置的健康拦截配合，不产生 failed turn。
4. **前端单源**：`web/src/ui/components/global-hud.ts` 与 `timeline-render.ts` 渲染"模型服务不可用"的原因与下一步，不再把基础设施故障呈现成"AI 不干活"。

验收：429/409 不再产生 failed turn；用户能看到具体原因与下一步。

### H4 学习闭环（持续）

1. **失败回灌**：每轮失败/人工纠正 → 自动追加到 `evals/scenarios.json` 的候选区（人工确认后转正）。
2. **成功蒸馏**：成功轨迹（skill 序列 + 有效工具组合）提炼为技能修订建议，写回 workspace `SKILL.md` 前必须人工审。
3. **每周 live eval**：现有 `runtime_eval` 只断言编排、不含轮次成功率与耗时；在 `evals/scenarios.json` 的 `harness` 组新增 turn 级场景（给定事实、期望工具集与结果），复用现有 runner，不新建框架。

验收：连续四周 eval 成功率单调不降；每条人工纠正都有对应用例。

## 8. 度量与验收

| 指标 | 基线 | H1 后 | H2 后（总目标） |
|---|---|---|---|
| 信封 tokens | 14.8k | ≤ 8.5k | ≤ 7.5k |
| 模型调用/轮 P50 | 25.7 | ≤ 15 | ≤ 12 |
| 工具调用/轮 P50 | 83.9 | ≤ 45 | ≤ 30 |
| 完全重复调用 | 11% | ≤ 5% | ≤ 2% |
| 完成率（跑起来的轮次） | 76% | 80% | ≥ 90% |
| usage 非零轮次 | 10%（11/111） | 100% | 100% |
| live eval 成功率 | 待测 | +10pt | +20pt |

所有指标都从 `session_events` / `turn/end.context` 直接出，不新建埋点表；模型调用数按 H0 统一的规范计数。验收样本覆盖全部场景与全部会话，不做单场景北极星。

## 9. 风险与取舍

| 风险 | 取舍 |
|---|---|
| 压缩过头丢信息 | 只压缩"可回查的原文"，摘要必须带句柄；eval 防回归 |
| 记忆预算调小影响长任务 | 新增独立常量，不动 suppression 复用的 `MEMORY_MAX_TOKENS`；有匹配才注入 |
| 计划门拖慢简单任务 | 单技能/无 brief 不启用；可配置关闭 |
| 重复守卫提前误伤 | 第 2 次只 Skip 不停止，附上次结果；仍可继续别的策略 |
| 缓存把旧状态当当前证据 | 只在本轮内、写操作后清空、跨轮不缓存，结果标 `cachedAt` |
| 提示词改动破坏前缀缓存 | 每段声明 stability，assemble hash 测试锁定 |

## 10. 分期与依赖

- **依赖（非本方案范围）**：内网 `:47832` 的 `iq3_s` 当前未加载（`/v1/models` 返回空），H3 只能让失败可见，不能让它变聪明；模型恢复由运维侧处理。
- 顺序：H0 → H1 → H2 → H3 → H4。H0 必须先做，否则后面无法证明提升。
- H1 与 H2 可并行（不同文件），但 H2 的验收依赖 H1 的信封计量。

## 11. 留给执行者的决定

- 工具输出摘要的具体字段集（按业务可读性定）。
- 计划门的"多步"判定字段（`plan_required` 由组合层按 Turn Brief 存在或 session 工具开启写入）。
- H4 蒸馏产物的审核入口放在设置页还是 workspace 文件页。
- 工具并发与每调用 `tool_call_id` 路由：不在本方案内，后续单独立项。
