use std::time::{Duration, Instant};
use tinyiothub_core::models::{thing::Thing, thing_command::ThingCommand};

use super::{
    retry::{RetryManager, RetryResult},
    status::{ThingOverview, ThingStatusManager},
};
use crate::event_bus::{EventBus, publish_event_safe};
use tinyiothub_core::driver::{DriverConfig, ResultValue, ThingDriver};
use tinyiothub_core::error::Error;
use tinyiothub_core::models::event::{
    ContentElement, Event as DomainEvent, EventLevel, EventSource, RichContent, TextFormat, ThingEventType,
};

/// 设备驱动执行结果
#[derive(Debug, Clone)]
pub struct DriverExecutionResult<T> {
    pub result: Result<T, Error>,
    pub elapsed: Duration,
    pub retry_info: Option<RetryInfo>,
}

/// 重试信息
#[derive(Debug, Clone)]
pub struct RetryInfo {
    pub attempt: u32,
    pub will_retry: bool,
    pub next_retry_in: Option<Duration>,
}

impl RetryInfo {
    pub fn new(attempt: u32, will_retry: bool, next_retry_in: Option<Duration>) -> Self {
        Self {
            attempt,
            will_retry,
            next_retry_in,
        }
    }
}

/// 驱动基类
///
/// 为设备驱动提供标准实现，包含重试逻辑和状态管理
pub struct DriverWrapper {
    inner_driver: Box<dyn ThingDriver>,
    retry_manager: RetryManager,
    status_manager: ThingStatusManager,
    event_bus: Option<std::sync::Arc<EventBus>>,
    cached_config: DriverConfig,
}

impl DriverWrapper {
    pub fn new(inner_driver: Box<dyn ThingDriver>) -> Self {
        let device = inner_driver.thing().clone();
        let config = inner_driver.retry_config();
        let cached_config = inner_driver.init_config();

        Self {
            retry_manager: RetryManager::new(config),
            status_manager: ThingStatusManager::new(&device),
            inner_driver,
            event_bus: None,
            cached_config,
        }
    }

    pub fn set_event_bus(&mut self, event_bus: std::sync::Arc<EventBus>) {
        self.event_bus = Some(event_bus);
    }

    pub fn event_bus_ref(&self) -> Option<&std::sync::Arc<EventBus>> {
        self.event_bus.as_ref()
    }

    pub fn thing(&self) -> &Thing {
        self.inner_driver.thing()
    }

    pub fn thing_mut(&mut self) -> &mut Thing {
        self.inner_driver.thing_mut()
    }

    pub fn inner_driver(&self) -> &dyn ThingDriver {
        &*self.inner_driver
    }

    pub fn inner_driver_mut(&mut self) -> &mut dyn ThingDriver {
        &mut *self.inner_driver
    }

    pub fn read_data_once(&mut self) -> DriverExecutionResult<Vec<ResultValue>> {
        self.read_data_once_with(&crate::driver::CancelToken::new())
    }

    pub fn read_data_once_with(
        &mut self,
        cancel: &crate::driver::CancelToken,
    ) -> DriverExecutionResult<Vec<ResultValue>> {
        let start_time = Instant::now();
        let result = self.retry_manager.execute_once(|| self.inner_driver.read_data(cancel));
        let elapsed = start_time.elapsed();
        self.update_status(&result, elapsed);
        self.convert_result(result, elapsed)
    }

    pub fn can_read_now(&self) -> bool {
        self.retry_manager.can_retry_now()
    }

    pub fn execute_command(&mut self, cmd: &ThingCommand) -> DriverExecutionResult<bool> {
        self.execute_command_with(cmd, &crate::driver::CancelToken::new())
    }

    /// Commands are single-shot: they do not use the read retry manager and do
    /// not update read health.
    pub fn execute_command_with(
        &mut self,
        cmd: &ThingCommand,
        cancel: &crate::driver::CancelToken,
    ) -> DriverExecutionResult<bool> {
        let start_time = Instant::now();
        let result = self.inner_driver.execute_command(cmd, cancel);
        once_result(result, start_time.elapsed())
    }

    /// Commands are single-shot: they do not use the read retry manager and do
    /// not update read health.
    pub fn execute_command_with_result(
        &mut self,
        cmd: &ThingCommand,
        cancel: &crate::driver::CancelToken,
    ) -> DriverExecutionResult<tinyiothub_core::driver::CommandExecution> {
        let start_time = Instant::now();
        let result = self.inner_driver.execute_command_with_result(cmd, cancel);
        once_result(result, start_time.elapsed())
    }

