# 快速开始

本指南帮助你在本地跑起 TinyIoTHub：一个后端进程、一个 Lit 前端、一个内置 SQLite 数据库。

## 环境要求

### 后端

- **Rust**：1.95（仓库 `rust-toolchain.toml` 固定；MSRV 1.85，Edition 2024）
- **操作系统**：Linux、Windows；HarmonyOS 实验性
- **数据库**：SQLite（内置，自动迁移）
- **MQTT Broker**：可选；不接设备时不需要

### 前端

- **Node.js**：24+
- **pnpm**：10+
- **浏览器**：Chrome、Firefox、Safari、Edge

## 1. 准备配置

```bash
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

cp app_settings.example.toml app_settings.toml
```

编辑 `app_settings.toml`，至少设置：

```toml
[security.jwt]
secret = "replace-with-a-random-secret-at-least-32-characters"

[llm]
default = "minimax"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = "your-model-provider-token"
model = "MiniMax-M2.7-highspeed"
```

> JWT secret 少于 32 个字符或仍是示例值时，服务会拒绝启动。`[llm]` 节必须至少配置一个 provider，否则启动失败；`auth_token` 为空时服务可启动，但 AI 调用不可用。

开发时可选：

```toml
[seed]
demo_data = true
```

## 2. 开发模式（前后端分离）

### 启动后端

从**仓库根目录**运行，这样才会读到根目录的 `app_settings.toml`：

```bash
cargo run -p tinyiothub-cloud
```

后端监听 http://localhost:3002 。

### 启动前端

另开终端：

```bash
cd web
pnpm install
pnpm dev
```

前端访问 http://localhost:5173 。Vite 把 `/api`、`/v1`、`/uploads` 代理到 `http://localhost:3002`。

## 3. 生产模式（单进程）

```bash
# 1) 构建前端，产物在 dist/ui
cd web && pnpm install --frozen-lockfile && pnpm build && cd ..

# 2) 后端从 wwwroot/ 托管前端
rm -rf wwwroot && mkdir -p wwwroot
cp -R dist/ui/. wwwroot/

# 3) 构建并运行后端
cargo build --release -p tinyiothub-cloud
./target/release/tinyiothub-cloud
```

Windows：

```powershell
xcopy /E /I /Y dist\ui wwwroot
target\release\tinyiothub-cloud.exe
```

生产模式下后端直接托管前端页面（SPA），无需单独启动前端。数据库迁移已编译进二进制，启动时自动执行。

## 4. Docker

```bash
docker build -t tinyiothub:local .

docker run -d --name tinyiothub \
  -p 3002:3002 \
  -e TINYIOTHUB__SECURITY__JWT__SECRET='replace-with-a-random-secret-at-least-32-chars' \
  -e TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN='your-model-provider-token' \
  -v "$PWD/data:/app/data" \
  -v "$PWD/logs:/app/logs" \
  tinyiothub:local
```

完整栈见 [Docker 部署](/deployment/docker)。

## 访问服务

| 服务 | 地址 |
|---|---|
| Web 界面（开发） | http://localhost:5173/ |
| Web 界面（生产） | http://localhost:3002/ |
| 后端 API | http://localhost:3002/api/v1/ |
| 健康检查 | http://localhost:3002/api/health（纯文本 `OK`） |
| MCP Server | http://localhost:3002/api/v1/mcp（需 `X-API-Key`） |

## 默认账号

首次启动后使用：

- **用户名**：`admin`
- **密码**：`admin123`

> 建议首次登录后立即修改密码。

## 下一步

- [Harness 模型](/guide/harness) — 理解 Assistant、Session、Skill、安全边界
- [AI 助手](/guide/assistant) — 打开 HUD、配置调度、回答审批
- [编写 Skill](/guide/skills) — 把你的巡检场景写成技能
- [物管理](/guide/devices) — 建物、层级、属性/事件/操作
- [安装部署](/getting-started/installation) — Docker、手动、生产构建
- [配置说明](/getting-started/configuration) — 配置项、环境变量
