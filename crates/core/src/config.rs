use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Configuration error type
#[derive(Debug)]
pub enum ConfigError {
    FileNotFound(String),
    ParseError(String),
    ValidationError(String),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ConfigError::FileNotFound(msg) => write!(f, "Config file not found: {}", msg),
            ConfigError::ParseError(msg) => write!(f, "Config parse error: {}", msg),
            ConfigError::ValidationError(msg) => write!(f, "Config validation error: {}", msg),
        }
    }
}

impl std::error::Error for ConfigError {}

/// Event security configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventSecurityConfig {
    pub enable_rbac: bool,
    pub enable_encryption: bool,
    pub enable_audit_log: bool,
    pub encryption_key: Option<String>,
    pub audit_retention_days: u32,
}

impl Default for EventSecurityConfig {
    fn default() -> Self {
        Self {
            enable_rbac: true,
            enable_encryption: true,
            enable_audit_log: true,
            encryption_key: None,
            audit_retention_days: 90,
        }
    }
}

/// System prompts configuration
///
/// Prompt content is now loaded from workspace files (IDENTITY.md, SOUL.md, etc.)
/// This config provides fallback defaults and runtime context injection.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SystemPromptsConfig {
    /// Workspace directory containing prompt files (IDENTITY.md, SOUL.md, etc.)
    /// Falls back to embedded templates if directory is empty or missing
    #[serde(default = "default_system_prompts_workspace_dir")]
    pub workspace_dir: String,
    /// Default persona for all agents (can be overridden per-agent via systemPrompt)
    /// Used as fallback when workspace has no USER.md with persona content
    #[serde(default = "default_system_prompt_persona")]
    pub persona: String,
    /// Additional context injected after persona (device state summary, etc.)
    #[serde(default)]
    pub context: String,
    /// Heartbeat system prompt — injected before each heartbeat task
    #[serde(default = "default_system_prompt_heartbeat")]
    pub heartbeat: String,
}

impl Default for SystemPromptsConfig {
    fn default() -> Self {
        Self {
            workspace_dir: default_system_prompts_workspace_dir(),
            persona: default_system_prompt_persona(),
            context: String::new(),
            heartbeat: default_system_prompt_heartbeat(),
        }
    }
}

fn default_system_prompts_workspace_dir() -> String {
    "./data/agents".to_string()
}

fn default_system_prompt_persona() -> String {
    "你是一个乐于助人的 IoT 助手。".to_string()
}

fn default_system_prompt_heartbeat() -> String {
    r#"你是一个云端 SaaS IoT 平台的维护助手。执行巡检任务时：
1. 只返回结构化的执行结果，不返回多余的分析过程
2. 如果任务无法完成，说明原因即可，不要编造数据
3. 重点关注设备的离线状态、告警堆积、数据异常"#
        .to_string()
}

/// Agent runtime configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AgentSettings {
    #[serde(default = "default_agent_memory_backend")]
    pub memory_backend: String,
    #[serde(default = "default_agent_observer_backend")]
    pub observer_backend: String,
    #[serde(default = "default_max_messages_before_compact")]
    pub max_messages_before_compact: usize,
    #[serde(default = "default_true")]
    pub enable_compaction: bool,
    #[serde(default)]
    pub system_prompts: SystemPromptsConfig,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            memory_backend: default_agent_memory_backend(),
            observer_backend: default_agent_observer_backend(),
            max_messages_before_compact: default_max_messages_before_compact(),
            enable_compaction: true,
            system_prompts: SystemPromptsConfig::default(),
        }
    }
}

fn default_agent_memory_backend() -> String {
    "sqlite".to_string()
}

fn default_agent_observer_backend() -> String {
    "log".to_string()
}

fn default_max_messages_before_compact() -> usize {
    50
}

/// One OpenAI-compatible chat-completions endpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct LlmProviderConfig {
    pub base_url: String,
    #[serde(default)]
    pub auth_token: String,
    pub model: String,
    #[serde(default)]
    pub context_window: Option<u64>,
    #[serde(default)]
    pub tokenize_url: Option<String>,
    #[serde(default)]
    pub counting_method: Option<String>,
}

/// The provider table; `default` names the provider that serves every call.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct LlmConfig {
    #[serde(default)]
    pub default: Option<String>,
    #[serde(default)]
    pub providers: std::collections::BTreeMap<String, LlmProviderConfig>,
}

