# REST API

TinyIoTHub 提供 REST API，覆盖认证、物管理、告警、事件、工作空间、Assistant Harness 与系统管理。

## 基础信息

| 项目 | 说明 |
|---|---|
| Base URL | `http://localhost:3002/api/v1` |
| 认证 | JWT Bearer Token（MCP 使用 `X-API-Key`） |
| 响应 | 标准信封，部分实时/运维端点为裸 JSON 或 SSE |
| 作用域 | 所有管理端点按 workspace 隔离 |

## 响应格式

### 标准信封

```json
{
  "code": 0,
  "msg": "",
  "result": {}
}
```

| 字段 | 说明 |
|---|---|
| `code` | `0` 成功；非 0 错误码 |
| `msg` | 错误信息，成功时为空 |
| `result` | 数据；错误时为 `null` |

### 裸 JSON / SSE

HUD、Schedule、会话事件流等端点为裸 JSON / SSE，不包信封；错误时直接使用 HTTP 状态码。

### RFC 9457 problem

部分写接口（例如 Schedule 参数错误）返回：

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "code": "suppression_config_invalid",
  "detail": "..."
}
```

## 认证

```http
POST /api/v1/auth/login
Content-Type: application/json

{ "username": "admin", "password": "admin123" }
```

响应：

```json
{
  "code": 0,
  "msg": "",
  "result": {
    "access_token": "eyJ...",
    "token_type": "Bearer",
    "expires_in": 10800,
    "user_info": { "id": "...", "username": "admin", "name": "Administrator" }
  }
}
```

后续请求：

```http
Authorization: Bearer <access_token>
```

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/auth/login` | 登录 |
| `POST` | `/auth/logout` | 登出 |
| `GET` | `/auth/session` | 当前会话 |
| `POST` | `/auth/token/refresh` | 刷新 token |
| `POST` | `/auth/sms/send` | 发送短信验证码 |
| `POST` | `/auth/sms/login` | 短信登录 |
| `GET` | `/auth/social/wechat/qrcode` | 微信扫码登录 |

## 物（Thing）

> `/api/v1/devices/**` 已整体移除（410）。管理面用 `/things`，运行时数据面用 `/things/admin/{id}/...`。

### 管理面

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/things` | 列表；支持 `thing_type`、`parent_id`、`tags`、`q`、`limit`、`offset` |
| `POST` | `/things` | 创建 |
| `GET` | `/things/{id}` | 详情 |
| `PUT` | `/things/{id}` | 更新 |
| `DELETE` | `/things/{id}` | 删除 |
| `GET` | `/things/{id}/profile` | 画像（属性/事件/动作/知识 + 摘要） |
| `GET` | `/things/{id}/ontology` | 本体定义 |
| `GET` | `/things/{id}/tree?depth=3` | 子树 |
| `GET/PUT` | `/things/{id}/position` | 坐标 |
| `POST` | `/things/{id}/actions/{name}/invoke` | 调用动作 |
| `POST` | `/things/{id}/actions/{name}/confirm` | 确认动作 |
| `POST` | `/things/import/dtdl` | 导入 DTDL |
| `POST` | `/things/import/wot` | 导入 WoT |
| `GET` | `/things/templates/{id}/export/dtdl` | 导出 DTDL |
| `GET` | `/things/resources/unassigned` | 未关联知识资源 |
| `POST` | `/things/{id}/resources` | 关联知识资源 |
| `DELETE` | `/things/{id}/resources/{rid}` | 解除关联 |

创建示例：

```http
POST /api/v1/things
Authorization: Bearer <token>
Content-Type: application/json

{
  "name": "3F-空调机组-01",
  "thing_type": "device",
  "parent_id": "floor-3-id",
  "driver_name": "simulator",
  "tags": "3号楼,空调",
  "driver_options": "{\"interval\":1000}"
}
```

### 运行时数据面

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET/POST` | `/things/admin/{id}/properties` | 属性列表 / 创建 |
| `PUT/DELETE` | `/things/admin/{id}/properties/{pid}` | 更新 / 删除属性定义 |
| `PUT` | `/things/admin/{id}/properties/{pid}/value` | 写属性值 |
| `GET` | `/things/admin/{id}/status` | 在线状态 |
| `GET` | `/things/admin/{id}/metrics` | 性能指标 |
| `GET` | `/things/admin/{id}/performance` | 性能详情 |
| `GET/POST` | `/things/admin/{id}/traces` | 追踪记录 |
| `GET` | `/things/admin/{id}/traces/statistics` | 追踪统计 |
| `POST` | `/things/admin/{id}/traces/clear` | 清理追踪 |
| `GET` | `/things/admin/overview` | 系统概览 |
| `GET` | `/things/admin/distribution` | 分布统计 |
| `GET` | `/things/admin/quick` | 快速列表 |