    fn update_status(&mut self, result: &RetryResult<impl Sized>, elapsed: Duration) {
        match result {
            RetryResult::Success(_) => {
                self.status_manager.record_success(elapsed);
            }
            // E4c：取消是 stop 的协作结果，不是驱动故障——不得计失败预算
            // 或把设备标离线（重试层已把 Cancelled 视为终态）。
            RetryResult::Failed {
                last_error: Error::Cancelled,
                ..
            } => {}
            RetryResult::Failed { .. } | RetryResult::Timeout { .. } => {
                self.status_manager.record_failure();
            }
            RetryResult::Retrying { .. } => {}
        }
    }

    fn convert_result<T>(&self, result: RetryResult<T>, elapsed: Duration) -> DriverExecutionResult<T> {
        match result {
            RetryResult::Success(data) => DriverExecutionResult {
                result: Ok(data),
                elapsed,
                retry_info: None,
            },
            RetryResult::Failed {
                attempts,
                last_error,
                total_duration: _,
            } => DriverExecutionResult {
                result: Err(last_error),
                elapsed,
                retry_info: Some(RetryInfo::new(attempts, false, None)),
            },
            RetryResult::Timeout {
                attempts,
                total_duration: _,
            } => DriverExecutionResult {
                result: Err(Error::IOError("Operation timeout".to_string())),
                elapsed,
                retry_info: Some(RetryInfo::new(attempts, false, None)),
            },
            RetryResult::Retrying {
                attempt,
                next_retry_at,
                last_error,
            } => {
                let next_retry_in = if next_retry_at > Instant::now() {
                    Some(next_retry_at - Instant::now())
                } else {
                    Some(Duration::from_millis(0))
                };

                DriverExecutionResult {
                    result: Err(last_error),
                    elapsed,
                    retry_info: Some(RetryInfo::new(attempt, true, next_retry_in)),
                }
            }
        }
    }

    pub fn overview(&self) -> ThingOverview {
        self.status_manager.get_statistics().clone()
    }

    pub fn is_online(&self) -> bool {
        self.status_manager.is_online()
    }

    pub fn is_healthy(&self) -> bool {
        self.status_manager.is_healthy()
    }

    pub fn reset(&mut self) {
        self.status_manager.soft_reset();
        self.retry_manager.soft_reset();
    }

    pub fn config_value(&self, key: &str) -> Option<&String> {
        self.cached_config.get_value(key)
    }

    pub fn set_offline(&mut self) {
        self.status_manager.set_offline();
    }

    pub fn on_connected(&mut self, ip_address: Option<String>) -> Option<DomainEvent> {
        self.status_manager.record_success(Duration::from_millis(0));
        self.retry_manager.reset();

        tracing::info!("Thing '{}' connected successfully", self.display_name());

        let device = self.thing();
        DomainEvent::new_device_event(
            ThingEventType::Connection,
            EventLevel::Info,
            EventSource::device(device.id.clone(), Some("driver".to_string())),
            RichContent::new(
                format!("Thing Online: {}", device.name),
                vec![
                    ContentElement::Text {
                        content: format!("Thing '{}' is now online", device.name),
                        format: TextFormat::Plain,
                    },
                    ContentElement::Text {
                        content: format!("Protocol: {}", device.protocol_type.as_deref().unwrap_or("Unknown")),
                        format: TextFormat::Plain,
                    },
                    ContentElement::Text {
                        content: format!("Address: {}", ip_address.as_deref().unwrap_or("N/A")),
                        format: TextFormat::Plain,
                    },
                ],
            ),
        )
        .ok()
    }

    pub fn on_disconnected(&mut self, reason: Option<String>) -> Option<DomainEvent> {
        self.status_manager.set_offline();

        if let Some(ref reason_text) = reason {
            tracing::warn!("Thing '{}' disconnected: {}", self.display_name(), reason_text);
        } else {
            tracing::warn!("Thing '{}' disconnected", self.display_name());
        }

        let device = self.thing();
        let mut elements = vec![ContentElement::Text {
            content: format!("Thing '{}' is now offline", device.name),
            format: TextFormat::Plain,
        }];

        if let Some(ref reason_text) = reason {
            elements.push(ContentElement::Text {
                content: format!("Reason: {}", reason_text),
                format: TextFormat::Plain,
            });
        }

        DomainEvent::new_device_event(
            ThingEventType::Connection,
            EventLevel::Warning,
            EventSource::device(device.id.clone(), Some("driver".to_string())),
            RichContent::new(format!("Thing Offline: {}", device.name), elements),
        )
        .ok()
    }

    pub fn on_connection_failed(&mut self, error_message: String) {
        self.status_manager.record_failure();

        if let Some(ref event_bus) = self.event_bus {
            let device = self.thing();
            let event = DomainEvent::new_device_event(
                ThingEventType::Connection,
                EventLevel::Error,
                EventSource::device(device.id.clone(), Some("driver".to_string())),
                RichContent::new(
                    format!("Connection Error: {}", device.name),
                    vec![
                        ContentElement::Text {
                            content: format!("Failed to connect to device '{}'", device.name),
                            format: TextFormat::Plain,
                        },
                        ContentElement::Text {
                            content: format!("Error: {}", error_message),
                            format: TextFormat::Plain,
                        },
                    ],
                ),
            );

            if let Ok(event) = event {
                let event_bus_clone = event_bus.clone();
                tokio::spawn(async move {
                    publish_event_safe(event_bus_clone, event).await;
                });
            }
        }

        tracing::error!("Thing '{}' connection failed: {}", self.display_name(), error_message);
    }

