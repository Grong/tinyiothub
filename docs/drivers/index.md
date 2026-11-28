# 驱动开发

TinyIoTHub 的驱动分两类：

| 类型 | 位置 | 加载方式 |
|---|---|---|
| 内置驱动 | `crates/runtime/src/driver/drivers/` | 编译进运行时，随进程启动注册 |
| 动态驱动 | `drivers/` 或外部仓库 | 编译为 cdylib，按 workspace 安装、动态加载 |

两类驱动对上层暴露同样的东西：物的属性、事件、动作和 Source。上层（Agent 工具、告警、物详情）不关心驱动是内置还是动态。

## 参考实现

**`drivers/demo-declarative/` 是动态驱动的唯一参考实现**，也是 ABI v2 的模板：

```
drivers/demo-declarative/
├── Cargo.toml
├── driver.manifest.json
└── src/lib.rs
```

它演示了：

- manifest 声明（身份、配置 schema、工具、状态字段、Source、资源、限额）；
- ABI v2 vtable 导出 `tinyiothub_driver_vtable_v2`；
- 异步 read/execute + `cancel` 回调；
- 工具参数解析、状态变更、超时与取消；
- `cargo build -p demo-declarative` 产出 cdylib。

> 旧的 `plugins/` 目录与空壳协议驱动（bacnet/modbus/mqtt/onvif/opcua/snmp 占位）已于 2026-10-23 退役。真实协议驱动以 ABI v2 重新实现，不要复制旧 stub。

## ABI v2

动态驱动必须导出符号：

```c
tinyiothub_driver_vtable_v2
```

vtable 的核心能力：

| 能力 | 说明 |
|---|---|
| `read_async` | 异步读取 Source，可取消 |
| `execute_async` | 异步执行动作/命令，可取消 |
| `set_demand` | 按需订阅 / 退订 Source |
| `describe` | 返回 device declaration（属性/事件/动作/Source） |
| `free_string` | 释放驱动返回的字符串 |

只支持 ABI v2；v1 不再加载。驱动的 `manifest.identity.abiVersion` 必须是 `2`。

## Manifest

```json
{
  "manifestVersion": "1.1",
  "identity": {
    "driver": "acme-hvac",
    "version": "1.0.0",
    "protocol": "acme",
    "displayName": "ACME HVAC Driver",
    "abiVersion": 2,
    "dynamicCapabilities": false
  },
  "config": { "type": "object", "properties": {}, "additionalProperties": false },
  "capabilities": { "cancel": true, "push": false, "streaming": false },
  "tools": [],
  "stateFields": [],
  "sources": [],
  "resources": [],
  "placement": { "mode": "runtime", "trust": "trusted" },
  "limits": { "maxConcurrentJobs": 1, "maxCallsPerMin": 60 }
}
```

关键字段：

| 字段 | 说明 |
|---|---|
| `identity.driver` | 驱动名，物的 `driver_name` 使用它 |
| `identity.abiVersion` | 必须为 `2` |
| `config` | JSON Schema；创建物时校验 `driver_options` |
| `capabilities` | 是否支持 cancel / push / streaming |
| `tools` | 可调用动作；`kind` 为 `action` / `set` / `get`，带 `safety` |
| `stateFields` | 驱动暴露的状态字段、单位、范围、只读 |
| `sources` | 数据源：poll / push / demand-only，含健康检查标记 |
| `resources` | 资源组合与互斥（例如一个执行器同一时间只能一个 Job） |
| `placement` | `runtime` / `edge`，以及 trust 级别 |
| `limits` | 并发与速率上限 |

`stateFields[].source` 必须引用一个声明的 Source；`tools[].targetField` 必须引用一个可写 `stateField`。manifest 校验失败会拒绝安装。

## 创建动态驱动

### 1. 复制参考实现

```bash
cp -R drivers/demo-declarative drivers/acme-hvac
```

修改：

- `Cargo.toml` 的 package / lib 名；
- `driver.manifest.json` 的 identity、config、tools、sources；
- `src/lib.rs` 的 vtable 实现。

### 2. 实现 vtable

以 `demo-declarative/src/lib.rs` 为准：

- `read` 返回 `ResultValue` JSON 数组，字段名与 core 的 `ResultValue` 一致；
- `execute` 成功返回 `true`，失败返回结构化 `{ "error": "..." }` 并以非 0 状态结束；
- 长任务必须响应 `cancel` 回调；
- `describe` 返回与 manifest 一致的 declaration；
- 不要在驱动里做审批/策略判断——安全层在 Hub 工具层。

