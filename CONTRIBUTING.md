# Contributing to TinyIoTHub

## Prerequisites

- **Rust** 1.95 (仓库 `rust-toolchain.toml` 固定；Edition 2024，MSRV 1.85)
- **Node.js** 24+ and **pnpm** 10+
- **SQLite** (for local development)

## Quick Start

```bash
# Clone and enter the repo
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

# Backend
cargo check --workspace
cargo test --workspace

# Frontend
cd web
pnpm install
pnpm dev
```

## Architecture

Read `AGENTS.md` before writing code. Key rules:

- **Dependency direction**: `apps/* → crates/* → core` (one-way, irreversible)
- **Module structure**: `types.rs → service.rs → handler/` (no `dto.rs`, no `application/`)
- **API responses**: Always use `ApiResponseBuilder` from `tinyiothub_web`
- **Database access**: Through the `Db` facade in `crates/db/` (`state.db.*` — all SQL lives in `crates/db`, CI-enforced)
- **No direct SQL** in handlers

## Branch Strategy

- `main` — production-ready code
- `saas` — SaaS cloud version
- Feature branches: `feature/<name>` or `fix/<name>`

## Commit Convention

```
<type>(<scope>): <description>

type: feat | fix | test | chore | docs | refactor | style | perf | ci | build
scope: module name (device, alarm, auth, etc.)
```

Examples:
- `feat(device): add temperature monitoring`
- `fix(auth): handle expired JWT tokens`

## Code Quality

Before submitting a PR:

```bash
# Rust
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --lib --bins --tests

# Frontend (if applicable)
cd web
pnpm type-check
pnpm lint
pnpm test
pnpm build
```

## Testing

- **Unit tests**: Add `#[cfg(test)] mod tests` in the same file
- **Integration tests**: Add to `apps/cloud/src/tests/`
- **Handler tests**: Use `tower::ServiceExt::oneshot()` with `setup_test_app()`

## Documentation

文档源码在 `docs/`，使用 VitePress。改动文档时：

```bash
cd docs
pnpm install --frozen-lockfile
pnpm docs:build      # 必须通过，产出在 docs/.vitepress/dist
pnpm docs:dev        # 本地预览 http://localhost:5173
```

约定：

- 用户文档放 `docs/getting-started/`、`docs/guide/`、`docs/api/`、`docs/deployment/`。
- 架构与实现文档放 `docs/technical/`；历史记录放 `docs/designs/` 与 `docs/superpowers/`。
- 新增页面后同步更新 `docs/.vitepress/config.ts` 的 nav/sidebar，避免死链。
- 命令、路径、端点必须以当前代码为准；规划中的能力显式标注“规划中/未交付”。
- 不要提交真实 token、密码、设备地址或个人身份信息。

## Security

- Never commit secrets (`.env`, API keys, passwords)
- JWT secret must be set via environment variable in production
- All user input must be validated
- SQL queries must use parameterized statements

## Questions?

Open an issue or start from [docs/index.md](docs/index.md).
