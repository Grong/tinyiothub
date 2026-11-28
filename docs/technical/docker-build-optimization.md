# Docker 构建优化

根目录 `Dockerfile` 是一个多阶段构建，目标是**依赖层可缓存、运行时镜像尽量小、支持多架构**。

## 阶段

| 阶段 | 基础镜像 | 作用 |
|---|---|---|
| planner | `rustlang/rust:nightly-bookworm` | `cargo chef prepare` 生成依赖配方 |
| frontend-builder | `node:20-alpine` | `pnpm install` + `pnpm build`，产物 `/dist/ui` |
| backend-builder | `rustlang/rust:nightly-bookworm` | `cargo chef cook` 缓存依赖，再编译 `tinyiothub-cloud` |
| runtime | `debian:bookworm-slim` | 只复制二进制、`wwwroot/`、`templates/` |

Rust 工具链由 `rust-toolchain.toml` 固定，基础镜像只提供编译器环境；不要在 Dockerfile 里再写死一个旧的 Rust 版本。

## 缓存原理

```dockerfile
# planner：只依赖 Cargo.toml / Cargo.lock
FROM rustlang/rust:nightly-bookworm AS planner
RUN cargo install cargo-chef --locked
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# backend-builder：先编译依赖，再编译业务代码
FROM rustlang/rust:nightly-bookworm AS backend-builder
COPY --from=planner /build/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json
COPY . .
RUN cargo build --release --bin tinyiothub-cloud
```

效果：

| 变更 | 重建范围 |
|---|---|
| 只改 `.rs` | 只重编业务 crate |
| 改 `Cargo.toml` / `Cargo.lock` | 依赖层失效，重新编译依赖 |
| 只改前端 | 后端缓存命中，只重建前端 |

## 前端产物

Vite 的输出目录是 `dist/ui`。运行时阶段需要把它复制到 `/app/wwwroot`：

```dockerfile
COPY --from=frontend-builder /dist/ui /app/wwwroot
```

如果本地手动部署，执行：

```bash
cd web && pnpm build && cd ..
rm -rf wwwroot && mkdir -p wwwroot
cp -R dist/ui/. wwwroot/
```

## 构建命令

```bash
# 单架构
docker build -t tinyiothub:local .

# 多架构
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t your-registry/tinyiothub:tag \
  --push .

# 构建并导出（本地测试）
docker buildx build --platform linux/arm64 -t tinyiothub:arm64 --load .
```

仓库脚本：

- `scripts/docker-build-fast.ps1` — 本地快速构建
- `scripts/docker-build-multiarch.ps1` — 多架构
- `scripts/docker-build.ps1` — 常规构建
- `scripts/build-and-export-docker.sh` — 构建并导出镜像

## 运行时镜像

- 只安装 `ca-certificates`、`tzdata`、`wget`。
- 非 root 用户运行（UID 1001）。
- 暴露 3002；健康检查 `wget --spider /api/health`。
- 数据、日志通过 volume 挂载。

## 常见问题

### 依赖层没有命中

- 检查 `.dockerignore` 是否把 `Cargo.toml` / `Cargo.lock` 排除；
- 确认构建上下文包含 `Cargo.lock`；
- 修改依赖后必须重新 cook，缓存失效属预期。

### 构建内存不足

release 编译较吃内存，建议 Docker 至少 4GB；本地内存不足时用 `Dockerfile.dev`（dev profile）。

### 链接很慢

backend-builder 安装 `mold` 并设置 `RUSTFLAGS="-C link-arg=-fuse-ld=mold"`；确认基础镜像里 mold 可用。

### 缓存清理

```bash
docker builder prune
docker image prune -a
docker system df
```

## 安全

- 不把 token、JWT secret 写进镜像层；用运行时环境变量或 secret。
- 基础镜像固定 tag，不使用浮动 `latest` 作为生产依赖。
- 定期更新基础镜像与依赖，跑 `cargo audit` / `cargo deny`。