### 3. 构建

```bash
cargo build -p acme-hvac --release
```

产物为 `target/release/libacme_hvac.{so,dylib}` 或 `acme_hvac.dll`。

### 4. 安装

```http
POST /api/v1/drivers/install
Authorization: Bearer <token>
Content-Type: multipart/form-data
```

安装包必须包含 manifest 与 cdylib。安装成功后：

```http
GET  /api/v1/drivers/declarations
GET  /api/v1/drivers/acme-hvac/declaration
POST /api/v1/drivers/acme-hvac/acceptance
```

`acceptance` 会按 manifest 的 Source / Tool 做基础验收；失败会返回具体原因。

### 5. 创建物并验证

在「物管理 → 新建物」选择 `acme-hvac`，或：

```http
POST /api/v1/things
{
  "name": "ACME-01",
  "driver_name": "acme-hvac",
  "driver_options": "{\"host\":\"192.168.1.10\"}"
}
```

然后读属性 / 调动作验证。

## 配置与错误

- 配置在物的 `driver_options`（JSON 对象字符串），创建时按 manifest 的 `config` schema 校验。
- 读取失败返回错误，运行时按 `retry` 配置退避；不要吞掉错误返回假数据。
- 动作超时由 vtable 的 timeout + Hub 的 Job 超时共同约束。
- 取消必须幂等；已取消的 Job 不能继续写设备。
- 日志不要输出凭据、完整 URL 或设备密码。

## 内置驱动

内置驱动也遵循 `ThingDriver` trait：

```rust
use tinyiothub_core::driver::{CancelToken, ResultValue, ThingDriver};
use tinyiothub_core::error::Error;
use tinyiothub_core::models::{thing::Thing, thing_command::ThingCommand};

impl ThingDriver for MyDriver {
    fn thing(&self) -> &Thing { &self.thing }
    fn thing_mut(&mut self) -> &mut Thing { &mut self.thing }
    fn read_data(&mut self, cancel: &CancelToken) -> Result<Vec<ResultValue>, Error> {
        if cancel.is_cancelled() { return Err(Error::Cancelled); }
        Ok(vec![])
    }
    fn execute_command(&mut self, cmd: &ThingCommand, cancel: &CancelToken) -> Result<bool, Error> {
        if cancel.is_cancelled() { return Err(Error::Cancelled); }
        Ok(true)
    }
}
```

内置驱动在 `crates/runtime/src/driver/drivers/` 实现，并通过 `tinyiothub_macros::register_drivers!` 注册：

```rust
tinyiothub_macros::register_drivers! {
    SimulatedDriver,
    ModbusDriver,
    SnmpDriver,
}
```

新增内置驱动需要同时：

1. 实现 `ThingDriver`；
2. 在 `register_drivers!` 注册；
3. 在 `crates/runtime/manifests/` 增加 manifest；
4. 增加驱动测试（读、写、取消、错误路径）；
5. 更新 [驱动管理](/guide/drivers) 的清单。

## 测试

```bash
# 驱动 SDK 与 ABI 测试
cargo test -p plugin-sdk

# 参考动态驱动
cargo test -p demo-declarative
cargo build -p demo-declarative

# 驱动框架
cargo test -p runtime driver
```

驱动验收至少覆盖：

- manifest 解析与非法字段拒绝；
- read 成功、超时、取消；
- execute 成功、失败、未知工具；
- 配置 schema 拒绝非法 `driver_options`；
- 卸载/替换后旧实例不再被调用。

## 安全

- 动态驱动默认按 manifest 的 `placement.trust` 决定信任级别。
- 驱动只负责协议与数据；审批、策略、Effect、回读验证在 Hub。
- 驱动不得直接访问数据库或 HTTP API。
- 驱动不得把凭据写入属性、日志、事件或 trace。
- 安装第三方驱动前审查源码与依赖；生产环境只安装可信来源。

## 延伸阅读

- [驱动管理](/guide/drivers)
- [物管理](/guide/devices)
- [参考实现 demo-declarative](https://github.com/Grong/tinyiothub/tree/main/drivers/demo-declarative)
- [plugin-sdk 源码](https://github.com/Grong/tinyiothub/tree/main/crates/plugin-sdk)
- [AGENTS.md](https://github.com/Grong/tinyiothub/blob/main/AGENTS.md)
