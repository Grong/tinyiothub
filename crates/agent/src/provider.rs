//! Provider 缝 — `ProviderFactory` 类型与 provider 注册表。
//!
//! 组合层启动时从 `[llm]` 配置注册 provider 表并选出生效项；provider 按
//! agent 构建（provider 是 per-agent 的）。引擎 provider 的具体构建住
//! adapters/rig（rig 是 adapter 内部细节）。

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::port::provider::ModelProvider;

/// Builds a fresh model provider per agent (providers are per-agent).
pub type ProviderFactory = Arc<dyn Fn() -> anyhow::Result<Box<dyn ModelProvider>> + Send + Sync>;

/// One configured provider, registered by the composition layer from `[llm]`.
#[derive(Debug, Clone, Default)]
pub struct ProviderSettings {
    /// Provider name from `[llm.providers.<name>]`; also the attribution label.
    pub name: String,
    pub base_url: String,
    pub auth_token: String,
    pub model: String,
    /// Model context window in tokens; `None` leaves measurement unavailable.
    pub context_window: Option<u64>,
    pub tokenize_url: Option<String>,
    pub counting_method: Option<String>,
}

/// Every configured provider plus the name of the one that serves calls.
#[derive(Debug, Clone, Default)]
pub struct ProviderRegistry {
    pub default: String,
    pub providers: BTreeMap<String, ProviderSettings>,
}

impl ProviderRegistry {
    pub fn default_provider(&self) -> Option<&ProviderSettings> {
        self.providers.get(&self.default)
    }

    pub fn get(&self, name: &str) -> Option<&ProviderSettings> {
        self.providers.get(name)
    }
}

static PROVIDER_REGISTRY: parking_lot::RwLock<Option<ProviderRegistry>> = parking_lot::RwLock::new(None);

/// Register the provider table (composition layer at startup). Also seeds
/// [`crate::config::set_default_model`] from the default provider.
pub fn set_provider_registry(registry: ProviderRegistry) {
    if let Some(model) = registry.default_provider().map(|provider| provider.model.clone()) {
        crate::config::set_default_model(model);
    }
    *PROVIDER_REGISTRY.write() = Some(registry);
}

/// The registered provider table, if any.
pub fn provider_registry() -> Option<ProviderRegistry> {
    PROVIDER_REGISTRY.read().clone()
}

/// Build the concrete OpenAI-compatible port for one provider. The provider
/// name travels as the attribution label, so logs and traces name the active
/// provider instead of a vendor constant.
pub fn create_port(cfg: &ProviderSettings) -> crate::adapters::rig::provider::StreamingOpenAiPort {
    crate::adapters::rig::provider::StreamingOpenAiPort::new(
        cfg.base_url.clone(),
        cfg.auth_token.clone(),
        cfg.name.clone(),
    )
    .with_window(cfg.context_window)
    .with_tokenizer(cfg.tokenize_url.clone(), cfg.counting_method.clone())
}

/// Create a model provider from explicit settings (the composition layer
/// passes its `[llm]` config slice here).
pub fn create_provider_with(cfg: &ProviderSettings) -> anyhow::Result<Box<dyn ModelProvider>> {
    Ok(Box::new(create_port(cfg)))
}

/// Create the provider named by `llm.default` from the registered table.
pub fn create_default_provider() -> anyhow::Result<Box<dyn ModelProvider>> {
    let registry = provider_registry().ok_or_else(|| anyhow::anyhow!("[llm] provider registry is not registered"))?;
    let cfg = registry.default_provider().cloned().ok_or_else(|| {
        anyhow::anyhow!(
            "llm.default '{}' does not match any registered provider",
            registry.default
        )
    })?;
    create_provider_with(&cfg)
}

/// Production provider factory — resolves `llm.default` from the table
/// registered by the composition layer (see [`set_provider_registry`]).
pub fn default_provider_factory() -> ProviderFactory {
    Arc::new(create_default_provider)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::port::attribution::{Attributable, ModelProviderKind, ProviderKind, Role};

    fn settings(name: &str, model: &str) -> ProviderSettings {
        ProviderSettings {
            name: name.to_string(),
            base_url: "http://127.0.0.1:1/v1".to_string(),
            auth_token: "k".to_string(),
            model: model.to_string(),
            context_window: None,
            tokenize_url: None,
            counting_method: None,
        }
    }

    fn registry() -> ProviderRegistry {
        ProviderRegistry {
            default: "strata".to_string(),
            providers: [
                ("strata".to_string(), settings("strata", "iq3_s")),
                ("minimax".to_string(), settings("minimax", "MiniMax-M2.7-highspeed")),
            ]
            .into_iter()
            .collect(),
        }
    }

    #[test]
    fn registry_resolves_default_and_named_provider() {
        let registry = registry();
        assert_eq!(registry.default_provider().expect("default").model, "iq3_s");
        assert_eq!(registry.get("minimax").expect("named").model, "MiniMax-M2.7-highspeed");
        assert!(registry.get("missing").is_none());
    }

    #[test]
    fn create_provider_with_carries_provider_name() {
        let port = create_port(&settings("strata", "iq3_s"));
        assert_eq!(port.alias(), "strata");
        assert_eq!(
            port.role(),
            Role::Provider(ProviderKind::Model(ModelProviderKind::Custom))
        );
    }
}
