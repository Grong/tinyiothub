# Docker 部署

使用 Docker / Docker Compose 部署 TinyIoTHub。

## 前置要求

- Docker 20.10+
- Docker Compose 2.0+
- 生产部署需要域名与 TLS 证书

## 本地完整栈

`deploy/docker/docker-compose.local.yml` 从源码构建 API 与市场服务，不包含 Nginx/TLS：

```bash
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

docker compose -f deploy/docker/docker-compose.local.yml up --build
```

访问：

| 服务 | 地址 |
|---|---|
| Web / API | http://localhost:3002 |
| 市场服务 | http://localhost:3003 |
| 健康检查 | http://localhost:3002/api/health |

## 生产编排

`deploy/docker/docker-compose.yml`：

| 服务 | 端口 | 说明 |
|---|---|---|
| `tinyiothub-nginx` | 80 / 443 / 8883 | 反向代理 + MQTT over TLS |
| `tinyiothub-api` | 内部 3002 | API + 前端 |
| `tinyiothub-mqtt` | 1883 / 9001 | Eclipse Mosquitto |
| `tinyiothub-docs` | 内部 | 文档站点（可选） |
| `tinyiothub-marketplace` | 内部 3003 | 市场服务（可选） |
| `tinyiothub-certbot` | — | 证书续期（可选） |

### 准备

1. 准备配置：

   ```bash
   mkdir -p deploy/docker/config
   cp app_settings.example.toml deploy/docker/config/app_settings.toml
   # 编辑 deploy/docker/config/app_settings.toml：minimax token、数据库路径等
   ```
2. 准备 Nginx 配置与证书：
   - `deploy/docker/nginx/nginx.conf`
   - `deploy/docker/nginx/conf.d/`
   - `deploy/docker/nginx/ssl/`
3. 在 `deploy/docker/.env` 设置：

```bash
JWT_SECRET=replace-with-a-random-secret-at-least-32-characters
MQTT_USERNAME=tinyiothub
MQTT_PASSWORD=replace-with-a-strong-password
UID=1000
GID=1000
```

4. 启动：

```bash
cd deploy/docker
docker compose up -d
```

5. 查看健康：

```bash
curl https://your-domain/api/health
curl http://localhost:3002/api/health   # 容器内/本机调试
```

> 具体端口、镜像与挂载以 `docker-compose.yml` 为准；如果你修改了 compose，以修改后的文件为准。

## 单容器

```bash
docker build -t tinyiothub:local .

docker run -d --name tinyiothub \
  -p 3002:3002 \
  -e TINYIOTHUB__SECURITY__JWT__SECRET='replace-with-a-random-secret-at-least-32-chars' \
  -e TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN='your-model-provider-token' \
  -e RUST_LOG=info \
  -v "$PWD/data:/app/data" \
  -v "$PWD/logs:/app/logs" \
  tinyiothub:local
```

镜像内工作目录为 `/app`，包含：

```
/app/tinyiothub-cloud
/app/wwwroot/            # 前端
/app/app_settings.toml   # 来自 app_settings.example.toml
/app/templates/
/app/data/               # 建议挂载
/app/logs/               # 建议挂载
```

## 环境变量

环境变量优先级高于 `app_settings.toml`：

```bash
TINYIOTHUB__SERVER__PORT=3002
TINYIOTHUB__DATABASE__URL=/app/data/tinyiothub.db
TINYIOTHUB__SECURITY__JWT__SECRET=...
TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN=...
TINYIOTHUB__MQTT__PRIMARY__HOST=...
TINYIOTHUB__MQTT__PRIMARY__USERNAME=...
TINYIOTHUB__MQTT__PRIMARY__PASSWORD=...
TINYIOTHUB__SEED__DEMO_DATA=false
```

不要把生产密钥写进镜像或 compose 文件；用 `.env` / secret 管理。

## 数据持久化

| 容器路径 | 内容 | 建议 |
|---|---|---|
| `/app/data` | SQLite、Agent workspace、备份 | 必须挂载 |
| `/app/logs` | 日志 | 建议挂载 |
| `/app/templates` | 模板 | 可选 |

`data/agents/<workspace>/harness/harness.db` 是 Harness 数据，升级前必须备份。

## 健康检查

```bash
curl -f http://localhost:3002/api/health
```

Compose 服务已配置 healthcheck（`wget --spider /api/health`）。Nginx 层可再加外部探测。

## 日志

```bash
docker logs -f tinyiothub-api
docker logs -f tinyiothub-nginx
docker logs -f tinyiothub-mqtt
```

日志轮转由 Compose 的 `json-file` driver 配置（`max-size` / `max-file`）。

## 升级

```bash
# 1. 备份
tar czf tinyiothub-data-$(date +%F).tgz deploy/docker/data

# 2. 拉取/构建新镜像
docker compose pull          # 或 docker compose build

# 3. 滚动重启
docker compose up -d

# 4. 验证
curl -f https://your-domain/api/health
docker compose logs --tail=100 tinyiothub-api
```

数据库迁移在启动时自动执行；迁移失败会中止启动，按日志从备份恢复。

## 常见问题

**容器启动后立即退出？**

看 `docker logs tinyiothub-api`。常见原因：

- JWT secret 少于 32 字符或仍是示例值；
- `[llm]` 配置缺失；
- 数据库文件权限不对（容器内用户 UID/GID 与挂载目录不匹配）；
- 同一数据库已有另一个进程持有实例锁。

**前端 404？**

确认镜像内 `/app/wwwroot/index.html` 存在；本地构建部署时确认 `wwwroot/` 已复制。

**MQTT 连不上？**

检查 `TINYIOTHUB__MQTT__PRIMARY__HOST` 是否指向容器可达的 broker（Compose 内为服务名，不是 `localhost`）。

**端口冲突？**

生产 Compose 的对外端口在 Nginx 服务；API 只在容器网络暴露 3002。改端口时同时检查 Nginx upstream。

## 多架构

Dockerfile 支持 `linux/amd64` 与 `linux/arm64`。构建多架构镜像：

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t your-registry/tinyiothub:tag --push .
```

## 延伸阅读

- [安装部署](/getting-started/installation)
- [单进程部署](/deployment/single-process)
- [配置说明](/getting-started/configuration)
- [Docker 构建优化](/technical/docker-build-optimization)
