# Harness API

Harness API 暴露 Assistant 的会话、调度、Task、审批、watch、策略与记忆。所有路径以 `/api/v1` 为前缀，默认需要 `Authorization: Bearer <JWT>`，并按 workspace 做租户校验。

> **响应格式不统一**：Task、watch、policy、memory 等端点使用标准 `{ code, msg, result }` 信封；HUD、Schedule、会话事件流等实时端点返回裸 JSON / SSE。下文会标注。

## 概念

| 概念 | 说明 |
|---|---|
| Assistant | 每个 workspace 一个常驻大脑 |
| Session | chat / scheduled / event 三种独立执行线程 |
| Task | Harness 持久化的工作单元，带状态机与事件流 |
| Turn | 一次模型循环；一个 Task 可包含多个 Turn |
| Wake | `TriggerRouter` 产生的唤醒，不等于 Turn |
| Effect | 设备动作的意图→派发→确认→未知四态 |
| Approval | `ask` 模式下等待用户批准的 Decision |
| Watch | 设备/属性条件值守，命中后并入下一次巡检 |

## HUD

```http
GET /api/v1/workspaces/{workspace_id}/agent/hud
```

裸 JSON：

```json
{
  "assistant": { "status": "working", "lastOutcome": "completed" },
  "devices": { "total": 12, "online": 10, "offline": 2 },
  "alarms": { "highPriority": 1 },
  "pending": { "questions": 0, "approvals": 1 },
  "activity": { "activeSessions": 1 },
  "schedule": {
    "enabled": true,
    "intervalSeconds": 300,
    "nextWakeAt": "2026-11-28T12:05:00Z",
    "lastWakeAt": "2026-11-28T12:00:00Z",
    "lastOutcome": "completed"
  },
  "recentEvents": []
}
```

`assistant.status` 取值：`idle` / `working` / `waiting_for_user` / `paused` / `error`。

HUD 是投影，不是真相源；真相源是 workspace 的 `session_events` 与 Task 状态。

## Schedule

```http
GET /api/v1/workspaces/{workspace_id}/agent/schedule
PUT /api/v1/workspaces/{workspace_id}/agent/schedule
```

GET 返回裸 JSON：

| 字段 | 说明 |
|---|---|
| `enabled` | 是否启用定时唤醒 |
| `intervalSeconds` | 唤醒间隔 |
| `prompt` | 本轮提示词；空则使用默认职责 / `HEARTBEAT.md` / 巡检技能 |
| `nextWakeAt` / `lastWakeAt` / `lastOutcome` | 调度状态 |
| `permissionMode` | 当前策略模式（只读展示；修改走 `/agent/policy`） |
| `suppressionMode` | `off` / `shadow` / `canary` / `enforce` |
| `reconciliationSeconds` | 对账窗口 |
| `suppressionConfigVersion` | 配置版本 |

PUT 请求体（camelCase，全部可选）：

```json
{
  "enabled": true,
  "intervalSeconds": 300,
  "prompt": "按巡检技能执行本轮检查"
}
```

约束：

- `intervalSeconds` 有最小/最大值，越界返回 400 problem。
- 写 Schedule 需要 workspace 写权限。
- 修改权限模式不走这里，走 `PUT /agent/policy`。
- `suppressionMode` 属于高级灰度开关，默认 `off`；开启前先读 [Assistant Suppression](/dev/assistant-suppression)。

## Task

Task 是 Harness 的持久工作单元。前端通常通过 chat/session 间接使用；自动化或外部集成可直接调用。

### 创建

```http
POST /api/v1/workspaces/{workspace_id}/agent/tasks
Content-Type: application/json

{ "text": "检查 3 号楼所有离线设备并给出摘要" }
```

### 列表 / 详情

```http
GET /api/v1/workspaces/{workspace_id}/agent/tasks?limit=50&offset=0
GET /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}
```

列表返回信封，`result = { tasks, limit, offset }`。

### 事件与流

```http
GET /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/events?limit=100&before=<seq>
GET /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/stream?after=<seq>
```

- `/events` 返回有界事件页，`before` 是向前翻页游标。
- `/stream` 是 SSE；断线后用最后收到的 `seq` 作为 `after` 续传。

### 控制

```http
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/pause
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/resume
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/cancel
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/jobs/{job_id}/stop
```

### 审批与对账

```http
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/approvals/{approval_id}/approve
POST /api/v1/workspaces/{workspace_id}/agent/tasks/{task_id}/approvals/{approval_id}/reject
POST /api/v1/workspaces/{workspace_id}/agent/effects/{effect_id}/reconcile
```

`reconcile` 用于 `unknown` 状态：提交人工对账结论，不重新执行动作。

### Run

```http
GET /api/v1/workspaces/{workspace_id}/agent/runs
POST /api/v1/workspaces/{workspace_id}/agent/runs/{run_id}/ack
```

## Watch

设备/属性条件值守。命中后不单独开 Turn，随下一次定时巡检并入。

