# AI 助手

AI 助手是 TinyIoTHub 的常驻大脑。它不是你点一下才工作的聊天机器人：它会按 Schedule 巡检、被设备事件唤醒、在你提问时立刻进入同一条 Session Loop。

## 打开助手

| 入口 | 说明 |
|---|---|
| 左侧导航「AI 助手」 (`/chat`) | 默认聊天入口 |
| `#/assistant` | 助手专用全屏布局 |
| 导航「AI 纪实」 (`/story`) | 按 turn 回放历史工作，见 [AI 工作纪实](/guide/work-log) |
| 导航「AI 流水」 (`/story-map`) | 按技能泳道看一轮工作 |

页面顶部常驻 **全局 HUD**，显示：

- Assistant 状态：`idle` / `working` / `waiting_for_user` / `paused` / `error`
- 设备总数、在线、离线
- 高优先级告警数
- 待你回答的问题、待你审批的动作
- 当前活跃 Session 数
- 下次唤醒时间与上次结果

## 会话

一个 Assistant 可以开多个 Session：

- **chat**：你主动发起的对话。
- **scheduled**：定时巡检 / heartbeat 产生。
- **event**：设备事件或告警触发，按 workspace + trigger 去重。

在会话抽屉里可以切换、重命名、删除会话；删除只删会话，不删除 Assistant 的记忆和身份。

聊天消息通过 SSE 流式返回。每个 Turn 会记录：

```
turn/start → step/start → assistant/message → tool/call → tool/result → ... → turn/end
```

刷新页面后从 `session_events` 重放，不依赖浏览器内存状态。

## 一次 Turn 里会看到什么

| 卡片 / 区域 | 含义 |
|---|---|
| 技能泳道 | 当前轮按 `TURN_BRIEF.md` 顺序执行的技能；同一时间只有一个 active |
| Todo | 模型自维护的待办，实时替换；`in_progress` 最多一个 |
| 工具卡片 | 由 `viewKey` 决定：设备读取、设备写入、告警列表、事件查询、知识检索、子代理等 |
| 推理面板 | 模型的思考过程（可用时） |
| 问题卡 | `ask_user` 提出的 1–4 个问题，带选项；回答会解锁 Turn |
| 审批卡 | 需要你批准才能执行的写操作；批准后仍走 Effect 与回读验证 |
| 子代理卡 | `spawn_subagent` 的同步执行结果 |
| 错误 / 重试 | `assistant/attempt` 记录模型调用重试与错误 |

工具卡片的字段来自后端工具结果（summary / metrics / details / evidence），前端不解析原始 JSON。

## 提问与审批

### ask_user

当 Assistant 需要你决定时，会提 1–4 个问题，每题 2–4 个选项，可多选。Turn 会阻塞等待：

- 你回答后继续；
- 你取消或会话结束则关闭问题；
- 无人在线时任务暂停并通知。

问题事件写入 `question/asked`，回答写入 `question/answered`。

### 审批

写操作在 `ask` 模式下逐次审批。审批卡会说明：

- 目标物 / 动作 / 参数；
- 风险与影响；
- 批准后会发生什么。

批准后动作进入 Effect 状态机；执行完成必须回读属性验证。动作进入 `unknown` 时不会自动重放，需要人工对账。

### 权限

权限模式有两层：

| 层级 | 位置 | 作用 |
|---|---|---|
| workspace 策略 | 「Agent 管理 → 权限」或 `GET/PUT /workspaces/{id}/agent/policy` | 默认模式、动作白名单、速率上限 |
| session 覆盖 | 会话设置或 `PUT /chat/sessions/{key}/permission` | 当前会话临时切换 |

| 模式 | 行为 |
|---|---|
| `read_only` | 只读；写操作直接拒绝 |
| `ask` | 默认；写操作需批准 |
| `full_access` | 会话内免逐次批准，但不绕过联锁、e-stop、Effect、unknown 对账 |

## 调度

「Agent 管理」或 HUD 的调度区可以设置：

- 是否启用定时唤醒；
- 间隔（秒）；
- 本轮提示词（留空则使用默认职责 / `HEARTBEAT.md` / 巡检技能）；
- 下次唤醒时间与上次结果。

保存走 `PUT /api/v1/workspaces/{id}/agent/schedule`。权限模式不在这里改，走 `/agent/policy`。

`TriggerRouter` 每 30 秒扫描一次到期 Schedule。后台有前台聊天时，定时 wake 会排队；不会和用户对话并发抢占。

## 记忆

Assistant 的记忆按 workspace 持久化：

- 导航「记忆面板」(`/memory-dashboard`) 查看活跃记忆、待处理队列、pin 状态；
- 重要事实可以 pin，避免被压缩；
- `POST /api/v1/workspaces/memories/profile/compile` 重新编译画像；
- `POST /api/v1/workspaces/memories/digest/weekly` 生成周报摘要。

记忆注入由 prompt 组装层完成；你不需要手动把设备状态塞进对话。

## 典型操作

### 让 Assistant 巡检

1. 打开「Agent 管理 → 调度」，启用定时唤醒，间隔例如 300 秒。
2. 提示词留空，或写「按巡检技能执行本轮检查」。
3. 等下一次 HUD 显示唤醒；在「AI 流水」里看本轮技能执行。

### 让 Assistant 处理告警

1. 在「告警中心」确认告警（确认只表示已知晓，不等于修复）。
2. 到「AI 助手」说「看一下这条告警的根因」。
3. 它会查设备、查事件、查知识文档；需要写操作时弹审批卡。
4. 批准后看工具卡片的回读结果，而不是只看“执行成功”。

### 让 Assistant 做一次性任务

直接在对话框描述目标即可，例如：

```
检查 3 号楼所有离线设备，按楼层分组，给出可能原因和下一步建议。
```

不需要先建 workflow、填设备选择器或声明权限策略。

## 常见问题

**助手没有响应？**

看 HUD 状态：`waiting_for_user` 表示在等你回答或审批；`paused` 表示任务被暂停；`error` 看最近事件的错误信息。

**问题卡关不掉？**

问题属于某个 session；切到对应会话再回答。会话删除或结束后问题自动关闭。

**审批后设备没变化？**

看工具卡片里的回读结果和 Effect 状态。`unknown` 需要到「Harness」或运行手册中的对账流程处理，不能重复点击批准。

**定时巡检没有发生？**

检查 Schedule 是否启用、`nextWakeAt` 是否在未来、是否有前台 Turn 正在运行（会排队）、以及服务是否处于单实例运行状态。

## 延伸阅读

- [AI 工作纪实](/guide/work-log)
- [Harness 模型](/guide/harness)
- [Harness API](/api/harness)
- [Assistant Suppression](/dev/assistant-suppression)
- [Harness 恢复手册](/runbooks/harness-recovery)
