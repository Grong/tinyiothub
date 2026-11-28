# MCP Server

TinyIoTHub 内嵌 Model Context Protocol 服务，Claude Desktop、Cursor 等 MCP 客户端可以直接连接，把物、告警、驱动和定时任务当作工具使用。

## 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/v1/mcp` | JSON-RPC 2.0 统一端点 |
| `POST` | `/api/v1/mcp/tools/list` | 便捷列表端点（返回 `{ code, msg, result: { tools } }`） |
| `POST` | `/api/v1/mcp/tools/call` | 便捷调用端点（body 为 `{ name, arguments }`） |

> 只有上面三个端点；没有 `/api/v1/mcp/sse`。MCP 使用普通 HTTP POST，不支持 SSE 传输。

## 认证

MCP **不使用 JWT**，使用 API Key：

```http
POST /api/v1/mcp
Content-Type: application/json
X-API-Key: mcp_xxxxxxxx
```

API Key 绑定 workspace，只在该 workspace 内生效。创建/管理：

```http
GET    /api/v1/api-keys
POST   /api/v1/api-keys
DELETE /api/v1/api-keys/{id}
```

在「系统设置 → API Key」页面可以创建。Key 只在创建时显示一次，请立即保存。

## 协议

### initialize

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize"
}
```

响应：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2024-11-05",
    "serverInfo": { "name": "tinyiothub", "version": "1.0.0" },
    "capabilities": { "tools": {} }
  }
}
```

### tools/list

```json
{ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }
```

响应 `result.tools` 是工具描述数组（name / description / inputSchema）。

### tools/call

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "get_thing",
    "arguments": { "thingId": "thing-abc" }
  }
}
```

成功返回 `result`，失败返回 HTTP 4xx/5xx 与 `{ code, msg, result: null }`。常见状态码：

| 状态码 | 含义 |
|---|---|
| 400 | 参数无效 |
| 401 | 缺少 / 无效 / 过期 API Key |
| 403 | Key 无权访问该 workspace 资源 |
| 404 | 工具不存在 |
| 429 | 频率限制 |
| 500 | 内部错误 |

## 工具

| 工具 | 用途 |
|---|---|
| `search_things` | 搜索物 |
| `get_thing` | 获取物详情 / 画像 |
| `read_properties` | 读取物属性 |
| `write_properties` | 写物属性 |
| `send_command` | 下发设备命令 / 动作 |
| `create_thing` | 创建物 |
| `delete_thing` | 删除物 |
| `alarm_list` | 查询告警 |
| `alarm_acknowledge` | 确认告警 |
| `alarm_rule_add` | 创建告警规则 |
| `list_drivers` | 列出驱动 |
| `test_driver` | 测试驱动连通性 |
| `list_schedules` | 列出定时任务 |
| `create_schedule` | 创建定时任务 |
| `update_schedule` | 更新定时任务 |
| `delete_schedule` | 删除定时任务 |

工具参数以 `tools/list` 返回的 `inputSchema` 为准。写入类工具同样经过 policy / approval / Effect 安全层；MCP 不是绕过审批的旁路。

## 客户端配置

### Claude Desktop

`claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "tinyiothub": {
      "url": "http://localhost:3002/api/v1/mcp",
      "headers": {
        "X-API-Key": "mcp_xxxxxxxx"
      }
    }
  }
}
```

### Cursor

在 MCP 设置里新增 HTTP Server，URL 填 `http://localhost:3002/api/v1/mcp`，Header 加 `X-API-Key`。

> 远程部署时把 `localhost:3002` 换成实际 HTTPS 域名；不要在浏览器或公开仓库里暴露 API Key。

## 安全建议

- 为每个客户端单独建 Key，便于吊销与审计。
- 只授予需要的 workspace。
- 写操作 Key 与只读 Key 分开。
- 定期轮换；删除不再使用的 Key。
- 生产环境走 HTTPS，不把 `/api/v1/mcp` 直接暴露在公网而不加反向代理与访问控制。

## 延伸阅读

- [REST API](/api/)
- [Harness API](/api/harness)
- [AGENTS.md](https://github.com/Grong/tinyiothub/blob/main/AGENTS.md)
