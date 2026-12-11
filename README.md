# TinyIoTHub

**给设备写 harness。** 设备接入是底座，真正的东西是中间那层 agent 运行环境。

> Claude Code 给代码写 harness——skills、todo、子代理、审批。TinyIoTHub 把同一套东西写给物理世界：
> 一个常驻 Assistant 被设备事件和定时 tick 唤醒，查本体、做决策、按权限模式操作设备；
> 动手前过审批，动手后回读属性验证，全程进审计账本。

> **项目状态**：v0.x，正在从 Workflow-first 迁移到统一 Session Loop。Harness 层与设备接入均可用；
> 真实 Modbus/ONVIF/SNMP 协议驱动仍在补，旧执行路径尚未删净，API 在 1.0 前可能有破坏性变更。
> 欢迎试用与反馈。

| 官方网站 | 文档站点 | 仓库 | Docker Hub |
|---|---|---|---|
| [tinyiothub.com](https://tinyiothub.com) | [docs.tinyiothub.com](https://docs.tinyiothub.com) | [Grong/tinyiothub](https://github.com/Grong/tinyiothub) | [grong/tinyiothub](https://hub.docker.com/r/grong/tinyiothub) |

## 这是什么

三层结构，价值在中间那层：

| 层 | 内容 | 竞争状态 |
|---|---|---|
| 应用 | 巡检、故障诊断、心跳监控、告警处置、视频巡检、用户自写 `SKILL.md` | 场景可复制 |
| **Harness** | Session Loop · Skill · Todo · Ask · Subagent · 安全层 | **差异化所在** |
| 设备 | MQTT / Modbus / ONVIF / SNMP · 物本体与层级树 | 底座，必须够用 |

设备接入是前提，应用是产物，**harness 是产品本体**。场景差异写进 `SKILL.md`，不写进循环——新增一个「空压机巡检」不需要改 Rust。

### 三个通用 agent framework 复制不了的边界

1. **Effect / Decision 单赢家 + unknown fence**：软件工具调用失败重试是常态；设备上重试可能是重复关机、重复开阀。动作要记「意图 → 派发 → 确认 → 未知」四态，未知状态停下来对账，绝不自动重放。
2. **事件唤醒 + 本体决策**：Assistant 不是被 prompt 唤醒，而是被设备事件与定时 tick 唤醒；判断依据是物模型的属性、层级与知识文档。
3. **回读验证 + 全量审计**：动作下发不算完成，必须回读属性确认真的生效；安全与审计账本独立于 UI 时间线。

## 特性

### Harness

- **统一 Session Loop**：`SessionRunner` 是一次 Assistant Turn 的唯一执行入口，对话、定时巡检、事件处置共用同一条循环
- **触发与执行分离**：`TriggerRouter` 只产生 wake，不执行 Turn——每 30 秒扫描到期 Schedule 与设备事件；每 workspace 至多一个在途 wake；事件按 workspace+trigger 做 3/min 去重；运行中的前台工作会让定时 wake 排队而不是并发抢占
- **一个大脑，多个会话**：每个 workspace 一个常驻 Assistant；chat / scheduled / event 是独立会话，共享身份与记忆，不共享对话上下文
- **Skill 渐进披露 + 串行结算**：上下文只放 name + description，正文按需注入；同一时间只有一个技能处于 active，`complete_skill` 结算后自动接上下一个
- **`todo_write`**：模型自维护待办，整体替换，同一时间只允许一个 `in_progress`，前端实时渲染
- **`ask_user`**：1–4 个问题、每题 2–4 个选项、可多选，阻塞当前 turn 等你决定；无人在线则暂停该任务并通知，不静默失败
- **`spawn_subagent`**：同步派生子代理，上下文隔离、只做一层，返回结构化报告
- **安全层**：policy / trust / approval，Effect 与 Decision 单赢家，unknown 状态停下对账，动作可恢复且不重复
- **权限三档**：`read_only` 只看 / `ask` 写入需批准（默认）/ `full_access` 会话内免逐次批准——**都不绕过联锁与 e-stop**
- **可见性**：`session_events` 是唯一 UI 时间线（session / turn / step / skill / todo / question / subagent / tool / approval 全量事件）；全局 HUD 显示 Assistant 状态、设备在线离线、告警、待你回答、待你审批、下次唤醒；“AI 纪实”“AI 流水”页面按 turn/skill 展开执行过程
- **零配置可运行**：新 workspace 建好即有内置技能与默认职责；改工作区里的 `AGENTS.md` / `SOUL.md` / `USER.md` 就是「告诉大脑注意什么、干什么活」

### 设备与本体

- **物本体模型**：设备、空间、产线、楼宇统一为层级化「物」，属性 / 事件 / 操作 + 知识文档
- **物的类型与层级**：`thing_type` 区分 device / space / line / building；`parent_id` 构成树；`tags` 做扁平多维度分类；非设备物没有连接状态
- **知识资源**：物可挂载文档资源，LLM 按需检索；物画像带本体摘要
- **物模板**：JSON 模板一键创建，支持 DTDL / WoT 模型导入与 DTDL 导出
- **规则引擎**：阈值、范围、变化、持续时间、组合五种条件类型，另有物事件规则
- **心跳状态**：网关通过 MQTT status 上报，客户端也可调用 `/api/v1/heartbeat`；离线状态进入物列表与告警
- **Cron 定时任务**：Workspace 隔离，执行记录与统计
- **协议接入**：MQTT 网关配对与遥测链路可用；内置 `simulator` / `modbus_rtu` / `snmp` 驱动已注册，其中 Modbus 与 SNMP 目前仍返回模拟数据，真实协议驱动开发中；动态驱动 ABI v2 与 `plugin-sdk` 已就绪

### 接入、部署与可视化

- **MCP Server**：内嵌 Model Context Protocol 服务，Claude Desktop、Cursor 可直接连接
- **A2UI 聊天界面**：SSE 流式对话，卡片 / 表格 / 图表 / 3D 场景等组件由 Agent 驱动渲染
- **单进程部署**：二进制 + 内置 SQLite，无需外部数据库；自动迁移，单实例运行
- **开放协议**：MIT 协议、MQTT / MCP / DTDL / WoT，可私有化部署
- **Lit 3 前端**：Web Components + nanostore，轻量、可嵌入

## 界面预览

> 不只看工具调用流水：一轮工作被拆成技能泳道、证据卡片和本轮结论。

![AI 工作纪实：巡检](docs/public/screenshots/ai-work-log-inspection.jpg)

*巡检：告警检查 → 设备清单 → 视频抓图，证据直接出现在时间线上。*

![AI 工作纪实：故障诊断与节能分析](docs/public/screenshots/ai-work-log-diagnosis.jpg)

*故障诊断、知识检索、节能分析在同一轮里连续执行。*

更多界面说明见 [AI 工作纪实](docs/guide/work-log.md)。

## 架构

```
        Lit 3 UI  ── REST /api/v1 ── MCP /api/v1/mcp ── MQTT Client
                          │
                          ▼
        apps/cloud   (the relay — 全部行为与编排)
          domains/: thing · auth · user · tenant · event · alarm
                    driver · notify · agent/session · mcp · admin
                          │ 单向依赖
                          ▼
        crates/*     (capability libs — 只提供能力，不编排)
          agent · runtime · db · web · policy · skills · memory
          scheduler · llm · authn · plugin-sdk
                          │
                          ▼
        core         (纯值类型 — 零 I/O、零 API 语义)
```

一次 Assistant Turn 在 `apps/cloud/src/domains/agent/session/` 内的流转：

```
chat ─────────────────────────────────────────────┐
schedule / event → TriggerRouter → Wake ───────────┤
                                                   ▼
                                              SessionRunner
                                                          │
                                      ┌───────────────────┼───────────────────┐
                                      ▼                   ▼                   ▼
                                 Skill 正文            todo_write          ask_user
                                 (按需注入，串行)       (模型自维护)        (阻塞等回答)
                                      │                   │                   │
                                      └───────────────────┼───────────────────┘
                                                          ▼
                                                 工具层（安全边界）
                                    policy · trust · approval · Effect/Decision
                                          unknown 对账 · 回读验证
                                                          │
                                                          ▼
                                                 session_events（唯一时间线）
```

**relay 范式（buzz-relay 模型）**：`apps/cloud` 拥有全部行为，`crates/*` 是互不编排的能力库，依赖方向 `apps/* → crates/* → core` 单向不可逆；全部 SQL 在 `crates/db`，业务层只经 `Db` 门面访问。详细规则见 [AGENTS.md](AGENTS.md)。

Harness 的落位：能力层在 `crates/agent`（port / adapters / harness / memory，零 axum、零 sqlx），编排层在 `apps/cloud/src/domains/agent/session/`——`runner.rs` 是 Turn 的执行入口，`trigger.rs` 只产 wake，`tools/` 放 `todo_write` / `ask_user` / `spawn_subagent` / `get_skill` / `complete_skill`，`todos.rs` / `questions.rs` / `approvals.rs` 管会话内状态与阻塞，`hud.rs` 提供全局投影。安全与效果内核在 `crates/policy`、`crates/agent/src/port`（Effect / Decision / 恢复）。设计规范见 [assistant harness 设计](docs/superpowers/specs/2026-11-07-assistant-harness-design.md)。

## 项目结构

```
tinyiothub/
├── apps/                    # 可部署二进制
│   ├── cloud/               # relay：全部行为（domains/ 按域分模块）+ 组合根
│   │   ├── src/
│   │   │   ├── domains/     # thing/auth/user/tenant/event/alarm/driver/notify/agent/mcp/admin
│   │   │   └── ...
│   │   └── templates/       # Assistant 提示词与内置技能（agent/ · skills/）
│   ├── edge/                # 边缘网关
│   ├── marketplace/         # 市场服务（驱动/物模板市场）
│   └── cli/                 # 命令行工具
├── crates/                  # 能力库 Crate（只提供能力，不做编排）
│   ├── core/                # 纯值类型（零 I/O、零 API 语义）
│   ├── db/                  # 全部 SQL：Db 门面 + 领域平铺文件 + migrations/
│   ├── runtime/             # EventBus, DataServer, 驱动框架, plugin loader
│   ├── web/                 # HTTP 基础设施（中间件、ApiResponseBuilder）
│   ├── scheduler/           # Cron 引擎
│   ├── llm/                 # LLM provider 契约
│   ├── memory/              # Agent 记忆持久化引擎
│   ├── policy/              # 策略门评估（纯逻辑）
│   ├── skills/              # 技能/工具注册表、信任引擎
│   ├── agent/               # Agent 共性能力运行时（loop/pool/tools/session/prompt）
│   ├── authn/               # 认证机制（JWT/SSE token/密码哈希）
│   ├── plugin-sdk/          # 驱动开发 SDK（ABI 契约）
│   └── macros/              # 过程宏
├── drivers/                 # 动态驱动（cdylib；demo-declarative 为 ABI v2 参考实现）
├── web/                     # Lit 3 + Vite 前端
│   └── src/
│       ├── ui/              # 页面、组件、聊天、tool-views/
│       ├── api/             # API 客户端层
│       ├── stores/          # nanostore 状态
│       ├── i18n/            # 国际化
│       └── styles/          # CSS
├── docs/                    # 用户文档 / API / 架构 / 运行手册
├── examples/                # 示例项目
├── deploy/                  # Docker Compose、边缘镜像、部署配置
├── scripts/                 # 工具脚本与 CI guard
└── tests/integration/       # 跨 crate 集成测试
```

## 快速开始

### 环境要求

| 组件 | 版本 | 说明 |
|---|---|---|
| Rust | 1.95（MSRV 1.85） | 仓库通过 `rust-toolchain.toml` 固定 1.95，Edition 2024 |
| Node.js | 24+ | 前端构建与开发 |
| pnpm | 10+ | 前端包管理器 |
| SQLite | 内置 | 无需单独安装 |
| MQTT Broker | 可选 | 不接设备时可不起 |

### 1. 准备配置

```bash
git clone https://github.com/Grong/tinyiothub.git
cd tinyiothub

cp app_settings.example.toml app_settings.toml
```

至少填写两个值，否则服务会拒绝启动或 AI 调用失败：

```toml
[security.jwt]
# 至少 32 个字符，不能用示例默认值
secret = "replace-with-a-random-secret-at-least-32-characters"

[llm]
default = "minimax"

[llm.providers.minimax]
auth_token = "your-model-provider-token"
model = "MiniMax-M2.7-highspeed"
```

可选：开发时打开演示数据

```toml
[seed]
demo_data = true
```

> `app_settings.toml` 相对**进程工作目录**读取；请从仓库根目录启动，或确保配置文件在运行目录下。

### 2. 开发模式（前后端分离）

后端（仓库根目录）：

```bash
cargo run -p tinyiothub-cloud
```

前端（另开终端）：

```bash
cd web
pnpm install
pnpm dev
```

访问 http://localhost:5173 。Vite 会把 `/api`、`/v1`、`/uploads` 代理到 `http://localhost:3002`。

### 3. 生产模式（单进程）

```bash
# 1) 构建前端（输出 dist/ui）
cd web && pnpm install --frozen-lockfile && pnpm build && cd ..

# 2) 放到后端读取的 wwwroot 目录
rm -rf wwwroot && mkdir -p wwwroot
cp -R dist/ui/. wwwroot/

# 3) 构建并运行后端
cargo build --release -p tinyiothub-cloud
./target/release/tinyiothub-cloud
```

Windows 下把最后一步换成 `target\release\tinyiothub-cloud.exe`，静态目录复制可用 `xcopy /E /I /Y dist\ui wwwroot`。

访问 http://localhost:3002 。

> 单进程模式仍需要 `wwwroot/`（前端产物）和 `app_settings.toml`；数据库迁移已编译进二进制，启动时自动执行。

### 4. Docker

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

本地栈（API + 市场服务，源码构建）：

```bash
docker compose -f deploy/docker/docker-compose.local.yml up --build
```

生产 Compose 与证书配置见 [deploy/docker](deploy/docker) 和 [Docker 部署文档](docs/deployment/docker.md)。

### 访问服务

| 服务 | 地址 |
|---|---|
| Web 界面（开发） | http://localhost:5173/ |
| Web 界面（生产） | http://localhost:3002/ |
| REST API | http://localhost:3002/api/v1/ |
| 健康检查 | http://localhost:3002/api/health（纯文本 `OK`） |
| MCP Server | http://localhost:3002/api/v1/mcp（需 `X-API-Key`） |

默认账号：`admin` / `admin123`。**首次登录后请立即修改密码**。

## 配置

配置加载顺序：**环境变量 > `app_settings.toml` > 内置默认值**（没有命令行参数层）。环境变量使用 `TINYIOTHUB__` 前缀、双下划线表示嵌套：

```bash
TINYIOTHUB__SERVER__PORT=8080 \
TINYIOTHUB__DATABASE__URL=/data/tinyiothub.db \
TINYIOTHUB__SECURITY__JWT__SECRET='...' \
cargo run -p tinyiothub-cloud
```

关键配置节：

| 配置节 | 说明 |
|---|---|
| `[server]` | 监听地址、端口、CORS、静态文件目录 |
| `[database]` | SQLite 路径、连接数、自动迁移 |
| `[mqtt.primary]` / `[mqtt.secondary]` | 网关接入 Broker |
| `[security.jwt]` / `[security.session]` | JWT 密钥、会话有效期 |
| `[agent]` | 记忆后端、观测后端、压缩阈值 |
| `[llm]` | 生效 provider（`default`）与 provider 表（base URL、token、模型名） |
| `[seed]` | `demo_data` 演示数据开关（默认 `false`） |

完整配置项与校验规则见 [配置说明](docs/getting-started/configuration.md) 和 [app_settings.example.toml](app_settings.example.toml)。

## 文档

| 文档 | 内容 |
|---|---|
| [快速开始](docs/getting-started/index.md) | 安装、启动、默认账号 |
| [安装部署](docs/getting-started/installation.md) | Docker、手动、生产构建 |
| [配置说明](docs/getting-started/configuration.md) | 配置项、环境变量、校验 |
| [Harness 模型](docs/guide/harness.md) | Session Loop、触发、Primitive、安全边界 |
| [AI 助手](docs/guide/assistant.md) | 会话、HUD、审批、权限、记忆 |
| [AI 工作纪实](docs/guide/work-log.md) | 技能泳道、证据卡片、运行总结 |
| [编写 Skill](docs/guide/skills.md) | `SKILL.md` 结构与串行结算 |
| [物管理](docs/guide/devices.md) | 物的类型、层级、属性/事件/操作、知识资源 |
| [驱动管理](docs/guide/drivers.md) | 内置与动态驱动、配置、健康 |
| [REST API](docs/api/index.md) | 认证、物、告警、工作空间 |
| [Harness API](docs/api/harness.md) | HUD、Task、审批、watch、策略、记忆 |
| [MCP](docs/api/mcp.md) | 内嵌 MCP Server 与工具 |
| [MQTT 协议](docs/api/mqtt.md) | 配对、主题、消息格式 |
| [驱动开发](docs/drivers/index.md) | ABI v2、plugin-sdk、动态驱动 |
| [架构总览](docs/technical/architecture.md) | relay 范式、依赖方向、Harness 落位 |
| [运行手册](docs/runbooks/harness-recovery.md) | 恢复、性能、soak、灰度 |
| [博客：删掉 Workflow 引擎](docs/blog/2026-11-14-why-i-deleted-my-workflow-engine.md) | 为什么 harness 是产品本体 |

仓库内文档源码在 `docs/`；本地预览：

```bash
cd docs
pnpm install --frozen-lockfile
pnpm docs:dev      # http://localhost:5173
pnpm docs:build    # 产物在 docs/.vitepress/dist
```

## API

业务端点以 `/api/v1/` 为前缀；MCP 在 `/api/v1/mcp`，健康检查在 `/api/health`。业务端点统一返回：

```json
{ "code": 0, "msg": "", "result": null }
```

`code = 0` 表示成功；非 0 为错误码，`msg` 为错误信息，错误时 `result` 为 `null`。

主要端点分组：

| 分组 | 路径示例 |
|---|---|
| 认证 | `POST /api/v1/auth/login` · `POST /api/v1/auth/logout` · `GET /api/v1/auth/session` |
| 物 | `GET/POST /api/v1/things` · `GET/PUT/DELETE /api/v1/things/{id}` · `GET /api/v1/things/{id}/profile` · `GET /api/v1/things/{id}/ontology` · `GET /api/v1/things/{id}/tree` |
| 物操作 | `POST /api/v1/things/{id}/actions/{name}/invoke` · `POST /api/v1/things/{id}/actions/{name}/confirm` |
| 物数据面 | `GET /api/v1/things/admin/{id}/properties` · `GET /api/v1/things/admin/{id}/traces` · `GET /api/v1/things/admin/{id}/status` · `GET /api/v1/things/admin/{id}/metrics` |
| 导入导出 | `POST /api/v1/things/import/dtdl` · `POST /api/v1/things/import/wot` · `GET /api/v1/things/templates/{id}/export/dtdl` |
| 模板与市场 | `/api/v1/device-templates` · `/api/v1/marketplace` |
| 驱动 | `/api/v1/drivers` · `/api/v1/driver-health/drivers` · `/api/v1/heartbeat` |
| 告警 | `/api/v1/alarms` · `PUT /api/v1/alarms/{id}/acknowledge` · `/api/v1/alarm-rules` |
| 事件 | `/api/v1/events` · `/api/v1/events/sse` · `/api/v1/events/real-time` |
| 工作空间 | `/api/v1/workspaces` · `/api/v1/workspaces/{id}/things` · `/api/v1/workspaces/{id}/resources` |
| Assistant Harness | `/api/v1/workspaces/{id}/agent/hud` · `/api/v1/workspaces/{id}/agent/schedule` · `/api/v1/workspaces/{id}/agent/tasks` · `/api/v1/workspaces/{id}/agent/policy` · `/api/v1/workspaces/{id}/watch-rules` |
| 会话与技能 | `/api/v1/chat/stream` · `/api/v1/chat/sessions` · `/api/v1/agents/skills` · `/api/v1/agents/{id}/files/{name}` |
| MCP | `POST /api/v1/mcp` · `/api/v1/mcp/tools/list` · `/api/v1/mcp/tools/call` |
| 系统 | `GET /api/health` · `/api/v1/system` · `/api/v1/monitoring` |

> **破坏性变更**：`/api/v1/devices/**` 管理端点已整体移除（返回 410）。管理面用 `/api/v1/things`，运行时数据面用 `/api/v1/things/admin/{id}/...`。完整端点、请求/响应示例见 [REST API](docs/api/index.md) 和 [Harness API](docs/api/harness.md)。

## MQTT

网关配对与遥测：

```
tinyiothub/pairing/announce                              # 网关 → 平台：配对宣告
tinyiothub/pairing/{code}/response                       # 平台 → 网关：凭证下发
tinyiothub/{workspace_id}/gateway/{thing_id}/status      # 网关 → 平台：在线/心跳
tinyiothub/{workspace_id}/gateway/{thing_id}/telemetry   # 网关 → 平台：遥测
tinyiothub/{workspace_id}/gateway/{thing_id}/event       # 网关 → 平台：事件
tinyiothub/{workspace_id}/gateway/{thing_id}/command     # 平台 → 网关：指令
tinyiothub/{workspace_id}/gateway/{thing_id}/config      # 平台 → 网关：配置
tinyiothub/{workspace_id}/gateway/{thing_id}/thing/discover          # 子设备发现
tinyiothub/{workspace_id}/gateway/{thing_id}/thing/{sub_id}/telemetry # 子设备遥测
```

设备侧事件上报：

```
thing/{thing_id}/event/{event_name}   # info/warning 节流 60/分钟；error/critical 不节流
```

完整协议、QoS、配对与错误处理见 [MQTT 协议](docs/api/mqtt.md) 和 [设备事件上报契约](docs/device-event-contract.md)。

## 开发与验证

```bash
# Rust
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --lib --bins --tests
just ci                  # Rust 全量检查

# 前端
cd web
pnpm type-check
pnpm lint
pnpm test
pnpm build

# 全栈
just ci-full
```

文档改动至少运行：

```bash
cd docs && pnpm docs:build
```

贡献流程、分支与提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。修改代码前请先读 [AGENTS.md](AGENTS.md)，里面是必须遵守的架构不变量。

## 已知限制

- **v0.x**：1.0 前 API、数据库 schema、配置键都可能发生破坏性变更。
- **真实协议驱动**：内置 `modbus_rtu` 与 `snmp` 目前返回模拟数据；ONVIF / RTSP 摄像头接入仍在路线图上。MQTT 网关链路可用。
- **Plan mode 未实现**：当前 harness primitive 不包含显式 plan/approve 阶段。
- **单实例**：进程启动时获取实例锁，同一数据库只允许一个写入进程。
- **旧路径清理**：`thing_agent/`、`workflows/`、`host/` 等迁移遗留尚未删净；不要把旧路径当作稳定接口。
- **HarmonyOS 实验性**：交叉编译与设备部署见 [鸿蒙部署](docs/deployment/harmonyos.md)。

## 许可证

MIT License - 详见 [LICENSE](LICENSE) 文件。
