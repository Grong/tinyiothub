# LLM Provider 配置化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把写死 MiniMax 的 LLM 接入换成 `[llm]` 配置表，让 AI 大脑可指向任意 OpenAI 兼容服务（首个目标：内网 Strata `iq3_s`）。

**Architecture:** 配置层新增 `LlmConfig{default, providers}`；agent crate 的全局单值 `MinimaxSettings` 换成 `ProviderRegistry`；组合根按 `llm.default` 解析出生效 provider 并注册，四类消费者（主脑 factory、标签建议、记忆服务、能力探测）统一走 `default_provider_factory()`。运行时语义不变：进程内一个生效 provider。

**Tech Stack:** Rust 2024、serde/BTreeMap、config crate（env 覆盖）、reqwest + rig adapter（现有 `StreamingOpenAiPort` 不改协议）。

**Spec:** `docs/superpowers/specs/2026-12-11-llm-provider-config-design.md`

## Global Constraints

- 只支持 OpenAI 兼容协议（`POST {base_url}/chat/completions`）；不引入 `kind` 判别字段。
- 同一时刻一个生效 provider；本计划不做运行时切换、不做库表、不做 UI。
- 归因不扩封闭枚举：`ModelProviderKind::Custom` + `alias()` 返回 provider 名。
- 模型 id 不落库：一律从生效 provider 解析（生产路径都是 `AgentRuntimeConfig::default()`）。
- 最终状态不含 `[minimax]` 配置段、`MinimaxConfig`、`MinimaxSettings`、`set_minimax_settings`、`minimax_provider_factory`、`MinimaxTagSuggester`、`MinimaxLlmProvider`、`create_minimax_provider`。
- 每个任务结束工作区必须能编译、目标 crate 测试通过；不得留下半迁移提交。
- `crates/agent` 属高风险区：完成任务 2 与任务 3 后各跑一次 `cargo clippy --workspace --all-targets -- -D warnings`。
- 不在任何会进版本控制的文件里写入真实 API key。

## Review Focus

- `[llm]` 配了多个 provider 但漏写 `default`：启动应报错，不能随机挑一个或静默用第一个。
- `default` 拼错 provider 名：启动应报错且错误信息包含该名字。
- `TINYIOTHUB__LLM__PROVIDERS__<NAME>__BASE_URL` 环境变量应覆盖 TOML 同名字段（部署常用）。
- `context_window = 0`：应在 `validate()` 被拒，而不是运行到测量阶段炸。
- 端点不支持 tools（Strata 的 `iq3_s` 尚未验证）：应表现为 provider 返回的 HTTP 400 透传错误，而不是空跑一轮看似成功的回复。
- 只配一个 provider 且不写 `default`：应直接可用，不逼用户写冗余配置。

---

### Task 1: core 增加 `[llm]` 配置类型与解析规则

**Files:**
- Modify: `crates/core/src/config.rs`（在 `AgentSettings` 之后 ~L136 插入新类型；`ApplicationSettings` ~L1002 加字段；`validate()` ~L1033 加分支；文件末尾测试模块追加）

**Interfaces:**
- Consumes: 现有 `ConfigError::ValidationError(String)`。
- Produces:
  - `pub struct LlmProviderConfig { pub base_url: String, pub auth_token: String, pub model: String, pub context_window: Option<u64>, pub tokenize_url: Option<String>, pub counting_method: Option<String> }`（`Serialize + Deserialize`，`auth_token` serde default 空串）
  - `pub struct LlmConfig { pub default: Option<String>, pub providers: std::collections::BTreeMap<String, LlmProviderConfig> }`
  - `impl LlmConfig { pub fn resolve_default(&self) -> Result<(&str, &LlmProviderConfig), ConfigError>; pub fn validate(&self) -> Result<(), ConfigError> }`
  - `ApplicationSettings { ..., pub llm: Option<LlmConfig> }`（`minimax` 字段本任务保留，任务 3 删除）

- [ ] **Step 1: 写失败的测试**

在 `crates/core/src/config.rs` 追加 `#[cfg(test)] mod llm_config_tests`，用 `serde_json::from_value` 构造（core 没有 toml dev-dependency）：