impl LlmConfig {
    /// The provider that serves every model call, with its configured name.
    pub fn resolve_default(&self) -> Result<(&str, &LlmProviderConfig), ConfigError> {
        if let Some(name) = &self.default {
            return self
                .providers
                .get_key_value(name.as_str())
                .map(|(key, provider)| (key.as_str(), provider))
                .ok_or_else(|| {
                    ConfigError::ValidationError(format!(
                        "llm.default '{name}' does not match any provider in llm.providers"
                    ))
                });
        }
        let mut providers = self.providers.iter();
        let Some((name, provider)) = providers.next() else {
            return Err(ConfigError::ValidationError(
                "llm.providers must define at least one provider".to_string(),
            ));
        };
        if providers.next().is_some() {
            return Err(ConfigError::ValidationError(
                "llm.default is required when llm.providers has more than one provider".to_string(),
            ));
        }
        Ok((name.as_str(), provider))
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        self.resolve_default()?;
        for (name, provider) in &self.providers {
            if provider.base_url.trim().is_empty() {
                return Err(ConfigError::ValidationError(format!(
                    "llm.providers.{name}.base_url must not be empty"
                )));
            }
            if provider.model.trim().is_empty() {
                return Err(ConfigError::ValidationError(format!(
                    "llm.providers.{name}.model must not be empty"
                )));
            }
            if provider.context_window == Some(0) {
                return Err(ConfigError::ValidationError(format!(
                    "llm.providers.{name}.context_window must be greater than 0"
                )));
            }
        }
        Ok(())
    }
}

/// MiniMax GLM provider configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MinimaxConfig {
    pub base_url: String,
    pub auth_token: String,
    #[serde(default = "default_minimax_model")]
    pub model: String,
    /// Model context window in tokens. Optional while context derivation is
    /// not enabled; required once it is.
    #[serde(default)]
    pub context_window: Option<u64>,
}

impl MinimaxConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        if let Some(window) = self.context_window
            && window == 0
        {
            return Err(ConfigError::ValidationError(
                "minimax.context_window must be greater than 0".to_string(),
            ));
        }
        Ok(())
    }
}

fn default_minimax_model() -> String {
    "MiniMax-M2.7-highspeed".to_string()
}

/// Event system configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct EventSettings {
    #[serde(default)]
    pub security: EventSecurityConfig,
}

/// HarmonyOS configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct HarmonyosConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// Seed configuration — bootstrap data seeding (Task 3 two-tier seed module).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SeedConfig {
    /// Seed the demo scenario (8 demo devices + properties/actions/tags/alarms)
    /// after the always-on system tier.
    /// CEO review F15：默认 **false**——默认配置的生产部署不应附带演示设备
    /// 与演示数据；开发流程经 app_settings.example.toml 显式置 true。
    #[serde(default = "default_false")]
    pub demo_data: bool,
}

impl Default for SeedConfig {
    fn default() -> Self {
        Self {
            demo_data: default_false(),
        }
    }
}

/// Redis configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RedisConfig {
    pub url: String,
    #[serde(default = "default_redis_max_connections")]
    pub max_connections: u32,
}

fn default_redis_max_connections() -> u32 {
    16
}

/// Server configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    #[serde(default = "default_static_dir")]
    pub static_files_dir: String,
    #[serde(default = "default_upload_dir")]
    pub upload_dir: String,
    #[serde(default = "default_true")]
    pub enable_cors: bool,
    #[serde(default = "default_cors_origins")]
    pub cors_origins: Vec<String>,
    #[serde(default = "default_max_connections")]
    pub max_connections: usize,
    #[serde(default = "default_timeout")]
    pub request_timeout_secs: u64,
}

/// Database configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DatabaseConfig {
    pub url: String,
    #[serde(default = "default_db_max_connections")]
    pub max_connections: u32,
    #[serde(default = "default_db_min_connections")]
    pub min_connections: u32,
    #[serde(default = "default_timeout")]
    pub connect_timeout_secs: u64,
    #[serde(default = "default_query_timeout")]
    pub query_timeout_secs: u64,
    #[serde(default)]
    pub log_queries: bool,
    #[serde(default = "default_true")]
    pub auto_migrate: bool,
}

