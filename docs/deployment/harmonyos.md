# 鸿蒙部署（实验性）

TinyIoTHub 支持在 OpenHarmony / HarmonyOS 设备上运行，属于实验性能力，接口与部署方式可能变化。

## 支持环境

- HarmonyOS 3.0+
- OpenHarmony 3.2+
- 目标架构：`aarch64`（推荐）、`armv7`、`x86_64`、`loongarch64`
- 设备需要能运行 Docker，或具备对应的 Rust 交叉编译工具链

## 方式一：Docker 镜像部署（推荐）

仓库提供 `scripts/deploy-to-ohos.ps1`（Windows + hdc），流程：

1. 构建 ARM64 镜像；
2. `docker save` 导出；
3. 通过 `hdc file send` 传到设备；
4. 在设备上 `docker load` 并启动容器。

```powershell
# 构建并推送到设备
.\scripts\deploy-to-ohos.ps1 -DeviceId <device-id> -BuildImage -StopOld
```

脚本会在设备上创建 `/data/tinyiothub/data` 与 `/data/tinyiothub/logs`，并以 3002 端口启动容器。

### 手动 Docker 方式

```bash
# 开发机
docker buildx build --platform linux/arm64 -t tinyiothub:arm64 -f Dockerfile . --load
docker save tinyiothub:arm64 -o tinyiothub-arm64.tar

# 传到设备
hdc file send tinyiothub-arm64.tar /data/tinyiothub/

# 设备上
docker load -i /data/tinyiothub/tinyiothub-arm64.tar
docker run -d --name tinyiothub \
  --restart unless-stopped \
  -p 3002:3002 \
  -v /data/tinyiothub/data:/app/data \
  -v /data/tinyiothub/logs:/app/logs \
  -e RUST_LOG=info \
  -e TZ=Asia/Shanghai \
  -e TINYIOTHUB__SECURITY__JWT__SECRET='replace-with-a-random-secret-at-least-32-chars' \
  tinyiothub:arm64
```

## 方式二：交叉编译

交叉编译配置在 `apps/cloud/.cargo/config-harmonyos.toml`，需要把 SDK 路径替换为实际路径：

```toml
[build]
target = "aarch64-unknown-linux-ohos"

[target.aarch64-unknown-linux-ohos]
ar = "/path/to/ohos-sdk/linux/native/llvm/bin/llvm-ar"
linker = "/path/to/aarch64-unknown-linux-ohos-clang.sh"
```

安装目标：

```bash
rustup target add aarch64-unknown-linux-ohos
```

构建（使用 `harmonyos` feature）：

```bash
cargo build --release -p tinyiothub-cloud --features harmonyos \
  --target aarch64-unknown-linux-ohos \
  --config apps/cloud/.cargo/config-harmonyos.toml
```

> 交叉编译依赖 OpenHarmony SDK 与 NDK；不同 SDK 版本的链接器路径不同，以本机环境为准。

## 部署产物

无论哪种方式，运行目录至少需要：

```
/app/tinyiothub-cloud
/app/wwwroot/
/app/app_settings.toml
/app/data/
/app/logs/
```

Docker 镜像已包含 `wwwroot/` 与模板；手动部署时需要自行复制。

## 配置

```toml
[server]
host = "0.0.0.0"
port = 3002

[database]
url = "/data/tinyiothub/tinyiothub.db"
auto_migrate = true

[security.jwt]
secret = "replace-with-a-random-secret-at-least-32-chars"

[llm]
default = "minimax"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = "your-token"
model = "MiniMax-M2.7-highspeed"

[harmonyos]
enabled = true
```

`harmonyos.enabled = true` 会启用单线程运行时与相关适配。串口驱动需要构建时启用 `serial` feature。

## 验证

```bash
curl http://localhost:3002/api/health
# OK
```

## 故障排查

### 容器启动失败

```bash
docker logs tinyiothub
```

常见原因：JWT secret 不合规、数据库目录权限、实例锁冲突。

### 交叉编译链接失败

检查 `.cargo/config-harmonyos.toml` 中的 `ar` 与 `linker` 路径是否与 SDK 一致。

### 串口不可用

构建时需要 `--features serial`，并确保容器/设备有串口访问权限（`--device` 或对应权限）。

## 限制

- 实验性支持，不承诺与 x86_64 完全一致的行为。
- 性能未做基准承诺；以现场实测为准。
- 部分依赖（如 sysinfo、串口）在 OHOS 上可能需要额外适配。

## 延伸阅读

- [安装部署](/getting-started/installation)
- [Docker 部署](/deployment/docker)
- [配置说明](/getting-started/configuration)