```rust
fn llm(value: serde_json::Value) -> LlmConfig {
    serde_json::from_value(value).expect("llm config")
}

#[test]
fn llm_default_names_the_active_provider() {
    let cfg = llm(serde_json::json!({
        "default": "strata",
        "providers": {
            "strata": {"base_url": "http://172.31.176.1:47832/v1", "auth_token": "k", "model": "iq3_s"},
            "minimax": {"base_url": "https://api.minimax.chat/v1", "model": "MiniMax-M2.7-highspeed"}
        }
    }));
    let (name, provider) = cfg.resolve_default().expect("resolve");
    assert_eq!(name, "strata");
    assert_eq!(provider.model, "iq3_s");
    assert_eq!(provider.auth_token, "k");
}

#[test]
fn llm_single_provider_needs_no_default() { /* providers 只有 "only"；resolve_default() 得到 ("only", _) */ }

#[test]
fn llm_multiple_providers_require_explicit_default() { /* 两个 provider，无 default；错误串包含 "llm.default is required" */ }

#[test]
fn llm_unknown_default_is_rejected() { /* default="nope"；错误串包含 "nope" */ }

#[test]
fn llm_empty_provider_table_is_rejected() { /* providers: {}；错误串包含 "at least one provider" */ }

#[test]
fn llm_zero_context_window_is_rejected() { /* context_window: 0；cfg.validate() 错误串包含 "context_window" */ }

#[test]
fn llm_optional_fields_default_to_none() { /* 只给 base_url+model；tokenize_url/counting_method 为 None、auth_token 为 "" */ }
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p core llm_`
Expected: 编译失败（`LlmConfig` / `resolve_default` 未定义）

- [ ] **Step 3: 实现类型与解析**

`resolve_default` 只做选择规则：空表 → `"llm.providers must define at least one provider"`；无 `default` 且只有一个 → 返回它；无 `default` 且多个 → `"llm.default is required when llm.providers has more than one provider"`；`default` 查不到 → `format!("llm.default '{name}' does not match any provider in llm.providers")`。

`validate` 先调 `resolve_default`，再逐 provider 校验：`base_url` 空 → `format!("llm.providers.{name}.base_url must not be empty")`；`model` 空 → `...model must not be empty`；`context_window == Some(0)` → `...context_window must be greater than 0`。

`ApplicationSettings::validate()` 加 `if let Some(llm) = &self.llm { llm.validate()?; }`。字段声明：

```rust
#[serde(default)]
pub llm: Option<LlmConfig>,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p core llm_config_tests`
Expected: 7 passed

- [ ] **Step 5: 确认工作区仍可编译**

Run: `cargo build --workspace`
Expected: 成功（`minimax` 字段未删，云侧消费者不受影响）

- [ ] **Step 6: 提交**

```bash
git add crates/core/src/config.rs
git commit -m "feat(core): add [llm] provider table with default resolution"
```

---

### Task 2: provider 注册表 + 组合层接线（原子任务）

本任务把 agent 的 provider 缝从"单值 MinimaxSettings"换成"注册表"，并一次性改完云侧所有调用点——只有两半同时改，工作区才编译得过。

**Files:**
- Modify: `crates/agent/src/provider.rs`（整体重写，63 行）
- Modify: `crates/agent/src/adapters/rig/provider.rs:1082-1150`（`StreamingOpenAiPort` 构造与归因）、`:632-700`（`RigMinimaxAsPort` → `RigModelAsPort`）
- Modify: `crates/agent/src/adapters/rig/tests.rs:1885, 2735, 2786`（构造参数、`RigModelAsPort` 新名）
- Modify: `apps/cloud/src/state.rs:219`（字段）、`:358-404`（注册）、`:515-521`（标签建议）、`:547`、`:936-1000`（`MinimaxTagSuggester` → `LlmTagSuggester`）
- Modify: `apps/cloud/src/shared/config/mod.rs:41-58`（`create_provider` + `provider_settings` + `active_provider`）
- Modify: `apps/cloud/src/shared/llm_provider.rs`（`LlmProviderAdapter`）
- Modify: `apps/cloud/src/shared/service_manager.rs:478, 512, 627-629`
- Modify: `apps/cloud/src/domains/agent/session/chat/service.rs:582`、`apps/cloud/src/domains/agent/pool/chat.rs:176`
- Modify: `apps/cloud/src/tests/judgment_eval_tests.rs:62-73`

