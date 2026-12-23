# TinyIoTHub Docker 部署

本目录包含 Docker 镜像与 Compose 编排。完整说明见文档站 [Docker 部署](https://docs.tinyiothub.com/deployment/docker)。

## 目录

```
deploy/docker/
├── docker-compose.yml          # 生产栈：Nginx + API + Mosquitto (+ docs/marketplace)
├── docker-compose.local.yml    # 本地栈：API + marketplace（源码构建）
├── nginx/                      # Nginx 配置
├── mosquitto/                  # Mosquitto 配置
├── .env.example                # 环境变量示例
├── init-ssl.sh / renew-ssl.sh  # 证书
└── templates/                  # 挂载模板
```

## 快速开始

### 本地完整栈

```bash
cd deploy/docker
docker compose -f docker-compose.local.yml up --build
```

访问 http://localhost:3002 。

### 生产栈

1. 准备配置：

   ```bash
   mkdir -p config
   cp ../../app_settings.example.toml config/app_settings.toml
   ```

   再修改 `config/app_settings.toml`，并准备 `nginx/` 与证书。
2. 复制环境变量：

```bash
cd deploy/docker
cp .env.example .env
# 编辑 .env：JWT_SECRET、MQTT_USERNAME、MQTT_PASSWORD、UID/GID
```

3. 启动：

```bash
docker compose up -d
```

4. 验证：

```bash
curl -f https://your-domain/api/health
```

端口与镜像以 `docker-compose.yml` 为准。

## 单容器

```bash
# 仓库根目录
docker build -t tinyiothub:local .

docker run -d --name tinyiothub \
  -p 3002:3002 \
  -e TINYIOTHUB__SECURITY__JWT__SECRET='replace-with-a-random-secret-at-least-32-chars' \
  -e TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN='your-token' \
  -v "$PWD/data:/app/data" \
  -v "$PWD/logs:/app/logs" \
  tinyiothub:local
```

镜像内工作目录 `/app`，包含 `tinyiothub-cloud`、`wwwroot/`、`templates/` 与示例配置。

## 多架构

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t your-registry/tinyiothub:tag \
  --push .
```

构建参数与依赖见根目录 `Dockerfile`。运行镜像基于 Debian slim，不是 Alpine。

## 数据

| 容器路径 | 内容 |
|---|---|
| `/app/data` | SQLite、Agent workspace、迁移备份 |
| `/app/logs` | 日志 |
| `/app/templates` | 模板 |

`data/agents/<workspace>/harness/harness.db` 是 Harness 数据；升级前必须备份。

## 环境变量

后端使用 `TINYIOTHUB__SECTION__KEY` 格式，优先级高于 `app_settings.toml`：

```bash
TINYIOTHUB__DATABASE__URL=/app/data/tinyiothub.db
TINYIOTHUB__SECURITY__JWT__SECRET=...
TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN=...
TINYIOTHUB__MQTT__PRIMARY__HOST=tinyiothub-mqtt
TINYIOTHUB__MQTT__PRIMARY__USERNAME=...
TINYIOTHUB__MQTT__PRIMARY__PASSWORD=...
```

Compose 里的 `JWT_SECRET` / `MQTT_USERNAME` / `MQTT_PASSWORD` 由 `docker-compose.yml` 映射到上述 `TINYIOTHUB__*` 变量。

## 健康检查

```bash
curl -f http://localhost:3002/api/health
```

Compose 已配置 healthcheck。Nginx 层可加外部探测。

## 日志

```bash
docker compose logs -f tinyiothub-api
docker compose logs -f tinyiothub-nginx
docker compose logs -f tinyiothub-mqtt
```

## 升级

```bash
# 备份
tar czf tinyiothub-data-$(date +%F).tgz data

# 拉取/构建
docker compose pull
# 或 docker compose build

# 重启
docker compose up -d

# 验证
curl -f https://your-domain/api/health
```

迁移在启动时自动执行；失败会中止启动，按日志从备份恢复。

## OpenHarmony

ARM64 设备部署见 [鸿蒙部署](https://docs.tinyiothub.com/deployment/harmonyos) 与 `scripts/deploy-to-ohos.ps1`。

## 故障排查

| 现象 | 检查 |
|---|---|
| 容器启动即退出 | `docker compose logs tinyiothub-api`；JWT secret、`[llm]`、数据库权限、实例锁 |
| 前端 404 | 镜像内 `/app/wwwroot/index.html` 是否存在 |
| MQTT 连不上 | `TINYIOTHUB__MQTT__PRIMARY__HOST` 是否指向容器可达的 broker |
| 端口冲突 | 生产对外端口在 Nginx；API 仅容器内 3002 |
| 权限错误 | 挂载目录 UID/GID 与容器用户不一致 |

## 安全

- 不把 `.env`、证书、token 提交到版本库。
- 生产必须替换 JWT secret 与默认密码。
- `/mcp`、API 通过 HTTPS 暴露；不要把 MQTT/管理端口直接开到公网。
- 定期轮换 API Key 与 MQTT 凭据。
