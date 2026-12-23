# LLM Provider 配置化设计（多模型接入）

日期：2026-12-11
状态：已批准并实现

## 意图

AI 大脑当前只认 MiniMax：配置只有单段 `[minimax]`，组合根硬装配一条 provider，归因与默认模型都写死。目标是让它能指向任意 OpenAI 兼容的服务——第一个真实需求是内网 Strata（`http://192.168.3.102:47831/v1`，模型 `iq3_s`），后续同类服务只改配置不改代码。

为什么：不被单一模型厂商绑死；内网模型数据不出网；换模型可对比效果。

## 目标

- `[llm]` 段取代 `[minimax]`：一个 `default` 指针 + 一张 `providers` 表。
- 每个 provider：`base_url`、`auth_token`、`model`，可选 `context_window`、`tokenize_url`、`counting_method`。
- 组合根按 `default` 构建一个 provider，进程内全局生效（主脑、聊天、标签建议、记忆服务共用）。
- 归因、日志别名、默认模型 id 全部随生效 provider 走，不再出现 vendor 写死。
- `[minimax]` 不保留（已确认不需要兼容）。

## 非目标

- 运行时切换模型（无库表、无 UI）：本设计只做"改配置 → 重启生效"。
- 非 OpenAI 兼容协议（Anthropic messages、Gemini native）：不预先建 `kind` 判别字段。
- 按用途分模型、429 回退链、多 provider 并发、按工作区路由。
- 密钥存储改造：沿用今天的方式（TOML 或环境变量覆盖）。

## 约束

- `crates/agent` 是安全敏感区，改动集中在 provider 缝与 rig adapter；`port` 契约不动。
- 同一时刻只有一个生效 provider，与今天语义一致；`AgentPool` 缓存语义不变。
- 归因枚举是封闭的 `Copy` 枚举，不扩枚举：用 `ModelProviderKind::Custom` + `alias()` 返回 provider 名。
- 模型 id 不落库：所有生产路径都用 `AgentRuntimeConfig::default()`，模型从生效 provider 解析；切换 provider 后新建的 agent 自动用新模型。

## 方案（已与使用者确认）

- **A. 配置多 provider，启动时选一个生效** —— 采用。
- B. A + 页面里切模型（DB 存生效项 + 接口 + 设置页 + 池缓存按模型分桶）—— 推迟，A 之上可增量加。
- C. 按用途分模型 + 回退链 —— 否决，过早设计。

## 配置形状

```toml
[llm]
default = "strata"

[llm.providers.strata]
base_url = "http://192.168.3.102:47831/v1"
auth_token = ""
model = "iq3_s"
# context_window = 131072
# tokenize_url = "https://provider.example/tokenize"
# counting_method = "provider-tokenizer-v1"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = ""
model = "MiniMax-M2.7-highspeed"
```

解析规则：

| 情形 | 行为 |
|---|---|
| 无 `[llm]` | 标签建议等可选消费者为 None；主脑构建在组合根失败并给出指向 `[llm]` 的错误（替代今天的 `expect` 文案） |
| 未写 `default`，恰好一个 provider | 用该 provider |
| 未写 `default`，多个 provider | 启动失败，要求显式指定 |
| `default` 指向不存在的名字 | 启动失败 |
| `providers` 为空 | 启动失败 |

provider 名即 map key，同时也是日志别名与环境变量路径段，例如 `TINYIOTHUB__LLM__PROVIDERS__STRATA__BASE_URL`。

## 代码落点

| 位置 | 改动 |
|---|---|
| `crates/core/src/config.rs` | 删 `MinimaxConfig`；新增 `LlmProviderConfig` / `LlmConfig{default, providers: BTreeMap}`；`ApplicationSettings.minimax` → `llm: Option<LlmConfig>`；`validate()` 校验 base_url/model 非空、`context_window > 0`、`default` 可解析 |
| `crates/agent/src/provider.rs` | `MinimaxSettings` → `ProviderSettings`（含 name/label 与三个预算字段）；静态 settings 单值 → `ProviderRegistry`；`create_provider(name)`、`provider_factory(name)`、`default_provider_factory()`；注册时用 default provider 的 model 播种 `set_default_model` |
| `crates/agent/src/config.rs` | `default_model()` 兜底不再写 `"minimax-m2"`，改为中性兜底并保留响亮 warn |
| `crates/agent/src/adapters/rig/provider.rs` | `StreamingOpenAiPort` 持 `label`/`tokenize_url`/`counting_method`，删掉 `TINYIOTHUB__MINIMAX__*` env 读取；`Attributable` 用 `Custom` + label |
| `apps/cloud/src/state.rs` | 字段 `minimax` → `llm`；装配 registry；`MinimaxTagSuggester` → `LlmTagSuggester` |
| `apps/cloud/src/shared/config/mod.rs` | `create_minimax_provider` → `create_provider` |
| `apps/cloud/src/shared/llm_provider.rs` | `MinimaxLlmProvider` → `LlmProviderAdapter`（持有生效 provider settings） |
| `apps/cloud/src/shared/service_manager.rs`、`domains/agent/session/chat/service.rs`、`domains/agent/pool/chat.rs` | factory 调用改 `default_provider_factory()` |
| `app_settings.toml`、`app_settings.example.toml`、`deploy/config/cloud.toml` | 换成 `[llm]` 形状 |
| 文档 | `docs/getting-started/configuration.md`、`docs/deployment/*`、`docs/runbooks/assistant-suppression.md`、`docs/dev/assistant-suppression.md`、`CHANGELOG.md`（破坏性配置变更） |
| 测试 | `apps/cloud/src/test_utils.rs` env、`apps/cloud/src/tests/judgment_eval_tests.rs`、`crates/agent` 相关断言 |

## 验证

- 单测：`default` 缺省单 provider、`default` 指向缺失名字、`providers` 为空、`context_window = 0`、环境变量覆盖嵌套表。
- 手工：Strata 可达后探测 `GET /v1/models` 与带 `tools` 的 `POST /chat/completions`，确认 `tool_calls` 能往返；确认流式与 `stream_options.include_usage` 不会 400。
- `just ci`（Rust 全量）。

## 风险与未决

- **Strata 兼容性已验证（2026-12-11）**：`192.168.3.102:47832` 上 `iq3_s`（Qwen3.8-Flash-Next IQ3_S，上下文 131072，输入支持 text+image）具备 function calling：带 `tools` 的请求返回 `tool_calls`，`tool_call_id` 往返可用；SSE 流式正常，接受 `stream_options.include_usage`，末块 `choices: []` + `usage`（含 `prompt_tokens_details.cached_tokens`），结束时发 `[DONE]`，并夹带 `: keep-alive` 注释行（现有解析器跳过非 `data:` 行，不受影响）。`reasoning_content` 增量与现有解析一致。结论：`iq3_s` 可以作为主脑。
- **认证**：该实例要求 `Authorization: Bearer <key>`；`/v1/health` 不存在（404）。密钥只走环境变量或未跟踪的本地配置，不进版本控制。
- 无兼容层：所有现有部署必须改配置，靠 `CHANGELOG` 与示例文件说清。
- `crates/agent` 改动面（provider 缝 + adapter）属高风险区，需全量测试兜底。

## 我做的决定（供复核）

- 不建 `kind` 字段：当前唯一需要的协议就是 OpenAI chat/completions；等真有 Anthropic 原生协议再引入判别字段。
- `tokenize_url` / `counting_method` 从环境变量收进 provider 配置，与 `context_window` 同处一地。
- 归因用 `Custom` 而非扩枚举，避免为一个内网服务扩封闭分类。