    pub fn direct_read_data(&mut self) -> Result<Vec<ResultValue>, Error> {
        self.inner_driver.read_data(&crate::driver::CancelToken::new())
    }

    pub fn direct_execute_command(&mut self, cmd: &ThingCommand) -> Result<bool, Error> {
        self.inner_driver
            .execute_command(cmd, &crate::driver::CancelToken::new())
    }

    fn display_name(&self) -> String {
        self.thing()
            .display_name
            .clone()
            .unwrap_or_else(|| self.thing().name.clone())
    }
}

/// Command executions are single-shot and never touch the read retry/health state.
fn once_result<T>(result: Result<T, Error>, elapsed: Duration) -> DriverExecutionResult<T> {
    let retry_info = result.as_ref().err().map(|_| RetryInfo::new(1, false, None));
    DriverExecutionResult {
        result,
        elapsed,
        retry_info,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tinyiothub_core::driver::{CancelToken, CommandExecution, RetryConfig, ThingDriver};
    use tinyiothub_core::models::thing::Thing;
    use tinyiothub_core::models::thing_command::ThingCommand;

    struct ProbeDriver {
        thing: Thing,
        reads_fail: bool,
        commands_fail: bool,
        max_attempts: u32,
        execute_calls: Arc<AtomicUsize>,
    }

    impl ThingDriver for ProbeDriver {
        fn thing(&self) -> &Thing {
            &self.thing
        }

        fn thing_mut(&mut self) -> &mut Thing {
            &mut self.thing
        }

        fn retry_config(&self) -> RetryConfig {
            RetryConfig {
                max_attempts: self.max_attempts,
                ..RetryConfig::default()
            }
        }

        fn read_data(&mut self, _cancel: &CancelToken) -> Result<Vec<ResultValue>, Error> {
            if self.reads_fail {
                return Err(Error::IOError("read failed".into()));
            }
            Ok(Vec::new())
        }

        fn execute_command(&mut self, _cmd: &ThingCommand, _cancel: &CancelToken) -> Result<bool, Error> {
            if self.commands_fail {
                return Err(Error::IOError("command failed".into()));
            }
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            Ok(true)
        }

        fn execute_command_with_result(
            &mut self,
            _cmd: &ThingCommand,
            _cancel: &CancelToken,
        ) -> Result<CommandExecution, Error> {
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            if self.commands_fail {
                return Err(Error::IOError("command failed".into()));
            }
            Ok(CommandExecution {
                success: true,
                cancelled: false,
                error: None,
                result: None,
            })
        }
    }

    fn probe_thing() -> Thing {
        Thing {
            id: "probe-1".into(),
            name: "probe-1".into(),
            ..Thing::default()
        }
    }

    fn probe_cmd() -> ThingCommand {
        ThingCommand {
            id: "cmd-1".into(),
            thing_id: "probe-1".into(),
            name: "act".into(),
            display_name: None,
            description: None,
            parameters: None,
            created_at: String::new(),
        }
    }

    fn wrapper(reads_fail: bool, commands_fail: bool, max_attempts: u32) -> (DriverWrapper, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let driver = ProbeDriver {
            thing: probe_thing(),
            reads_fail,
            commands_fail,
            max_attempts,
            execute_calls: calls.clone(),
        };
        (DriverWrapper::new(Box::new(driver)), calls)
    }

    #[test]
    fn command_runs_while_read_retry_is_in_backoff() {
        let (mut wrapper, calls) = wrapper(true, false, 3);
        assert!(wrapper.read_data_once_with(&CancelToken::new()).result.is_err());
        assert!(!wrapper.can_read_now(), "read retry must be in backoff");
        assert!(
            wrapper.retry_manager.state().next_retry_at.is_some(),
            "a retry must be scheduled"
        );
        let outcome = wrapper.execute_command_with_result(&probe_cmd(), &CancelToken::new());
        assert!(outcome.result.expect("command should execute").success);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn command_failure_does_not_change_read_health() {
        let (mut wrapper, _) = wrapper(false, true, 1);
        assert!(wrapper.read_data_once_with(&CancelToken::new()).result.is_ok());
        assert!(wrapper.is_online());
        assert!(
            wrapper
                .execute_command_with_result(&probe_cmd(), &CancelToken::new())
                .result
                .is_err()
        );
        assert!(wrapper.is_online(), "command failure must not mark the device offline");
    }
}