/// MQTT configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MqttConfig {
    pub primary: MqttBrokerConfig,
    #[serde(default)]
    pub secondary: Option<MqttBrokerConfig>,
    pub client: MqttClientConfig,
    pub topics: MqttTopicConfig,
}

/// MQTT broker configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MqttBrokerConfig {
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub use_tls: bool,
    #[serde(default = "default_timeout")]
    pub connect_timeout_secs: u64,
    #[serde(default = "default_keep_alive")]
    pub keep_alive_secs: u64,
}

/// MQTT client configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MqttClientConfig {
    pub client_id: String,
    #[serde(default = "default_true")]
    pub clean_session: bool,
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    #[serde(default = "default_max_retries")]
    pub max_reconnect_attempts: u32,
    #[serde(default = "default_reconnect_delay")]
    pub reconnect_delay_secs: u64,
    #[serde(default = "default_queue_size")]
    pub message_queue_size: usize,
}

/// MQTT topic configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MqttTopicConfig {
    pub prefix: String,
    pub heartbeat: String,
    pub device_registration: String,
    pub command: String,
    pub data_upload: String,
    pub alarm: String,
    #[serde(default = "default_qos")]
    pub publish_qos: u8,
    #[serde(default = "default_qos")]
    pub subscribe_qos: u8,
}

/// Logging configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct LoggingConfig {
    pub level: String,
    #[serde(default = "default_true")]
    pub console_enabled: bool,
    #[serde(default = "default_true")]
    pub file_enabled: bool,
    #[serde(default = "default_log_path")]
    pub file_path: PathBuf,
    #[serde(default = "default_log_size")]
    pub max_file_size_mb: u64,
    #[serde(default = "default_log_files")]
    pub max_files: u32,
    #[serde(default = "default_log_format")]
    pub format: String,
    #[serde(default)]
    pub structured: bool,
}

/// Security configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SecurityConfig {
    pub jwt: JwtConfig,
    #[serde(default)]
    pub session: SessionConfig,
    #[serde(default)]
    pub rate_limiting: RateLimitingConfig,
    #[serde(default)]
    pub password_policy: PasswordPolicyConfig,
}

/// Password policy configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct PasswordPolicyConfig {
    #[serde(default = "default_password_min_length")]
    pub min_length: u32,
    #[serde(default = "default_true")]
    pub require_uppercase: bool,
    #[serde(default = "default_true")]
    pub require_lowercase: bool,
    #[serde(default = "default_true")]
    pub require_numbers: bool,
    #[serde(default = "default_false")]
    pub require_special_chars: bool,
}

fn default_password_min_length() -> u32 {
    8
}

/// JWT configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct JwtConfig {
    pub secret: String,
    pub expiration_secs: u64,
    pub issuer: String,
    pub audience: String,
    #[serde(default = "default_jwt_algorithm")]
    pub algorithm: String,
}

/// Session configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct SessionConfig {
    #[serde(default = "default_session_timeout")]
    pub timeout_secs: u64,
    #[serde(default = "default_max_sessions")]
    pub max_concurrent_sessions: u32,
    #[serde(default)]
    pub persistent: bool,
    #[serde(default = "default_storage_type")]
    pub storage_type: String,
}

/// Rate limiting configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct RateLimitingConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_rate_limit")]
    pub requests_per_minute: u32,
    #[serde(default = "default_auth_rate_limit")]
    pub auth_requests_per_minute: u32,
    #[serde(default = "default_burst_size")]
    pub burst_size: u32,
}

/// Network configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct NetworkConfig {
    #[serde(default)]
    pub interface: NetworkInterfaceConfig,
    #[serde(default)]
    pub ntp: NtpConfig,
    #[serde(default)]
    pub defaults: NetworkDefaultsConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct NetworkInterfaceConfig {
    #[serde(default = "default_true")]
    pub use_dhcp: bool,
    #[serde(default = "default_interface_name")]
    pub interface_name: String,
    #[serde(default)]
    pub static_ip: Option<String>,
    #[serde(default)]
    pub gateway: Option<String>,
    #[serde(default)]
    pub subnet_mask: Option<String>,
}

