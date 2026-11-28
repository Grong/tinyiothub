# Harness 模型

TinyIoTHub 的产品本体是 **agent harness**：让一个常驻 Assistant 在物理世界里持续工作，而不是让用户先声明一套 workflow。

一句话概括：**一个大脑，多个会话，一套安全边界。**

## 一个 Assistant，多个 Session

每个 workspace 有且只有一个常驻 Assistant。它的身份、记忆、默认职责来自工作区文件：

| 文件 | 作用 |
|---|---|
| `IDENTITY.md` | 身份与角色 |
| `SOUL.md` | 性格与表达方式 |
| `AGENTS.md` | 工作区级注意事项 |
| `USER.md` | 用户画像与偏好 |
| `TURN_BRIEF.md` | 本轮要按什么顺序做哪些技能 |
| `HEARTBEAT.md` | 周期巡检的默认任务 |
| `MEMORY.md` | 长期记忆摘要 |

Assistant 可以开多个 **Session**，每个 Session 是独立执行线程，共享身份与记忆，不共享对话上下文：

| Session 类型 | 来源 | 说明 |
|---|---|---|
| `chat` | 用户发送消息 | 直接开启 Turn，不走 `TriggerRouter` |
| `scheduled` | 到期 Schedule / heartbeat | `TriggerRouter` 产生 wake 后执行 |
| `event` | 设备事件 / 告警 / watch 命中 | 由事件唤醒，按 workspace + trigger 去重 |

工作区文件（身份、记忆、技能）位于 `data/agents/<workspace>/`；Session、事件与安全账本位于 `data/agents/<workspace>/harness/harness.db`。

## 一个循环

`SessionRunner` 是一次 Assistant Turn 的唯一执行入口。一次 Turn 大致经过：

1. **建立 TurnContext**：session key、turn id、workspace、权限模式、取消令牌。
2. **组装 agenda**：读取 `TURN_BRIEF.md`，解析本轮要执行的技能顺序。
3. **组装 prompt**：平台基础 prompt + 工作区身份文件 + 记忆 + 技能索引 + 设备/本体上下文。
4. **驱动 AgentLoop**：模型输出与工具调用交替进行，直到结束或阻塞。
5. **写入事件**：每个阶段写入 `session_events`，供时间线、SSE、HUD 消费。
6. **收尾**：结算技能、清理 turn 状态、记录 outcome、释放 session 锁。

规则：

- 不允许出现第二个 executor。新增场景走技能，不新增循环。
- `TriggerRouter` 只产生 wake，不拼 prompt、不执行 Turn。
- 聊天、巡检、事件处置共用同一套工具、安全层和事件模型。

## 触发模型

`TriggerRouter` 每 30 秒做一次扫描：

1. 确保每个 workspace 有 Schedule 行。
2. 取到期且启用的 Schedule。
3. 每个 workspace 同时最多一个在途 wake。
4. 后台有前台工作时，定时 wake 先排队，避免和用户对话抢占。
5. 派发 wake；`WakeExecutor` 再创建 scheduled session、组装消息并调用 `SessionRunner`。

事件 wake 的额外规则：

- 按 `workspace + trigger` 做 3 次/分钟去重。
- 运行中的 Turn 收到事件 wake 时先排队，Turn 结束后合并成一条，而不是并发开新 Turn。
- `watch` 命中不单独开 Turn，随下一次定时巡检并入同一轮。
- Schedule 可配置 suppression 模式（`off` / `shadow` / `canary` / `enforce`），默认 `off`，详见 [Assistant Suppression](/dev/assistant-suppression)。

## Primitive

### Skill

技能是工作手册，放在 `data/agents/<workspace>/skills/*.md`，也可以是全局 `data/skills/*.md`。Frontmatter：

```markdown
---
name: inspection
title: 设备巡检
description: 按计划巡检：列出离线设备、扫描高优先级告警、生成状态摘要。
version: "2"
trigger: /inspection
inject: index
---

## 步骤
1. ...
```

| 字段 | 说明 |
|---|---|
| `name` | 技能 id，`get_skill` 使用 |
| `title` | 展示名 |
| `description` | 进入模型技能索引的一句话 |
| `trigger` | 支持 `/inspection` 直接触发 |
| `inject` | `index`（默认，按需加载）/ `always`（正文常驻）/ `trigger`（仅触发时注入） |

一轮内技能**串行执行**：

1. 模型按 `TURN_BRIEF.md` 顺序加载一个技能。
2. 其他技能在它结算前不可加载。
3. 模型调用 `complete_skill`（`completed` / `skipped` / `blocked`）。
4. Harness 自动把下一个技能的正文注入，时间线写入 `skill/completed`。