**Interfaces:**
- Consumes: Task 1 的 `LlmConfig` / `LlmProviderConfig` / `resolve_default()`。
- Produces:
  - `#[derive(Debug, Clone, Default)] pub struct ProviderSettings { name, base_url, auth_token, model, context_window: Option<u64>, tokenize_url: Option<String>, counting_method: Option<String> }`
  - `ProviderRegistry { default: String, providers: BTreeMap<String, ProviderSettings> }`，`impl ProviderRegistry { pub fn default_provider(&self) -> Option<&ProviderSettings>; pub fn get(&self, name: &str) -> Option<&ProviderSettings> }`
  - `set_provider_registry(ProviderRegistry)`、`provider_registry() -> Option<ProviderRegistry>`、`provider_settings(name: &str) -> Option<ProviderSettings>`
  - `create_provider_with(&ProviderSettings) -> anyhow::Result<Box<dyn ModelProvider>>`、`create_provider(name: &str) -> anyhow::Result<Box<dyn ModelProvider>>`
  - `provider_factory(name: String) -> ProviderFactory`、`default_provider_factory() -> ProviderFactory`
  - `StreamingOpenAiPort::new(base_url: String, api_key: String, label: String)`、`with_tokenizer(tokenize_url: Option<String>, counting_method: Option<String>)`
  - cloud 侧：`crate::shared::config::{provider_settings(name: &str, cfg: &LlmProviderConfig) -> ProviderSettings, active_provider(llm: &LlmConfig) -> Result<ProviderSettings, ConfigError>, create_provider(&ProviderSettings) -> anyhow::Result<Box<dyn ModelProvider>>}`、`state.llm: Option<LlmConfig>`、`LlmTagSuggester { provider: ProviderSettings }`、`shared::llm_provider::LlmProviderAdapter`

- [ ] **Step 1: 写失败的 agent 测试**

`crates/agent/src/provider.rs` 末尾 `#[cfg(test)] mod tests`（不要断言全局静态，避免并行测试互相污染）：

```rust
#[test]
fn registry_resolves_default_and_named_provider() {
    // 两个 provider，default = "strata"（model "iq3_s"）
    // 断言 default_provider().unwrap().model == "iq3_s"
    // 断言 get("minimax").unwrap().model == "MiniMax-M2.7-highspeed"
    // 断言 get("missing").is_none()
}

#[test]
fn create_provider_with_carries_provider_name() {
    // ProviderSettings{ name: "strata", base_url: "http://127.0.0.1:1/v1", model: "iq3_s", ..Default 值 }
    // create_provider_with(&settings).expect(...) 成功（不触网）
    // 用 StreamingOpenAiPort 直接构造断言 alias() == "strata"
    // 断言 role() == Role::Provider(ProviderKind::Model(ModelProviderKind::Custom))
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p agent registry_resolves` 
Expected: 编译失败（`ProviderRegistry` 未定义）

- [ ] **Step 3: 重写 agent provider 缝**

`provider.rs`：删除 `MinimaxSettings` / `MINIMAX_SETTINGS` / `set_minimax_settings` / `minimax_settings` / `create_minimax_provider` / `create_minimax_provider_with` / `minimax_provider_factory`，换成上列类型与函数。`set_provider_registry` 内用 default provider 的 `model` 调 `crate::config::set_default_model`。`create_provider_with` 构造：

```rust
StreamingOpenAiPort::new(cfg.base_url.clone(), cfg.auth_token.clone(), cfg.name.clone())
    .with_window(cfg.context_window)
    .with_tokenizer(cfg.tokenize_url.clone(), cfg.counting_method.clone())
```

`create_default_provider` 在注册表缺失或 default 查不到时返回 `anyhow!` 错误（消息含 provider 名与 `[llm]`）。

- [ ] **Step 4: 改 rig adapter**

`StreamingOpenAiPort`：`new` 接收 `label` 并存 `label: String`；删除三处 `std::env::var("TINYIOTHUB__MINIMAX__…")` 读取（改为 `None` 初值，由 `with_tokenizer` 覆盖）；`Attributable` 改为 `Role::Provider(ProviderKind::Model(ModelProviderKind::Custom))` + `fn alias(&self) -> &str { &self.label }`。`RigMinimaxAsPort` 更名 `RigModelAsPort`，其 `alias()` 返回 `"model"`、kind 用 `Custom`。

- [ ] **Step 5: 接线云侧**

`shared/config/mod.rs` 增加三个函数（`create_provider` 内部调 `tinyiothub_agent::provider::create_provider_with`）。`state.rs`：字段 `pub llm: Option<tinyiothub_core::config::LlmConfig>`；启动时

```rust
let llm_config = settings.llm.clone().expect("[llm] section is required — set llm.default and at least one llm.providers entry");
let active = crate::shared::config::active_provider(&llm_config).expect("[llm] config is validated at load time");
tinyiothub_agent::provider::set_provider_registry(/* default: active.name, providers: 全表映射 */);
```

