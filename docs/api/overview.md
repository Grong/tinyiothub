# API 总览

本页是 REST API 的高层索引。端点、请求/响应示例和错误码以以下页面为准：

- [REST API](/api/) — 认证、物、驱动、告警、事件、工作空间、系统
- [Harness API](/api/harness) — HUD、Schedule、Task、审批、watch、策略、记忆
- [MCP Server](/api/mcp) — 内嵌 MCP 端点与工具
- [MQTT 协议](/api/mqtt) — 网关配对、主题、消息格式

## 基础约定

```
Base URL:  http://localhost:3002/api/v1
认证:      Authorization: Bearer <JWT>
响应:      { "code": 0, "msg": "", "result": ... }
```

部分实时/运维端点返回裸 JSON 或 SSE；参数错误可能返回 `application/problem+json`。

## 端点分组

| 分组 | 前缀 | 说明 |
|---|---|---|
| 认证 | `/auth` | 登录、登出、会话、刷新、短信、社交登录 |
| 物 | `/things` | 物的 CRUD、画像、本体、树、动作、导入导出、资源 |
| 物数据面 | `/things/admin` | 属性、状态、追踪、性能、概览 |
| 驱动 | `/drivers` · `/driver-health` | 驱动清单、声明、安装、健康 |
| 模板/市场 | `/device-templates` · `/marketplace` | 物模板与市场 |
| 告警 | `/alarms` · `/alarm-rules` | 告警与规则 |
| 事件 | `/events` | 事件查询、实时、SSE |
| 工作空间 | `/workspaces` | 工作空间、资源、成员 |
| Assistant | `/workspaces/{id}/agent` · `/chat` · `/agents` | HUD、Schedule、Task、聊天、技能、记忆 |
| MCP | `/api/v1/mcp` | JSON-RPC 工具调用 |
| 系统 | `/system` · `/monitoring` | 配置、健康、指标、日志 |
| 网关 | `/gateway` · `/heartbeat` | 配对与心跳 |

## 破坏性变更

- `/api/v1/devices/**` 已整体移除（410）。管理面用 `/api/v1/things`，数据面用 `/api/v1/things/admin/{id}/...`。
- 旧的 `auth` 模块路径已统一到 `/api/v1/auth`。
- 管理面的 `commands` 已更名为 `actions`，但传输层仍叫 command。

## 快速验证

```bash
# 健康检查
curl http://localhost:3002/api/health

# 登录
curl -X POST http://localhost:3002/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}'

# 物列表
curl -H "Authorization: Bearer $TOKEN" \
  http://localhost:3002/api/v1/things

# HUD
curl -H "Authorization: Bearer $TOKEN" \
  http://localhost:3002/api/v1/workspaces/$WORKSPACE_ID/agent/hud
```
