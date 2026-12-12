# 单进程部署

单进程部署把前端静态文件和后端放在同一台机器、同一个端口：后端负责 API，也负责托管 `wwwroot/` 里的 SPA。

> 注意：前端静态资源**不是**编译进二进制的；部署目录需要同时包含 `tinyiothub-cloud`、`wwwroot/` 和 `app_settings.toml`。

## 优势

- 不需要 Node.js 运行时
- 一个进程 + 一个 SQLite 文件
- 前端与 API 同源，无跨域配置
- 适合私有化、边缘、单机现场

## 构建

```bash
# 1) 前端
cd web
pnpm install --frozen-lockfile
pnpm build
cd ..

# 2) 静态文件
rm -rf wwwroot && mkdir -p wwwroot
cp -R dist/ui/. wwwroot/

# 3) 后端
cargo build --release -p tinyiothub-cloud
```

Windows：

```powershell
xcopy /E /I /Y dist\ui wwwroot
cargo build --release -p tinyiothub-cloud
```

## 目录布局

```
/opt/tinyiothub/
├── tinyiothub-cloud       # 二进制
├── app_settings.toml      # 配置
├── wwwroot/               # 前端产物
├── data/                  # SQLite、Agent workspace、备份
└── logs/                  # 日志
```

## 运行

```bash
cd /opt/tinyiothub
./tinyiothub-cloud
```

Windows：

```powershell
target\release\tinyiothub-cloud.exe
```

启动时自动执行数据库迁移；迁移前备份到 `data/backups/`，并做 `foreign_key_check`。迁移失败会中止启动。

## systemd 示例

```ini
[Unit]
Description=TinyIoTHub
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/tinyiothub
ExecStart=/opt/tinyiothub/tinyiothub-cloud
Restart=on-failure
RestartSec=3
Environment=RUST_LOG=info
Environment=TINYIOTHUB__SECURITY__JWT__SECRET=replace-with-a-random-secret
Environment=TINYIOTHUB__LLM__PROVIDERS__MINIMAX__AUTH_TOKEN=your-token

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now tinyiothub
```

## 访问

| 服务 | 地址 |
|---|---|
| Web 界面 | http://localhost:3002/ |
| API | http://localhost:3002/api/v1/ |
| 健康检查 | http://localhost:3002/api/health |
| MCP | http://localhost:3002/api/v1/mcp |

## 配置

```toml
[server]
host = "0.0.0.0"
port = 3002
static_files_dir = "wwwroot"

[database]
url = "./data/tinyiothub.db"
auto_migrate = true

[security.jwt]
secret = "replace-with-a-random-secret-at-least-32-characters"

[llm]
default = "minimax"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = "your-model-provider-token"
model = "MiniMax-M2.7-highspeed"
```

配置相对工作目录读取；`WorkingDirectory` 必须指向配置文件所在目录。

## 升级

1. 备份 `data/` 和当前二进制。
2. 停止服务。
3. 替换二进制与 `wwwroot/`。
4. 启动，等待迁移。
5. 检查 `/api/health` 与登录。

不要同时运行两个实例：启动时会获取数据库实例锁，第二个进程会失败。

## 资源占用

实际内存取决于物数量、事件量、模型调用与前端资源；官方文档不承诺固定数值。单进程 + SQLite 的基线设计目标是低资源现场也能运行。

## 与 Docker 的取舍

| 维度 | 单进程 | Docker |
|---|---|---|
| 依赖 | 直接跑二进制 | 需要 Docker |
| 升级 | 替换文件 | 替换镜像 |
| 隔离 | 进程级 | 容器级 |
| 反向代理 | 自行配置 | Compose 内置 Nginx |
| 适合 | 单机/边缘/私有化 | 标准化部署/多服务 |

## 延伸阅读

- [安装部署](/getting-started/installation)
- [Docker 部署](/deployment/docker)
- [配置说明](/getting-started/configuration)
