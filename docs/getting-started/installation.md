# 安装部署

本文档覆盖 TinyIoTHub 的几种部署方式。生产环境推荐 Docker；本地开发推荐前后端分离。

## 前置要求

| 方式 | 要求 |
|---|---|
| Docker | Docker 20.10+、Docker Compose 2.0+ |
| 手动构建 | Rust 1.95、Node.js 24、pnpm 10 |
| 运行 | SQLite 已内置；MQTT Broker 可选 |

## Docker 部署

### 本地完整栈

```bash
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

# 本地构建 API + 市场服务，不含 Nginx/TLS
docker compose -f deploy/docker/docker-compose.local.yml up --build
```

启动后访问 http://localhost:3002 。

### 生产 Compose

生产编排文件 `deploy/docker/docker-compose.yml` 包含：

| 服务 | 说明 |
|---|---|
| `tinyiothub-nginx` | Nginx 反向代理，暴露 80 / 443 / 8883 |
| `tinyiothub-api` | API + 前端，容器内 3002 |
| `tinyiothub-mqtt` | Eclipse Mosquitto，暴露 1883 / 9001 |
| `tinyiothub-docs` | 文档站点（可选） |
| `tinyiothub-marketplace` | 市场服务（可选） |
| `tinyiothub-certbot` | 证书续期（可选） |

部署前：

1. 准备 `deploy/docker/config/app_settings.toml`。
2. 准备 Nginx 配置与证书（`deploy/docker/nginx/`、`ssl/`）。
3. 设置环境变量：`JWT_SECRET`、`MQTT_USERNAME`、`MQTT_PASSWORD`。
4. 启动：

```bash
cd deploy/docker
docker compose up -d
```

端口、镜像与挂载以 `docker-compose.yml` 为准。

### 单容器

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

镜像内已包含 `wwwroot/`、`app_settings.toml`（来自示例）与启动所需文件；生产环境请挂载自己的配置。

## 手动部署

### 1. 安装依赖

```bash
# Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Node.js 24 + pnpm 10
corepack enable
corepack prepare pnpm@latest --activate
```

### 2. 克隆并配置

```bash
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

cp app_settings.example.toml app_settings.toml
# 编辑 app_settings.toml：security.jwt.secret、[llm.providers.<name>].auth_token
```

### 3. 构建

```bash
# 前端
cd web && pnpm install --frozen-lockfile && pnpm build && cd ..

# 静态文件放到后端读取的目录
rm -rf wwwroot && mkdir -p wwwroot
cp -R dist/ui/. wwwroot/

# 后端
cargo build --release -p tinyiothub-cloud
```

### 4. 运行

```bash
./target/release/tinyiothub-cloud
```

Windows：

```powershell
target\release\tinyiothub-cloud.exe
```

从仓库根目录启动，确保读取到 `app_settings.toml`。如果从其他目录启动，请把配置放到该目录，或用环境变量覆盖。

## 单实例约束

进程启动时会获取数据库实例锁。同一个数据库只允许一个写入进程；第二个进程会直接失败。不要用多个副本共享同一个 SQLite 文件做水平扩展。

## 验证部署

```bash
curl http://localhost:3002/api/health
# OK

curl -X POST http://localhost:3002/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}'
```

首次登录后请修改默认密码。

## 数据库迁移

迁移文件在 `crates/db/migrations/`，已编译进二进制。启动时自动执行：

- 迁移前自动备份到 `data/backups/`；
- 启动前执行 `foreign_key_check`；
- 迁移失败会中止启动，请按日志提示从备份恢复。

迁移是 DDL-only，种子数据在 `crates/db/src/seed.rs` 中幂等执行。

## 升级

1. 备份 `data/`（至少含 `tinyiothub.db` 与 `data/backups/`）。
2. 停止旧进程。
3. 替换二进制与 `wwwroot/`。
4. 启动新版本，等待迁移完成。
5. 访问 `/api/health` 与登录接口验证。

Harness 数据位于 `data/agents/<workspace>/harness/harness.db`，升级前一并备份。

## 鸿蒙系统

实验性支持，见 [鸿蒙部署](/deployment/harmonyos)。

## 延伸阅读

- [Docker 部署](/deployment/docker)
- [单进程部署](/deployment/single-process)
- [配置说明](/getting-started/configuration)
- [Harness 恢复手册](/runbooks/harness-recovery)
