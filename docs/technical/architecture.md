# 架构总览

TinyIoTHub 的架构目标只有一个：**把「物理世界的安全执行」和「场景变化」隔开**。场景差异写进 `SKILL.md`，安全与执行留在工具层，组合与编排只出现在一个应用里。

完整约束见仓库根目录 [AGENTS.md](https://github.com/Grong/tinyiothub/blob/main/AGENTS.md)；本页是面向文档读者的结构说明。

## 三条不变量

1. **一个循环**：chat、定时巡检、事件处置都通过 `SessionRunner` 执行。不要新增第二套执行器。
2. **触发不等于执行**：`TriggerRouter` 只产生 wake，不拼 prompt、不跑 Turn。
3. **安全层不动**：policy / trust / approval / Effect / Decision / unknown 对账 / 回读验证始终在工具层。任何权限模式都不绕过联锁与 e-stop。

## relay 范式

架构采用 buzz-relay 模型，三条公理：

1. **一个应用拥有全部行为**：`apps/cloud` 里放所有 HTTP handler、service 和编排，没有 domain crate。
2. **能力 crate 只提供能力，不做编排**：`crates/*` 是隔离的子系统，不 import `apps/*`，彼此之间也不编排（协调只发生在应用层）。
3. **core 只放值**：零 I/O、零 API 语义、零业务逻辑。

依赖方向单向不可逆：

```
apps/* (cloud / edge / marketplace / cli)
        │
        ▼
crates/* (agent / runtime / db / web / policy / skills / memory / scheduler / llm / authn / plugin-sdk)
        │
        ▼
core (纯值类型)
```

能力 crate 不得依赖 `apps/*`，也不得互相调用对方的编排。`apps/cloud` 是唯一的组合根：`state.rs` 持唯一共享状态，`router.rs` 组装路由，`domains/` 按业务域放 handler / service / dto。

## 职责划分

| 目录 | 角色 | 关键约束 |
|---|---|---|
| `crates/core` | 值类型、配置结构、共享写入契约 | 零 I/O、零 API 语义；新增共享类型必须说明为什么跨层 |
| `crates/db` | 全部 SQL、行类型、查询函数、迁移 | 唯一写 SQL 的地方；依赖只有 `core`；业务层经 `Db` 门面 |
| `crates/runtime` | EventBus、DataServer、驱动框架、plugin loader | 不依赖 web / apps |
| `crates/web` | HTTP 中间件、`ApiResponseBuilder`、安全抽取器 | 不放业务逻辑 |
| `crates/agent` | Agent loop / pool / tools-framework / session / prompt / memory 纯逻辑 | 零 axum、零 sqlx、零存储依赖；业务代码只依赖 `port/` 反腐败层 |
| `crates/policy` | 策略门评估 | 纯逻辑，不碰 HTTP / SQL |
| `crates/skills` | Skill / tool 注册表、信任引擎 | 不做 HTTP / SQL |
| `crates/authn` | JWT / SSE token / 密码哈希 | 纯机制，构造注入，无全局态 |
| `crates/plugin-sdk` | 驱动 ABI 契约 | 驱动作者的唯一 SDK |
| `apps/cloud` | relay：全部 handler、service、orchestration | handler 不写 SQL；组合根只有一份 |
| `web/` | Lit 3 前端 | 组件不直接 `fetch`；工具结果按 `viewKey` 渲染 |

## Harness 的分层

```
apps/cloud/src/domains/agent/
  session/           编排层：runner / trigger / wake / tools / todos / questions / approvals / hud
  prompt/            统一 prompt 组装
  tools/             工具注册、目录、viewKey
  host/              运行时宿主（旧路径，迁移中）
  thing_agent/       旧自治路径（迁移中）
        │
        ▼
crates/agent/
  port/              反腐败层：Tool / ModelProvider / AgentLoop / Memory / Observer / PromptSection / TurnEvent
  adapters/rig/      rig 0.42 桥接
  harness/           agenda / skill 状态等纯逻辑
  memory/            记忆纯逻辑
        │
        ▼
crates/policy        策略门（纯逻辑）
crates/skills        Skill 加载 / 信任
crates/db            session_events / effects / approvals / tasks 持久化
```

设计规则：

- **一个 Turn 一个入口**：`SessionRunner` 负责安装 `TurnContext`、驱动 `AgentLoop`、把 `TurnEvent` 写入 `session_events`、收尾。消息持久化与反思仍由 chat 组合层负责。
- **工具目录唯一**：模型可见工具名在 `apps/cloud/src/domains/agent/tools/catalog.rs` 冻结；每个工具有一个稳定 `viewKey`，前端 `web/src/ui/tool-views/` 按它渲染。不要在页面里 switch 工具结果 JSON。
- **两条账本不混**：`session_events` 是唯一 UI 时间线；`hub_ledger`（`runtime.v1`）是安全 / 审计账本，不喂 UI。
- **技能串行**：一轮内同一时间只有一个 active skill，`complete_skill` 结算后自动注入下一个；顺序来自工作区 `TURN_BRIEF.md`。
- **安全在工具层**：权限模式只决定「要不要逐次批准」，不决定「能不能绕过 Effect / 联锁 / unknown 对账」。

## 数据与状态

| 事实 | 唯一写者 |
|---|---|
| Session 事件 / UI 时间线 | `Db::append_session_event` / `apply_workspace_transition` |
| Effects（动作意图与终态） | `crates/db/src/harness_effect.rs` 中的 Harness 转移 |
| Task / Run / Wake | 所属 workspace generation：`crates/db/src/harness_task.rs` + Task runtime |
| Device jobs | 所属 workspace generation：`harness_effect.rs` / `harness_job.rs` |
| Approvals / decisions | workspace DB 的 `decisions` |
| Commands / wakes | workspace 的 `commands` 与 `task_wake_outbox` |

Harness 数据按 workspace 隔离，位于 `data/agents/<workspace>/harness/harness.db`；平台库只保留平台级数据。旧的 platform runtime 表（`agent_tasks`、`task_wake_outbox`、`device_jobs`、`task_approvals`）已退役，只有 schema 与测试夹具保留。

## 新增行为时改哪里

| 需求 | 落点 |
|---|---|
| 新场景（巡检、节能、视频巡检…） | 工作区 `skills/*.md` + `TURN_BRIEF.md`，不改 Rust |
| 新设备能力 | 驱动 / declaration；工具层只消费标准动作与 Source |
| 新 Agent 工具 | 工具实现 + `catalog.rs` 条目 + `tool-views/` 视图 |
| 新业务域 API | `apps/cloud/src/domains/<domain>/` 的 handler / service / dto |
| 新表 / 查询 | `crates/db/src/<domain>.rs` + 迁移；handler 不写 SQL |
| 新跨域编排 | `apps/cloud` 内的普通模块调用，不做 hook / port / edge |

## 延伸阅读

- [Harness 模型](/guide/harness)
- [Harness API](/api/harness)
- [事件处理架构](/technical/event-handler-architecture)
- [配置系统](/technical/configuration/configuration-system)
- [AGENTS.md](https://github.com/Grong/tinyiothub/blob/main/AGENTS.md)