标签建议改为 `LlmTagSuggester { provider: active.clone() }`（`settings.llm.is_some()` 时构造）；`chat` 用 `create_provider(&self.provider)` 且 model 用 `self.provider.model`。四处 factory 调用改 `tinyiothub_agent::provider::default_provider_factory()`。`judgment_eval_tests.rs` 改为从 `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` 读环境并注册单 provider 注册表。

- [ ] **Step 6: 跑测试确认通过**

Run: `cargo test -p agent && cargo test -p tinyiothub-cloud --lib`
Expected: 全部通过

- [ ] **Step 7: lint 与构建**

Run: `cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace`
Expected: 无警告、构建成功

- [ ] **Step 8: 提交**

```bash
git add -A crates/agent apps/cloud
git commit -m "feat(agent): provider registry replaces single minimax settings"
```

---

### Task 3: 删除 minimax 残留并中性化兜底

**Files:**
- Modify: `crates/core/src/config.rs`（删 `MinimaxConfig`、`default_minimax_model`、`minimax` 字段与 validate 分支、`minimax_config_tests`）
- Modify: `crates/agent/src/provider.rs`（确认无 `Minimax*` 符号）
- Modify: `crates/agent/src/config.rs:9, 27-31, 65`（注释与兜底模型）
- Modify: `apps/cloud/src/shared/config/mod.rs`（删 `create_minimax_provider`）
- Modify: 注释类引用：`apps/cloud/src/state.rs:200`、`apps/cloud/src/domains/agent/pool/chat.rs:162`、`apps/cloud/src/domains/agent/session/chat/service.rs:541-542`、`apps/cloud/src/domains/agent/session/ports.rs:5`、`apps/cloud/src/domains/tenant/mod.rs:27`、`apps/cloud/src/domains/tenant/workspace/handler.rs:584`、`apps/cloud/src/domains/tenant/legacy/mod.rs:12`
- Test: `crates/agent/src/config.rs:139, 300`（默认模型断言）、`apps/cloud/src/domains/agent/session/factory.rs:432`、`apps/cloud/src/test_utils.rs:51-53`（`TINYIOTHUB__MINIMAX__*` → `TINYIOTHUB__LLM__PROVIDERS__TEST__*`）

**Interfaces:**
- Consumes: Task 2 完成后的注册表 API。
- Produces: 无新 API；移除 `ApplicationSettings.minimax`，`default_model()` 兜底改为中性字符串 `"unconfigured"`（保留 `tracing::warn!`，消息指向 `set_provider_registry`）。

- [ ] **Step 1: 删除并跑受影响测试**

删除上面列出的符号与注释；`default_model()` 兜底分支改为：

```rust
tracing::warn!("default_model() called before the composition layer registered a provider — falling back to 'unconfigured'");
"unconfigured".into()
```

把 `AgentRuntimeConfig` 测试里的 `"minimax-m2"` 断言同步为 `"unconfigured"` / `"test-model"`（`factory.rs:432` 用 `"test-model"`）。

- [ ] **Step 2: 跑测试确认通过**

Run: `cargo test -p core && cargo test -p agent && cargo test -p tinyiothub-cloud --lib`
Expected: 全部通过

- [ ] **Step 3: 断言残留清零**

Run: `rg -n "MinimaxConfig|MinimaxSettings|set_minimax_settings|minimax_provider_factory|MinimaxTagSuggester|MinimaxLlmProvider|create_minimax_provider" --glob '!docs/**' --glob '!.claude/**' --glob '!CHANGELOG.md'`
Expected: 无输出

- [ ] **Step 4: 提交**

```bash
git add -A
git commit -m "refactor: drop minimax-specific config and provider remnants"
```

---

### Task 4: 配置文件、文档与 CHANGELOG

**Files:**
- Modify: `app_settings.example.toml:198-203`
- Modify: `app_settings.toml:198-201`（本地未跟踪文件，保留原 MiniMax key，新增 strata 段并置 `default = "strata"`）
- Modify: `deploy/config/cloud.toml:243-246`
- Modify: `docs/getting-started/configuration.md`、`docs/getting-started/installation.md`、`docs/deployment/docker.md`、`docs/deployment/single-process.md`、`deploy/docker/README.md`、`docs/runbooks/assistant-suppression.md`、`docs/dev/assistant-suppression.md`
- Modify: `CHANGELOG.md`
- Test: `apps/cloud/src/shared/config/mod.rs` 追加 `app_settings_example_parses` 与 `llm_env_override_wins`

**Interfaces:**
- Consumes: Task 1 的 `LlmConfig`、`config` crate（cloud 已有依赖）。
- Produces: 示例配置与文档统一为 `[llm]` 形状；环境变量名统一为 `TINYIOTHUB__LLM__PROVIDERS__<NAME>__<FIELD>`。