```http
POST /api/v1/workspaces/{workspace_id}/watch-rules
GET  /api/v1/workspaces/{workspace_id}/watch-rules
DELETE /api/v1/workspaces/{workspace_id}/watch-rules/{rule_id}
```

创建请求：

```json
{
  "condition": {
    "type": "property",
    "thing_id": "thing-abc",
    "property": "temperature",
    "op": "gt",
    "value": 80
  },
  "persistent": true,
  "timeoutSecs": 600
}
```

约束：

- 每 workspace 活跃 watch 上限 20。
- `timeoutSecs` 默认 600，上限 3600。
- `condition` 必须能反序列化为 `WatchCondition`，否则 400。
- 规则持久化在 workspace DB；内存注册表失败不影响下一次启动重织。

## 策略

```http
GET /api/v1/workspaces/{workspace_id}/agent/policy
PUT /api/v1/workspaces/{workspace_id}/agent/policy
```

需要 workspace admin。请求/响应：

```json
{
  "permissionMode": "ask",
  "allowedActions": ["snapshot", "read_property"],
  "deniedActions": [],
  "maxActionsPerRun": 20,
  "maxActionsPerHour": 200
}
```

`permissionMode` 支持 `read_only` / `ask` / `full_access`。旧值 `off` / `diagnose` 会归一为 `read_only`，`act` 归一为 `ask`。`full_access` 只免除逐次审批，不绕过联锁、e-stop、Effect 与 unknown 对账。

## 会话与聊天

### 聊天流

```http
POST /api/v1/chat/stream
Content-Type: application/json

{
  "agent_id": "agent-id",
  "session_key": "agent:<workspace_id>:<agent_id>/<session_uuid>",
  "message": "检查所有离线设备"
}
```

返回 SSE。`run_id` 由服务端生成，客户端从首个事件读取，用于 `POST /api/v1/chat/abort`。

### 会话

```http
GET    /api/v1/chat/sessions?limit=100
POST   /api/v1/chat/sessions/{session_key}/label
DELETE /api/v1/chat/sessions/{session_key}
GET    /api/v1/chat/sessions/{session_key}/events?after=0&limit=200
GET    /api/v1/chat/sessions/{session_key}/events/stream?after=0
GET    /api/v1/chat/sessions/{session_key}/todos
PUT    /api/v1/chat/sessions/{session_key}/permission
POST   /api/v1/chat/sessions/{session_key}/questions/{question_id}/answer
POST   /api/v1/chat/sessions/{session_key}/approvals/{approval_id}/answer
```

`session_key` 含 `:` 和 `/`，作为路径参数时必须 URL 编码。

### 技能

```http
GET    /api/v1/agents/skills
POST   /api/v1/agents/skills
GET    /api/v1/agents/skills/{name}
PUT    /api/v1/agents/skills/{name}
DELETE /api/v1/agents/skills/{name}
```

### 工作区文件

```http
GET    /api/v1/agents/{id}/files
GET    /api/v1/agents/{id}/files/{filename}
PUT    /api/v1/agents/{id}/files/{filename}
DELETE /api/v1/agents/{id}/files/{filename}
```

`{id}` 为兼容保留的 agent 路径参数；实际 workspace 由 JWT / `WorkspaceScope` 解析。可读写 `IDENTITY.md`、`SOUL.md`、`AGENTS.md`、`USER.md`、`TOOLS.md`、`MEMORY.md`、`HEARTBEAT.md`、`BOOTSTRAP.md`。`TURN_BRIEF.md` 与 `skills/*.md` 直接位于工作区目录，当前通过文件编辑管理。

## 记忆

```http
GET  /api/v1/workspaces/memories?agent_id=<id>
GET  /api/v1/workspaces/memories/queue?agent_id=<id>
POST /api/v1/workspaces/memories/queue/{queue_id}/resolve
PUT  /api/v1/workspaces/memories/{memory_id}/pin
POST /api/v1/workspaces/memories/profile/compile
POST /api/v1/workspaces/memories/digest/weekly
```

记忆端点通过 `WorkspaceScope` 从 JWT / 请求上下文解析 workspace，不需要在路径里传 workspace id。

## Harness 观测

```http
GET  /api/v1/workspaces/{workspace_id}/harness/overview
GET  /api/v1/workspaces/{workspace_id}/harness/main/{task_id}/subagents
GET  /api/v1/workspaces/{workspace_id}/harness/supervisor
POST /api/v1/workspaces/{workspace_id}/harness/supervisor/dead-wakes/{task_id}/retry
GET  /api/v1/workspaces/{workspace_id}/harness/compaction
```

这些端点用于运维与调试：Task 概览、子代理、死 wake 重试、上下文压缩对账。

## 错误

- 信封端点：`{ "code": <非0>, "msg": "...", "result": null }`。
- problem 端点（如 Schedule 参数错误）：`application/problem+json`，带稳定 `code` 字段。
- 权限不足：403；workspace 不存在：404；状态冲突：409；存储不可用：503。

## 延伸阅读

- [Harness 模型](/guide/harness)
- [AI 助手](/guide/assistant)
- [REST API](/api/)
- [Assistant Suppression](/dev/assistant-suppression)
