# 告警管理

告警系统实时监控物的状态，把异常变成可查询、可确认、可处置的记录。

## 告警类型

| 类型 | 说明 |
|---|---|
| 阈值 | 属性超过设定阈值，例如温度 > 80°C |
| 范围 | 属性落在区间外 |
| 变化 | 一段时间内上升/下降超过阈值 |
| 持续时间 | 条件持续 N 秒才触发 |
| 组合 | 多个条件的 AND / OR |
| 事件规则 | 物事件满足名称/级别时触发 |

## 创建告警规则

规则挂在具体的物或物模板上：

1. 进入「物管理 → 物列表」，打开目标物详情。
2. 切换到「告警」Tab。
3. 点击「添加告警规则」。
4. 选择条件类型，填写属性、运算符、阈值、持续时间。
5. 设置级别、通知方式、恢复条件。
6. 保存。

### 阈值规则

```json
{
  "type": "threshold",
  "operator": "greater_than",
  "value": 80,
  "recovery_threshold": 75
}
```

`recovery_threshold` 是迟滞：触发用 80，恢复用 75，避免在阈值附近抖动。

### 范围规则

```json
{
  "type": "range",
  "min": 30,
  "max": 70,
  "inclusive": true
}
```

### 变化规则

```json
{
  "type": "change",
  "change_type": "increase",
  "threshold": 10,
  "time_window": 3600
}
```

### 持续时间规则

```json
{
  "type": "duration",
  "condition": { "type": "threshold", "operator": "greater_than", "value": 80 },
  "duration": 300
}
```

### 组合规则

```json
{
  "type": "composite",
  "operator": "and",
  "conditions": [
    { "type": "threshold", "operator": "greater_than", "value": 80 },
    { "type": "threshold", "operator": "greater_than", "value": 90 }
  ]
}
```

### 事件规则

物事件主题：

```
thing/{thing_id}/event/{event_name}
```

规则配置事件名与最低级别（`info` / `warning` / `error` / `critical`），命中后创建告警。

## 告警级别

| 级别 | 颜色 | 说明 |
|---|---|---|
| `critical` | 🔴 | 需要立即处理 |
| `error` | 🟠 | 需要尽快处理 |
| `warning` | 🟡 | 需要关注 |
| `info` | 🔵 | 提示信息 |

## 通知

### MQTT

```text
gateway/{sn}/alarm
```

### 其他通道

「通知管理」可配置邮件、Webhook、通知渠道；`/api/v1/notification-channels` 管理通道，`/api/v1/notifications/rules` 管理规则。

## 告警处理

### 确认

```http
PUT /api/v1/alarms/{id}/acknowledge
```

确认只表示「已知晓」，**不等于修复**。设备是否真的恢复，要看属性回读和后续告警状态。

### 解决

```http
PUT /api/v1/alarms/{id}/resolve
```

### 批量

```http
POST /api/v1/alarms/batch/acknowledge
POST /api/v1/alarms/batch/resolve
```

### 查询

```http
GET /api/v1/alarms?status=active&level=critical&limit=50
GET /api/v1/alarms/recent
GET /api/v1/alarms/statistics
GET /api/v1/alarms/{id}
```

## 交给 Assistant 处置

告警产生后可以：

1. 到「AI 助手」说「看一下这条告警的根因」；
2. Assistant 用 `query_events`、`read_device`、`alarm_list`、`search_knowledge` 收集证据；
3. 需要写操作时弹审批卡；
4. 批准后执行并回读验证，过程进入 `session_events`。

也可以配置 Assistant 的定时巡检，让它主动扫描高优先级告警。

## 数据库

| 表 | 说明 |
|---|---|
| `device_alarms` | 告警实例 |
| `device_alarm_rules` | 告警规则 |
| `events` | 统一事件表（含物事件） |

规则与告警都按 workspace 隔离。

## 延伸阅读

- [物管理](/guide/devices)
- [Harness 模型](/guide/harness)
- [告警模块概览](/technical/alarm-module-overview)
- [设备事件上报契约](/device-event-contract)