## 驱动与模板

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/drivers` | 驱动列表 |
| `GET` | `/drivers/names` | 驱动名 |
| `GET` | `/drivers/{name}` | 驱动详情 |
| `GET` | `/drivers/{name}/config` | 配置参数 |
| `GET` | `/drivers/{name}/supported` | 是否支持 |
| `POST` | `/drivers/install` | 安装动态驱动 |
| `GET` | `/drivers/declarations` | 驱动声明 |
| `GET` | `/driver-health/drivers` | 驱动健康 |
| `GET` | `/device-templates` | 物模板列表 |
| `GET` | `/device-templates/{id}` | 模板详情 |
| `GET` | `/device-templates/categories` | 模板分类 |
| `POST` | `/device-templates/{id}/validate` | 验证输入 |
| `POST` | `/device-templates/{id}/preview` | 预览创建 |
| `GET` | `/marketplace/templates` | 市场模板 |
| `POST` | `/marketplace/templates/{name}/install` | 安装市场模板 |

## 告警

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/alarms` | 列表 |
| `GET` | `/alarms/recent` | 最新告警 |
| `GET` | `/alarms/statistics` | 统计 |
| `GET` | `/alarms/{id}` | 详情 |
| `PUT` | `/alarms/{id}/acknowledge` | 确认 |
| `PUT` | `/alarms/{id}/resolve` | 解决 |
| `POST` | `/alarms/batch/acknowledge` | 批量确认 |
| `POST` | `/alarms/batch/resolve` | 批量解决 |
| `GET/POST` | `/alarm-rules` | 规则列表 / 创建 |
| `GET/PUT/DELETE` | `/alarm-rules/{id}` | 规则详情 / 更新 / 删除 |
| `POST` | `/alarm-rules/{id}/toggle` | 启用 / 禁用 |

## 事件

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/events` | 事件列表 |
| `POST` | `/events` | 创建事件 |
| `GET` | `/events/real-time` | 实时事件 |
| `GET` | `/events/real-time/status` | 实时状态摘要 |
| `POST` | `/events/real-time/{id}/acknowledge` | 确认事件 |
| `GET` | `/events/overview` | 事件概览 |
| `GET` | `/events/sse` | SSE 订阅（JWT） |
| `GET` | `/events/sse/token` | SSE 订阅（`?sse_token=`） |
| `POST` | `/auth/token/sse-token` | 生成 SSE token |

## 工作空间与资源

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET/POST` | `/workspaces` | 列表 / 创建 |
| `GET/PUT/DELETE` | `/workspaces/{id}` | 详情 / 更新 / 删除 |
| `POST` | `/workspaces/{id}/things` | 分配物 |
| `GET/POST` | `/workspaces/{id}/resources` | 知识资源 |
| `POST` | `/workspaces/{id}/resources/upload` | 上传资源 |
| `GET/PUT/DELETE` | `/workspaces/{id}/resources/{rid}` | 资源详情 / 更新 / 删除 |

## Assistant Harness

HUD、Schedule、Task、审批、watch、策略、记忆等端点见 [Harness API](/api/harness)。

## MCP

内嵌 MCP Server 见 [MCP Server](/api/mcp)。

## 系统与监控

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | 健康检查（纯文本 `OK`） |
| `GET` | `/monitoring/health` | 系统健康 |
| `GET` | `/system/features` | 特性开关 |
| `GET/POST` | `/system/system` | 系统配置 |
| `GET/POST` | `/system/network` | 网络配置 |
| `GET/POST` | `/system/mqtt` | MQTT 配置 |
| `GET/POST` | `/system/tasks` | 系统任务 |
| `GET` | `/monitoring/metrics/system` | 系统指标 |
| `GET` | `/monitoring/metrics/things` | 物指标 |
| `GET` | `/monitoring/dashboard/stats` | 仪表盘统计 |
| `GET` | `/monitoring/logs` | 日志 |

## 网关与心跳

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/gateway/pair` | 网关配对 |
| `POST` | `/heartbeat` | 上报心跳 |
| `GET` | `/heartbeat` | 查询心跳 |
| `GET/PUT` | `/heartbeat/config` | 心跳配置 |

## 分页与过滤

- 列表端点通常支持 `limit` / `offset`；默认与上限以各端点为准。
- 物列表支持 `thing_type`、`parent_id`、`tags`、`q`。
- 告警列表支持 `status`、`level`、`start_time`、`end_time`。
- 事件列表支持物、时间范围、级别等过滤。

## 错误码

| HTTP | 含义 |
|---|---|
| 400 | 参数错误 |
| 401 | 未认证 / token 过期 |
| 403 | 无权限 / 跨 workspace |
| 404 | 资源不存在 |
| 409 | 状态冲突 |
| 410 | 端点已移除（旧 `/devices`） |
| 429 | 频率限制 |
| 500 | 内部错误 |
| 503 | 依赖不可用（存储 / Task runtime） |

## 延伸阅读

- [Harness API](/api/harness)
- [MCP Server](/api/mcp)
- [MQTT 协议](/api/mqtt)
- [物管理](/guide/devices)
- [告警管理](/guide/alarms)