技能正文里可以写编号步骤，但 Harness 不解析、不强制。模型可以中途重排、提问、跳过。这是 agent 适应能力的来源，也是明确的非目标。

### Todo

`todo_write` 让模型自己维护待办列表：

- 整体替换，不做增量合并。
- 同一时间只允许一个 `in_progress`。
- 前端实时渲染；刷新后从 `session_events` 重放。

### Ask

`ask_user` 提出 1–4 个问题，每题 2–4 个选项，可多选。它阻塞当前 Turn，直到：

- 用户回答；
- 用户取消；
- 会话关闭 / 超时。

无人在线时任务暂停并通知，不静默失败。

### Subagent

`spawn_subagent` 同步派生子代理：

- 独立上下文；
- 只做一层，不再派生；
- 返回 `status / summary / evidence_refs / recommended_actions`。

### Skill 生命周期工具

| 工具 | 作用 |
|---|---|
| `get_skill` | 加载技能正文；有 active skill 时拒绝并发加载 |
| `complete_skill` | 结算当前技能，返回下一个技能正文 |

## 安全边界

安全不随架构迁移而移动。所有设备写操作经过：

```
工具调用
  → policy（权限模式 / 信任级别 / 规则）
  → approval（需要时阻塞等人批）
  → Effect（意图 → 派发 → 确认 → 未知）
  → 设备执行
  → 回读属性验证
  → 审计账本
```

### 权限三档

| 模式 | 行为 |
|---|---|
| `read_only` | 只读；写操作直接拒绝 |
| `ask`（默认） | 写操作逐次审批 |
| `full_access` | 会话内免逐次批准，但**不绕过**联锁、e-stop、Effect、unknown 对账 |

### unknown 与回读

- 动作进入 `unknown` 时必须停下对账，不能自动重放。
- 写操作返回成功不等于生效，必须回读属性确认。
- 未获批准的动作不会派发；已派发的动作不会因为重试而重复执行。
- `hub_ledger` 记录安全/审计事实，`session_events` 只做 UI 时间线，两者不混。

## 可观测性

| 视图 | 内容 |
|---|---|
| 全局 HUD | Assistant 状态、设备在线/离线、告警、待答、待批、下次唤醒、最近事件 |
| AI 助手 | 聊天、SSE 流、工具卡片、审批卡、todo、问题卡 |
| AI 纪实 | 按 turn 回放 Assistant 的对话与工具调用 |
| AI 流水 | 按技能泳道展示一轮工作，viewKey 驱动卡片、推理面板、历史分页 |

`session_events` 的事件类型包括：

```
session/start · session/end · trigger/received · wake/dispatched
turn/start · turn/end · turn/incomplete · step/start · step/end
assistant/message · assistant/attempt · user/message
tool/call · tool/result · tool/checkpoint · todo/write · question/asked · question/answered
skill/loaded · skill/completed · agenda/update
subagent/started · subagent/completed · approval/requested · approval/resolved
```

## 代码地图

| 职责 | 位置 |
|---|---|
| Turn 执行入口 | `apps/cloud/src/domains/agent/session/runner.rs` |
| 触发（只产 wake） | `apps/cloud/src/domains/agent/session/trigger.rs` |
| Wake 执行 | `apps/cloud/src/domains/agent/session/wake.rs` |
| Agenda / 技能顺序 | `session/agenda.rs` · `session/skill_sequencer.rs` |
| `todo_write` / `ask_user` / `spawn_subagent` | `session/tools/` |
| 会话状态 | `session/todos.rs` · `questions.rs` · `approvals.rs` |
| HUD 投影 | `session/hud.rs` |
| Port / adapters / memory | `crates/agent/src/{port,adapters,memory}` |
| 工具目录 / viewKey | `apps/cloud/src/domains/agent/tools/catalog.rs` |
| 前端工具视图 | `web/src/ui/tool-views/` |
| 安全 / 策略 | `crates/policy` · 工具层 |

## 非目标

- **不是 workflow DSL**：不要求用户先声明 `objective / device_selector / approval_policy` 才能开始。
- **不保证每个 todo 都执行**：模型可能重排、跳过、追加；Harness 不解析计划内容。
- **不提供 Plan mode**：当前版本没有显式的 plan / approve 阶段。
- **不让权限模式改变安全边界**：`full_access` 只减少审批次数，不减少检查。

## 延伸阅读

- [AI 助手](/guide/assistant)
- [编写 Skill](/guide/skills)
- [Harness API](/api/harness)
- [架构总览](/technical/architecture)
- [assistant harness 设计规范](https://github.com/Grong/tinyiothub/blob/main/docs/superpowers/specs/2026-11-07-assistant-harness-design.md)
