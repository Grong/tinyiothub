# 驱动管理

驱动是 TinyIoTHub 与设备通信的桥梁。物只描述「它有什么属性/事件/动作」，驱动负责把这些能力变成真实的读写。

## 内置驱动

内置驱动静态编译进运行时，无需安装：

| 驱动名 | 协议 | 当前状态 |
|---|---|---|
| `simulator` | 模拟 | 可用；用于演示、测试和前端联调 |
| `modbus_rtu` | Modbus RTU/TCP | 已注册；当前返回模拟数据，真实寄存器读写开发中 |
| `snmp` | SNMP v2c | 已注册；当前返回模拟数据，真实 OID 读写开发中 |

> MQTT 不通过 `driver_name` 建模：网关链路走 `tinyiothub/{ws}/gateway/{thing}/...` 主题，由运行时 ingest。ONVIF / RTSP 摄像头真实驱动仍在路线图上。

查看运行时驱动清单：

```http
GET /api/v1/drivers
GET /api/v1/drivers/names
GET /api/v1/drivers/{name}
GET /api/v1/drivers/{name}/config
```

## 动态驱动

动态驱动通过 ABI v2 加载，适合第三方协议或现场私有协议。参考实现：

```
drivers/demo-declarative/
├── Cargo.toml
├── driver.manifest.json
└── src/
```

一个动态驱动包含：

- **manifest**：身份、配置 schema、工具、状态字段、Source、资源、限额；
- **ABI v2 vtable**：`tinyiothub_driver_vtable_v2`，异步 read/execute + cancel + describe；
- **cdylib**：编译为动态库，按 workspace 注册。

开发步骤见 [驱动开发](/drivers/)。

## 驱动配置

创建物时选择驱动并填写 `driver_options`（JSON 对象字符串）。内置驱动示例：

### Modbus

```json
{
  "serial_port": "/dev/ttyS1",
  "baud_rate": 9600,
  "data_bits": 8,
  "parity": "none",
  "stop_bits": 1,
  "timeout": 5000,
  "interval": 1000
}
```

> 当前这些参数用于初始化驱动实例；读取值仍为模拟数据。

### SNMP

```json
{
  "host": "192.168.1.10",
  "port": 161,
  "version": "v2c",
  "community": "public",
  "interval": 1000
}
```

### Simulator

```json
{
  "interval": 1000
}
```

配置 schema 由驱动 manifest 定义；不合法配置在创建物时拒绝（400），不会等到运行时才失败。

## 驱动状态与健康

| 入口 | 内容 |
|---|---|
| `/driver-health` | 驱动健康页：加载状态、最近错误、重试 |
| `GET /api/v1/driver-health/drivers` | 健康数据 |
| `GET /api/v1/drivers/{name}/supported` | 驱动是否可用 |
| `logs/` | 运行日志 |

常见状态：

| 状态 | 说明 |
|---|---|
| loaded | 驱动已加载并可用 |
| failed | 初始化/加载失败 |
| retrying | 连接失败，运行时正在退避重试 |

连接重试由运行时统一管理，驱动只需如实返回错误。

## 设备命令

管理面叫 `actions`，传输层叫 `command`。调用：

```http
POST /api/v1/things/{id}/actions/{action_name}/invoke
POST /api/v1/things/{id}/actions/{action_name}/confirm
```

Assistant 通过 `call_device` 调用同一套动作；写操作走 policy / approval / Effect / 回读验证。

## 安装与卸载动态驱动

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/v1/drivers/install` | 安装驱动包 |
| `GET` | `/api/v1/drivers/declarations` | 列出驱动声明 |
| `GET` | `/api/v1/drivers/{driver}/declaration` | 查看单个声明 |
| `POST` | `/api/v1/drivers/{driver}/acceptance` | 运行验收 |
| `GET/PUT` | `/api/v1/drivers/enforcement` | 查看/设置强制模式 |

安装包必须包含合法 manifest 与 ABI v2 导出，否则拒绝加载。安装是 workspace 级操作。

## 故障排查

1. 看 `/driver-health` 是否有 `failed` 或连续 `retrying`。
2. 看 `logs/` 中的驱动错误（连接超时、协议错误、配置无效）。
3. 用 `GET /api/v1/drivers/{name}/supported` 确认名字拼写。
4. 确认物的 `driver_options` 与 manifest schema 一致。
5. 动态驱动检查架构/ABI 版本是否匹配。

## 延伸阅读

- [驱动开发](/drivers/)
- [物管理](/guide/devices)
- [REST API](/api/)