- [ ] **Step 1: 写失败的测试**

`apps/cloud/src/shared/config/mod.rs`：

```rust
#[test]
fn app_settings_example_parses() {
    // config::File::with_name(concat!(env!("CARGO_MANIFEST_DIR"), "/../../app_settings.example"))
    // try_deserialize::<ApplicationSettings>() 成功
    // llm.as_ref().expect("example must configure llm").resolve_default() 得到 "minimax"
}

#[test]
fn llm_env_override_wins() {
    // 用唯一前缀 TINYIOTHUBLLMTEST + separator "__" 建 Config（不碰进程已有的 TINYIOTHUB 变量）
    // 设置 TINYIOTHUBLLMTEST__PROVIDERS__STRATA__BASE_URL=http://127.0.0.1:9/v1
    // try_deserialize::<LlmConfig>() 后 providers["strata"].base_url == "http://127.0.0.1:9/v1"
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test -p tinyiothub-cloud app_settings_example_parses`
Expected: 失败（示例文件仍是 `[minimax]`，`llm` 为 None）

- [ ] **Step 3: 改配置文件与文档**

示例文件：

```toml
[llm]
default = "minimax"

[llm.providers.minimax]
base_url = "https://api.minimax.chat/v1"
auth_token = ""
model = "MiniMax-M2.7-highspeed"
# context_window = 200000

# 内网 OpenAI 兼容服务示例（如 Strata）：
# [llm.providers.strata]
# base_url = "http://172.31.176.1:47832/v1"
# auth_token = ""
# model = "iq3_s"
```

`app_settings.toml`（本地）加 `[llm.providers.strata]` 并把 `default` 指向它，`auth_token` 留空由 `TINYIOTHUB__LLM__PROVIDERS__STRATA__AUTH_TOKEN` 注入——不要把新 key 写进任何会进版本控制的文件。文档里所有 `TINYIOTHUB__MINIMAX__*` 改为 `TINYIOTHUB__LLM__PROVIDERS__MINIMAX__*`；`CHANGELOG.md` 加一条 breaking：`[minimax]` → `[llm]`，部署需改配置。

- [ ] **Step 4: 跑测试确认通过**

Run: `cargo test -p tinyiothub-cloud --lib config`
Expected: 通过

- [ ] **Step 5: 提交**

```bash
git add app_settings.example.toml deploy docs CHANGELOG.md apps/cloud/src/shared/config/mod.rs
git commit -m "docs: document [llm] provider configuration"
```

---

### Task 5: Strata 端到端验证（人工）

**Files:** 无（验证记录写进 PR 描述）

**Interfaces:**
- Consumes: Task 4 的本地配置。
- Produces: 结论——`iq3_s` 能否作为主脑。

**已在 2026-12-11 预验证**（`192.168.3.102:47832`，模型 `iq3_s`）：`/v1/models` 200，返回上下文 131072、输入支持 text+image；带 `tools` 的请求返回 `tool_calls` 且 `tool_call_id` 往返成功；SSE 流式接受 `stream_options.include_usage`，末块 `choices: []` + `usage`，结尾 `[DONE]`，夹带 `: keep-alive` 注释行（解析器跳过非 `data:` 行）。**`iq3_s` 可作主脑**。以下步骤保留为回归验证。

- [ ] **Step 1: 确认端点可达**

Run: `curl -sS -m 8 -H "Authorization: Bearer $STRATA_KEY" http://192.168.3.102:47832/v1/models`
Expected: `data[0].id == "iq3_s"`，`architecture.input_modalities` 含 `text`

- [ ] **Step 2: 验证 function calling**

Run: 带 `tools`（`get_weather`）的 `POST /v1/chat/completions`，检查 `choices[0].message.tool_calls`
Expected: 非空，`finish_reason == "tool_calls"`

- [ ] **Step 3: 验证流式与 usage**

Run: 同请求改 `"stream": true, "stream_options": {"include_usage": true}`
Expected: SSE 正常；末块含 `usage.prompt_tokens_details.cached_tokens`；以 `[DONE]` 结束

- [ ] **Step 4: 起服务实测**

Run: `cargo run -p tinyiothub-cloud`（配置 `default = "strata"`），前端发一句必须调工具的指令（如"列出所有设备"）
Expected: 模型发起 `list_devices` 工具调用并给出结果；thinking 流正常显示

- [ ] **Step 5: 全量门禁**

Run: `just ci`
Expected: 通过

