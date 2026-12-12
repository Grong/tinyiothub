# 配置系统架构

TinyIoTHub 的配置是**构造注入**的普通值，不是进程级全局。这个约束来自 G6 裁决：禁止新增 `OnceLock`/`lazy_static` 形式的配置全局，配置在启动时加载一次，随 `AppState` 传给各域。

## 单一事实源

| 内容 | 位置 |
|---|---|
| 配置结构、默认值、校验 | `crates/core/src/config.rs` |
| 文件 + 环境变量加载 | `apps/cloud/src/shared/config/mod.rs` |
| 示例配置 | `app_settings.example.toml` |
| 启动注入 | `apps/cloud/src/main.rs` → `AppState::new(..., &settings)` |

`ApplicationSettings` 是根结构，包含：

```
server · database · mqtt · logging · security · network · device
monitoring · features · environment · marketplace · sms · social
event · harmonyos · redis · agent · minimax · seed
```

## 加载流程

```
默认值（serde default）
        ↓
app_settings.toml（存在则覆盖）
        ↓
环境变量 TINYIOTHUB__*（最高优先级）
        ↓
ApplicationSettings
        ↓
validate()
        ↓
AppState 构造注入
```

代码：

```rust
let settings: ApplicationSettings = Config::builder()
    .add_source(File::with_name("app_settings").required(false))
    .add_source(Environment::with_prefix("TINYIOTHUB").separator("__").try_parsing(true))
    .build()?
    .try_deserialize()?;
settings.validate()?;
```

没有命令行参数层。没有全局 `get()`。

## 环境变量

格式：

```
TINYIOTHUB__SECTION__KEY
```

- 双下划线表示嵌套；
- 大小写不敏感（`config` crate 行为）；
- 值会尝试按 TOML 解析：`true` / `false`、数字、数组；
- 数组用 TOML/JSON 形式：`TINYIOTHUB__SERVER__CORS_ORIGINS='["https://a.com"]'`。

示例：

```bash
TINYIOTHUB__SERVER__PORT=8080
TINYIOTHUB__DATABASE__URL=/data/tinyiothub.db
TINYIOTHUB__SECURITY__JWT__SECRET='...'
TINYIOTHUB__MQTT__PRIMARY__HOST=mqtt.example.com
TINYIOTHUB__MQTT__PRIMARY__USERNAME=iot
TINYIOTHUB__MQTT__PRIMARY__PASSWORD=...
TINYIOTHUB__SEED__DEMO_DATA=false
```

## 校验

`ApplicationSettings::validate()` 当前只做四项检查：

| 检查 | 失败结果 |
|---|---|
| `security.jwt.secret.len() >= 32` | 拒绝启动 |
| secret 不含 `your-secret-key` / `change-this` | 拒绝启动 |
| `server.port != 0` | 拒绝启动 |
| `database.url` 非空 | 拒绝启动 |

其余字段由类型系统与 serde 负责：端口是 `u16`，连接数是整数，枚举值非法会反序列化失败。没有额外的“范围校验函数”。

## 注入与访问

启动时：

```rust
let settings = config::load_configuration()?;
let app_state = AppState::new(device_cache, db_pool, &settings);
```

各域在构造时拿配置切片，不读全局，也不从 `AppState` 里翻配置：

```rust
// 组合根：把需要的切片交给 service
let svc = MyService::new(state.db.clone(), settings.agent.clone());

// service：只依赖自己需要的配置值
pub struct MyService {
    db: Arc<Db>,
    agent: AgentSettings,
}
```

`AppState` 是唯一共享状态；不要新建 Repository 或第二套配置入口。

## 新增配置项

1. 在 `crates/core/src/config.rs` 的对应结构体加字段；
2. 给默认值（`#[serde(default = "...")]` 或 `Default` 实现）；
3. 在 `app_settings.example.toml` 加示例；
4. 在文档表格中补一行；
5. 如果配置影响启动，把校验加到 `validate()`；
6. 不要在 handler 里直接读环境变量；
7. 不要为单次使用新增配置键。

## 常见陷阱

### 配置文件相对工作目录

`File::with_name("app_settings")` 相对**进程工作目录**。从 `apps/cloud/` 启动不会读到仓库根目录的配置。统一从仓库根目录 `cargo run -p tinyiothub-cloud`，或在部署目录放配置。

### `[llm]` 是必需的

`AppState::new` 在创建模型 provider 时会 `expect` `[llm]` 存在，并解析 `llm.default`。缺少该节会启动失败；`auth_token` 为空则服务可启动但模型不可用。多个 provider 时 `default` 必填。

### 示例文件不是生产配置

`app_settings.example.toml` 里 `demo_data = true`、JWT secret 为空、token 为空。生产必须替换；JWT secret 不合规会直接拒绝启动。

### 不要用 `TINYIOTHUB__PROJECT_ROOT` 代替工作目录

`TINYIOTHUB__PROJECT_ROOT` 只影响 Agent workspace 路径解析（`data/agents` 等），不改变 `app_settings.toml` 的相对读取位置。

### 敏感值不要进 TOML

JWT secret、模型 token、MQTT 密码、短信/社交密钥都建议用环境变量或 secret 管理注入，避免进入镜像与版本库。

## 配置与 Harness

Harness 的运行参数不完全在 `app_settings.toml`：

| 参数 | 位置 |
|---|---|
| 模型 provider | `[llm]` |
| 记忆 / 压缩 | `[agent]` |
| 定时间隔 / 提示词 / suppression | workspace 的 `agent/schedule` API |
| 权限模式 / 动作白名单 | workspace 的 `agent/policy` API |
| 技能与身份 | workspace 文件（`skills/*.md`、`IDENTITY.md` 等） |

这样每个 workspace 可以有不同的职责、节奏与权限，而不需要改进程配置。

## 延伸阅读

- [配置说明](/getting-started/configuration)
- [架构总览](/technical/architecture)
- [Harness 模型](/guide/harness)
