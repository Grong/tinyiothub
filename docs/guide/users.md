# 用户与权限

TinyIoTHub 使用 RBAC + workspace 隔离：用户属于租户，租户下可以有多个 workspace，业务数据按 workspace 隔离。

## 内置角色

| 角色 | 权限 |
|---|---|
| 系统管理员 (`role-admin`) | 全部权限：物、用户、系统、事件审计 |
| 操作员 (`role-operator`) | 物读写、事件读写、告警处理 |
| 查看者 (`role-viewer`) | 只读物与事件 |

可以创建自定义角色并分配权限。

## 用户操作

### 创建用户

1. 进入「用户管理」页面（仅管理员可见）。
2. 点击「新建用户」。
3. 填写用户名、密码、邮箱、角色。
4. 保存。

创建后系统会确保用户关联默认租户，并为其创建独立 workspace（幂等）。

### 修改密码

用户可在「系统设置」修改自己的密码；管理员可在用户编辑页重置。

密码策略在 `app_settings.toml`：

```toml
[security.password_policy]
min_length = 8
require_uppercase = true
require_lowercase = true
require_numbers = true
require_special_chars = false
```

### 启用 / 禁用

禁用用户后无法登录，但历史数据保留。

## 角色与权限

| 权限 | 管理员 | 操作员 | 查看者 |
|---|:---:|:---:|:---:|
| 物读取 | ✓ | ✓ | ✓ |
| 物写入 | ✓ | ✓ | ✗ |
| 告警处理 | ✓ | ✓ | ✗ |
| 事件读取 | ✓ | ✓ | ✓ |
| 事件创建/更新 | ✓ | ✓ | ✗ |
| 用户管理 | ✓ | ✗ | ✗ |
| 系统配置 | ✓ | ✗ | ✗ |
| 事件审计 | ✓ | ✗ | ✗ |

API：

```http
GET  /api/v1/users
POST /api/v1/users
GET  /api/v1/users/roles
GET  /api/v1/users/permissions
```

## 会话

- 默认有效期 3 小时（`security.session.timeout_secs`）。
- JWT 过期后可用 refresh token 刷新。
- 会话数上限见 `security.session.max_concurrent_sessions`。

```http
POST /api/v1/auth/login
POST /api/v1/auth/logout
GET  /api/v1/auth/session
POST /api/v1/auth/token/refresh
```

## API Key

MCP 与外部集成使用 API Key，不使用 JWT：

```http
GET    /api/v1/api-keys
POST   /api/v1/api-keys
DELETE /api/v1/api-keys/{id}
```

API Key 绑定 workspace；创建时只显示一次，请立即保存。建议为每个客户端单独建 Key，写操作与只读操作分开。

## Workspace 隔离

- 物的名称、标签、告警、事件、知识资源都按 workspace 隔离。
- Assistant 的身份、记忆、会话、Harness 数据也按 workspace 隔离。
- 跨 workspace 访问返回 403 / 404，不泄露资源是否存在。
- 切换 workspace 通过顶部工作空间选择器；API 通过 JWT 中的 workspace 或 `WorkspaceScope` 解析。

## 安全建议

- 首次登录修改默认 `admin123`。
- 生产环境使用强 JWT secret，并通过环境变量注入。
- 最小权限分配：日常运维用操作员，不用管理员。
- 定期审查用户、角色和 API Key。
- 不要把 API Key、JWT 或设备凭据写进文档、日志或聊天。

## 延伸阅读

- [配置说明](/getting-started/configuration)
- [AI 助手](/guide/assistant)
- [MCP Server](/api/mcp)