impl Default for NetworkInterfaceConfig {
    fn default() -> Self {
        Self {
            use_dhcp: true,
            interface_name: "eth0".to_string(),
            static_ip: None,
            gateway: None,
            subnet_mask: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct NtpConfig {
    #[serde(default = "default_ntp_servers")]
    pub servers: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl Default for NtpConfig {
    fn default() -> Self {
        Self {
            servers: vec!["pool.ntp.org".to_string()],
            enabled: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct NetworkDefaultsConfig {
    #[serde(default = "default_ip_address")]
    pub ip_address: String,
    #[serde(default = "default_gateway")]
    pub gateway: String,
    #[serde(default = "default_subnet_mask")]
    pub subnet_mask: String,
    #[serde(default = "default_dns_primary")]
    pub dns_primary: String,
    #[serde(default = "default_dns_secondary")]
    pub dns_secondary: String,
}

impl Default for NetworkDefaultsConfig {
    fn default() -> Self {
        Self {
            ip_address: default_ip_address(),
            gateway: default_gateway(),
            subnet_mask: default_subnet_mask(),
            dns_primary: default_dns_primary(),
            dns_secondary: default_dns_secondary(),
        }
    }
}

fn default_ip_address() -> String {
    "0.0.0.0".to_string()
}
fn default_gateway() -> String {
    "0.0.0.0".to_string()
}
fn default_subnet_mask() -> String {
    "255.255.255.0".to_string()
}
fn default_dns_primary() -> String {
    "8.8.8.8".to_string()
}
fn default_dns_secondary() -> String {
    "8.8.4.4".to_string()
}

/// Thing configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ThingConfig {
    #[serde(default)]
    pub serial_number: String,
    #[serde(default = "default_device_name")]
    pub name: String,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub data_collection: DataCollectionConfig,
    #[serde(default)]
    pub drivers: DriverConfig,
    #[serde(default)]
    pub hardware: HardwareConfig,
}

impl Default for ThingConfig {
    fn default() -> Self {
        Self {
            serial_number: String::new(),
            name: "TinyIoTHub".to_string(),
            location: String::new(),
            data_collection: DataCollectionConfig::default(),
            drivers: DriverConfig::default(),
            hardware: HardwareConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DataCollectionConfig {
    #[serde(default = "default_collection_interval")]
    pub interval_secs: u64,
    #[serde(default = "default_batch_size")]
    pub batch_size: usize,
}

impl Default for DataCollectionConfig {
    fn default() -> Self {
        Self {
            interval_secs: 10,
            batch_size: 100,
        }
    }
}

fn default_batch_size() -> usize {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DriverConfig {
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
    #[serde(default = "default_max_retries")]
    pub max_retries: u32,
    #[serde(default = "default_retry_delay")]
    pub retry_delay_ms: u64,
    #[serde(default = "default_drivers_dir")]
    pub dynamic_drivers_dir: String,
    #[serde(default = "default_true")]
    pub auto_load_on_startup: bool,
}

impl Default for DriverConfig {
    fn default() -> Self {
        Self {
            timeout_secs: 30,
            max_retries: 3,
            retry_delay_ms: 1000,
            dynamic_drivers_dir: "drivers".to_string(),
            auto_load_on_startup: true,
        }
    }
}

fn default_drivers_dir() -> String {
    "drivers".to_string()
}

fn default_retry_delay() -> u64 {
    1000
}

/// Hardware configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct HardwareConfig {
    #[serde(default)]
    pub serial_ports: Vec<SerialPortConfig>,
    #[serde(default)]
    pub display: Option<DisplayConfig>,
    #[serde(default)]
    pub leds: Vec<LedConfig>,
}

/// Serial port configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SerialPortConfig {
    pub name: String,
    pub device_path: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: u8,
    pub parity: String,
    pub flow_control: String,
    pub timeout_ms: u64,
}

/// Display configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct DisplayConfig {
    pub width: u32,
    pub height: u32,
    #[serde(default = "default_display_type")]
    pub display_type: String,
}

fn default_display_type() -> String {
    "lcd".to_string()
}

/// LED configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct LedConfig {
    pub name: String,
    pub pin: u32,
    #[serde(default = "default_true")]
    pub active_high: bool,
}

/// Monitoring configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct MonitoringConfig {
    #[serde(default)]
    pub health_check: HealthCheckConfig,
    #[serde(default)]
    pub metrics: MetricsConfig,
    #[serde(default)]
    pub alerting: AlertingConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct HealthCheckConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_health_interval")]
    pub interval_secs: u64,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
}

fn default_health_interval() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct MetricsConfig {
    #[serde(default = "default_false")]
    pub enabled: bool,
    #[serde(default = "default_metrics_interval")]
    pub collection_interval_secs: u64,
    #[serde(default = "default_metrics_format")]
    pub export_format: String,
}

fn default_metrics_interval() -> u64 {
    300
}

fn default_metrics_format() -> String {
    "prometheus".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct AlertingConfig {
    #[serde(default = "default_false")]
    pub enabled: bool,
    #[serde(default = "default_alert_interval")]
    pub check_interval_secs: u64,
    #[serde(default)]
    pub channels: Vec<AlertChannelConfig>,
    #[serde(default)]
    pub rules: Vec<AlertRuleConfig>,
}

fn default_alert_interval() -> u64 {
    300
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AlertChannelConfig {
    pub name: String,
    pub channel_type: String,
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AlertRuleConfig {
    pub name: String,
    pub condition: String,
    pub severity: String,
    pub channel: String,
}

/// Features configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct FeaturesConfig {
    // Empty for now, can be extended later
}

/// Environment configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct EnvironmentConfig {
    #[serde(default = "default_environment")]
    pub name: String,
}

impl Default for EnvironmentConfig {
    fn default() -> Self {
        Self {
            name: "production".to_string(),
        }
    }
}

/// Marketplace configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MarketplaceConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub api_url: Option<String>,
    #[serde(default)]
    pub github_repo: Option<String>,
    #[serde(default = "default_github_branch")]
    pub github_branch: String,
    #[serde(default = "default_cache_ttl")]
    pub cache_ttl_hours: u64,
    #[serde(default = "default_download_timeout")]
    pub download_timeout_secs: u64,
    #[serde(default)]
    pub api_key: Option<String>,
}

impl Default for MarketplaceConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            api_url: Some("https://marketplace.tinyiothub.com/api/v1".to_string()),
            github_repo: Some("tinyiothub/marketplace".to_string()),
            github_branch: "main".to_string(),
            cache_ttl_hours: 24,
            download_timeout_secs: 300,
            api_key: None,
        }
    }
}

fn default_github_branch() -> String {
    "main".to_string()
}

fn default_false() -> bool {
    false
}

fn default_sms_provider() -> String {
    "aliyun".to_string()
}

/// SMS configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct SmsConfig {
    #[serde(default = "default_false")]
    pub enabled: bool,
    #[serde(default = "default_sms_provider")]
    pub provider: String,
    #[serde(default)]
    pub rate_limit: Option<SmsRateLimit>,
    #[serde(default)]
    pub aliyun: Option<AliyunSmsConfig>,
    #[serde(default)]
    pub captcha: Option<CaptchaConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AliyunSmsConfig {
    pub access_key_id: String,
    pub access_key_secret: String,
    pub sign_name: String,
    pub template_code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct CaptchaConfig {
    #[serde(default = "default_false")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SmsRateLimit {
    pub code_expire_secs: Option<u64>,
    pub max_per_minute: Option<u64>,
    pub daily_limit: Option<u64>,
    pub interval_secs: Option<u64>,
}

/// Social login configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct SocialConfig {
    #[serde(default)]
    pub wechat: Option<WechatConfig>,
    #[serde(default)]
    pub wechat_miniprogram: Option<WeChatMiniProgramConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct WechatConfig {
    pub enabled: bool,
    pub app_id: Option<String>,
    pub app_secret: Option<String>,
    pub redirect_uri: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct WeChatMiniProgramConfig {
    #[serde(default = "default_false")]
    pub enabled: bool,
    pub app_id: Option<String>,
    pub app_secret: Option<String>,
}

fn default_cache_ttl() -> u64 {
    24
}

fn default_download_timeout() -> u64 {
    300
}

// Default value functions
fn default_static_dir() -> String {
    "wwwroot".to_string()
}
fn default_upload_dir() -> String {
    "uploads".to_string()
}
fn default_true() -> bool {
    true
}
fn default_cors_origins() -> Vec<String> {
    vec!["*".to_string()]
}
fn default_max_connections() -> usize {
    1000
}
fn default_timeout() -> u64 {
    30
}
fn default_db_max_connections() -> u32 {
    10
}
fn default_db_min_connections() -> u32 {
    1
}
fn default_query_timeout() -> u64 {
    60
}
fn default_keep_alive() -> u64 {
    60
}
fn default_max_retries() -> u32 {
    5
}
fn default_reconnect_delay() -> u64 {
    5
}
fn default_queue_size() -> usize {
    1000
}
fn default_qos() -> u8 {
    1
}
fn default_log_path() -> PathBuf {
    PathBuf::from("logs/app.log")
}
fn default_log_size() -> u64 {
    10
}
fn default_log_files() -> u32 {
    5
}
fn default_log_format() -> String {
    "text".to_string()
}
fn default_jwt_algorithm() -> String {
    "HS256".to_string()
}
fn default_session_timeout() -> u64 {
    3600
}
fn default_max_sessions() -> u32 {
    5
}
fn default_storage_type() -> String {
    "memory".to_string()
}
fn default_rate_limit() -> u32 {
    60
}
fn default_auth_rate_limit() -> u32 {
    10
}
fn default_burst_size() -> u32 {
    10
}
fn default_interface_name() -> String {
    "eth0".to_string()
}
fn default_ntp_servers() -> Vec<String> {
    vec!["pool.ntp.org".to_string()]
}
fn default_device_name() -> String {
    "TinyIoTHub".to_string()
}
fn default_collection_interval() -> u64 {
    10
}
fn default_environment() -> String {
    "production".to_string()
}

/// Main application configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ApplicationSettings {
    pub server: ServerConfig,
    pub database: DatabaseConfig,
    pub mqtt: MqttConfig,
    pub logging: LoggingConfig,
    pub security: SecurityConfig,
    #[serde(default)]
    pub network: NetworkConfig,
    #[serde(default)]
    pub device: ThingConfig,
    #[serde(default)]
    pub monitoring: MonitoringConfig,
    #[serde(default)]
    pub features: FeaturesConfig,
    #[serde(default)]
    pub environment: EnvironmentConfig,
    #[serde(default)]
    pub marketplace: MarketplaceConfig,
    #[serde(default)]
    pub sms: SmsConfig,
    #[serde(default)]
    pub social: SocialConfig,
    #[serde(default)]
    pub event: EventSettings,
    #[serde(default)]
    pub harmonyos: HarmonyosConfig,
    #[serde(default)]
    pub redis: Option<RedisConfig>,
    #[serde(default)]
    pub agent: AgentSettings,
    #[serde(default)]
    pub minimax: Option<MinimaxConfig>,
    #[serde(default)]
    pub llm: Option<LlmConfig>,
    #[serde(default)]
    pub seed: SeedConfig,
}

impl ApplicationSettings {
    /// Validate the configuration
    pub fn validate(&self) -> Result<(), ConfigError> {
        // Validate JWT secret
        if self.security.jwt.secret.len() < 32 {
            return Err(ConfigError::ValidationError(
                "JWT secret must be at least 32 characters long".to_string(),
            ));
        }

        if self.security.jwt.secret.contains("your-secret-key") || self.security.jwt.secret.contains("change-this") {
            return Err(ConfigError::ValidationError(
                "JWT secret must be changed from default value".to_string(),
            ));
        }

        // Validate server port
        if self.server.port == 0 {
            return Err(ConfigError::ValidationError("Server port cannot be 0".to_string()));
        }

        // Validate database URL
        if self.database.url.is_empty() {
            return Err(ConfigError::ValidationError("Database URL cannot be empty".to_string()));
        }

        if let Some(minimax) = &self.minimax {
            minimax.validate()?;
        }

        if let Some(llm) = &self.llm {
            llm.validate()?;
        }

        Ok(())
    }

    /// Get server bind address
    pub fn server_bind_address(&self) -> String {
        format!("{}:{}", self.server.host, self.server.port)
    }

    /// Get MQTT broker address
    pub fn mqtt_broker_address(&self) -> String {
        format!("{}:{}", self.mqtt.primary.host, self.mqtt.primary.port)
    }

    /// Get log file path
    pub fn log_file_path(&self) -> &PathBuf {
        &self.logging.file_path
    }

    /// Get environment name
    pub fn environment(&self) -> &str {
        &self.environment.name
    }

    /// Check if running in development mode
    pub fn is_development(&self) -> bool {
        self.environment.name == "development"
    }

    /// Check if running in production mode
    pub fn is_production(&self) -> bool {
        self.environment.name == "production"
    }
}

#[cfg(test)]
mod seed_config_tests {
    /// F15 回归钉：demo_data 默认值必须是 false（默认配置的生产部署不
    /// 附带演示设备）。故意的行为翻转——静默回退到 true 必须变红。
    #[test]
    fn demo_data_defaults_to_false() {
        assert!(!super::SeedConfig::default().demo_data);
    }
}

#[cfg(test)]
mod minimax_config_tests {
    fn minimax(context_window: Option<u64>) -> super::MinimaxConfig {
        super::MinimaxConfig {
            base_url: "https://example.invalid/v1".into(),
            auth_token: "x".into(),
            model: "m".into(),
            context_window,
        }
    }

    #[test]
    fn zero_context_window_is_rejected() {
        assert!(minimax(Some(0)).validate().is_err());
    }

    #[test]
    fn absent_context_window_is_allowed() {
        assert!(minimax(None).validate().is_ok());
    }

    #[test]
    fn positive_context_window_is_allowed() {
        assert!(minimax(Some(200_000)).validate().is_ok());
    }
}

#[cfg(test)]
mod llm_config_tests {
    use super::LlmConfig;

    fn llm(value: serde_json::Value) -> LlmConfig {
        serde_json::from_value(value).expect("llm config")
    }

    fn two_providers() -> serde_json::Value {
        serde_json::json!({
            "providers": {
                "strata": {"base_url": "http://192.168.3.102:47832/v1", "auth_token": "k", "model": "iq3_s"},
                "minimax": {"base_url": "https://api.minimax.chat/v1", "model": "MiniMax-M2.7-highspeed"}
            }
        })
    }

    #[test]
    fn llm_default_names_the_active_provider() {
        let mut value = two_providers();
        value["default"] = serde_json::json!("strata");
        let cfg = llm(value);
        let (name, provider) = cfg.resolve_default().expect("resolve");
        assert_eq!(name, "strata");
        assert_eq!(provider.model, "iq3_s");
        assert_eq!(provider.auth_token, "k");
    }

    #[test]
    fn llm_single_provider_needs_no_default() {
        let cfg = llm(serde_json::json!({
            "providers": {"only": {"base_url": "http://127.0.0.1:8080/v1", "model": "m"}}
        }));
        let (name, _) = cfg.resolve_default().expect("resolve");
        assert_eq!(name, "only");
    }

    #[test]
    fn llm_multiple_providers_require_explicit_default() {
        let error = llm(two_providers()).resolve_default().expect_err("must be rejected");
        assert!(error.to_string().contains("llm.default is required"), "{error}");
    }

    #[test]
    fn llm_unknown_default_is_rejected() {
        let mut value = two_providers();
        value["default"] = serde_json::json!("nope");
        let error = llm(value).resolve_default().expect_err("must be rejected");
        assert!(error.to_string().contains("nope"), "{error}");
    }

    #[test]
    fn llm_empty_provider_table_is_rejected() {
        let cfg = llm(serde_json::json!({"providers": {}}));
        let error = cfg.resolve_default().expect_err("must be rejected");
        assert!(error.to_string().contains("at least one provider"), "{error}");
    }

    #[test]
    fn llm_zero_context_window_is_rejected() {
        let cfg = llm(serde_json::json!({
            "providers": {"strata": {"base_url": "http://127.0.0.1:8080/v1", "model": "iq3_s", "context_window": 0}}
        }));
        let error = cfg.validate().expect_err("must be rejected");
        assert!(error.to_string().contains("context_window"), "{error}");
    }

    #[test]
    fn llm_optional_fields_default_to_none() {
        let cfg = llm(serde_json::json!({
            "providers": {"only": {"base_url": "http://127.0.0.1:8080/v1", "model": "m"}}
        }));
        let (_, provider) = cfg.resolve_default().expect("resolve");
        assert_eq!(provider.auth_token, "");
        assert!(provider.tokenize_url.is_none());
        assert!(provider.counting_method.is_none());
        assert!(provider.context_window.is_none());
    }
}
