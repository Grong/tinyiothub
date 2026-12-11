# 配置说明

TinyIoTHub 使用单一 TOML 文件 + 环境变量覆盖。没有命令行参数层。

## 配置文件位置

| 内容 | 位置 |
|---|---|
| 后端配置 | 进程工作目录下的 `app_settings.toml` |
| 配置示例 | 仓库根目录 `app_settings.example.toml` |
| 前端开发代理 | `web/vite.config.ts`（`server.proxy`） |
| 数据目录 | `data/`（SQLite、Agent workspace、备份） |
| 日志目录 | `logs/` |

从仓库根目录启动时，配置就是根目录的 `app_settings.toml`。从其他目录启动时，需要把配置放到该目录，或用 `TINYIOTHUB__PROJECT_ROOT` 等环境变量覆盖路径。

## 加载顺序

从低到高：

1. 代码中的默认值（serde default）
2. `app_settings.toml`
3. 环境变量

环境变量格式：

```
TINYIOTHUB__SECTION__KEY=value
```

双下划线表示嵌套，值会尝试按 TOML/JSON 解析（布尔、数字、数组）。示例：

```bash
TINYIOTHUB__SERVER__PORT=8080
TINYIOTHUB__DATABASE__URL=/data/tinyiothub.db
TINYIOTHUB__SECURITY__JWT__SECRET='a-random-secret-at-least-32-characters'
TINYIOTHUB__SEED__DEMO_DATA=true
TINYIOTHUB__SERVER__CORS_ORIGINS='["https://example.com"]'
```

## 基本配置

```toml
[server]
host = "0.0.0.0"
port = 3002
static_files_dir = "wwwroot"
upload_dir = "uploads"
enable_cors = true
cors_origins = ["*"]
max_connections = 1000
request_timeout_secs = 30
```

`cors_origins` 为 `["*"]` 时允许任意来源；生产环境建议改为明确域名。

> SPA 静态文件当前固定从工作目录下的 `wwwroot/` 读取；`static_files_dir` 仍保留在配置结构中，但不要依赖它改变托管目录。

## 数据库

```toml
[database]
url = "./data/tinyiothub.db"
max_connections = 10
min_connections = 1
connect_timeout_secs = 30
auto_migrate = true
```

- 相对路径相对进程工作目录。
- `auto_migrate = true` 时启动执行迁移；迁移前自动备份到 `data/backups/`。
- 单实例运行：同一数据库只允许一个写入进程。

## 安全

```toml
[security.jwt]
secret = "replace-with-a-random-secret-at-least-32-characters"
expiration_secs = 10800
issuer = "iot-edge"
audience = "iot-edge-users"
algorithm = "HS256"

[security.session]
timeout_secs = 10800
max_concurrent_sessions = 5

[security.rate_limiting]
enabled = true
requests_per_minute = 60
auth_requests_per_minute = 10
```

校验规则：

- `security.jwt.secret` 至少 32 个字符；
- 不能包含 `your-secret-key` 或 `change-this`；
- `server.port` 不能为 0；
- `database.url` 不能为空。

## MQTT

```toml
[mqtt.primary]
host = "mqtt.example.com"
port = 1883
use_tls = false
connect_timeout_secs = 30
keep_alive_secs = 60

[mqtt.secondary]        # 可选
host = "mqtt-backup.example.com"
port = 1883

[mqtt.client]
client_id = "iot-edge"
clean_session = true
auto_reconnect = true
max_reconnect_attempts = 5
reconnect_delay_secs = 5
message_queue_size = 1000

[mqtt.topics]
prefix = "gateway"
heartbeat = "heartbeat"
device_registration = "device_regist"
command = "command"
data_upload = "data"
alarm = "alarm"
publish_qos = 1
subscribe_qos = 1
```

`username` / `password` 建议走环境变量：

```bash
TINYIOTHUB__MQTT__PRIMARY__USERNAME=...
TINYIOTHUB__MQTT__PRIMARY__PASSWORD=...
```

## Agent 与模型

```toml
[agent]
memory_backend = "sqlite"
observer_backend = "log"
max_messages_before_compact = 50
enable_compaction = true

[llm]
default = "minimax"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = "your-model-provider-token"
model = "MiniMax-M2.7-highspeed"

# 任何 OpenAI 兼容服务都能作为一个 provider：
# [llm.providers.strata]
# base_url = "http://192.168.3.102:47832/v1"
# auth_token = ""
# model = "iq3_s"
# context_window = 131072
```

- `[llm]` 必须至少配置一个 provider，否则启动失败。
- `default` 省略时要求 `llm.providers` 里恰好一个；多个 provider 必须显式写 `default`。
- `default` 指向不存在的 provider 时启动失败。
- `auth_token` 为空时服务可启动，但模型调用不可用。
- 每个 provider 支持 `context_window`、`tokenize_url`、`counting_method`（上下文预算测量用）。
- 环境变量覆盖：`TINYIOTHUB__LLM__DEFAULT`、`TINYIOTHUB__LLM__PROVIDERS__<NAME>__AUTH_TOKEN` 等。
- `[agent.system_prompts]` 可覆盖默认 prompt 目录与 persona，详见 `crates/core/src/config.rs`。

## 种子数据

```toml
[seed]
demo_data = false
```

- 系统种子（admin、RBAC、内置模板、默认租户）始终执行。
- 演示种子（演示设备、属性、事件、告警）受 `demo_data` 控制，**默认 false**。
- 示例文件 `app_settings.example.toml` 为开发方便设为 true；生产部署请改回 false。
- 种子逻辑在 `crates/db/src/seed.rs`，幂等。

## 日志

```toml
[logging]
level = "info"
console_enabled = true
file_enabled = true
file_path = "logs/app.log"
max_file_size_mb = 10
max_files = 5
format = "text"
structured = false
```

运行时可覆盖 `RUST_LOG`。

## 其他配置节

| 配置节 | 用途 |
|---|---|
| `[monitoring]` | 健康检查、指标、告警检查间隔 |
| `[features]` | 实验特性、调试、开发工具开关 |
| `[environment]` | `name = "development" / "production"` |
| `[sms]` / `[social]` | 短信与第三方登录（可选） |
| `[marketplace]` | 市场服务地址（可选） |
| `[redis]` | Redis 连接（可选） |
| `[harmonyos]` | 鸿蒙适配开关 |

完整字段与默认值见 `crates/core/src/config.rs` 与 `app_settings.example.toml`。

## 前端开发代理

`web/vite.config.ts`：

```ts
server: {
  port: 5173,
  proxy: {
    "/api": { target: "http://localhost:3002", changeOrigin: true },
    "/v1": { target: "http://localhost:3002", changeOrigin: true },
    "/uploads": { target: "http://localhost:3002", changeOrigin: true },
  },
}
```

前端没有独立的 `.env` 配置文件；构建时通过 Vite 环境变量控制端到端测试端口。

## 生产检查清单

- [ ] `security.jwt.secret` 已替换为随机值，且不进入版本库
- [ ] `[llm.providers.<name>] auth_token` 通过环境变量注入
- [ ] `[seed] demo_data = false`
- [ ] `database.url` 指向持久化目录
- [ ] `cors_origins` 收敛到实际域名
- [ ] 反向代理启用 HTTPS
- [ ] `data/` 与 `logs/` 已挂载到持久化卷
- [ ] 只运行一个实例

## 延伸阅读

- [安装部署](/getting-started/installation)
- [单进程部署](/deployment/single-process)
- [配置系统架构](/technical/configuration/configuration-system)
