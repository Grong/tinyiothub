# 用户指南

本章节帮助你理解 TinyIoTHub 的核心概念和日常操作。

## 目录

- [Harness 模型](./harness) — Assistant、Session、Skill、安全边界
- [AI 助手](./assistant) — 聊天、HUD、审批、权限、记忆
- [AI 工作纪实](./work-log) — 技能泳道、证据卡片、运行总结
- [编写 Skill](./skills) — 把你的场景写成工作手册
- [物管理](./devices) — 物的类型、层级、属性/事件/操作、知识资源
- [驱动管理](./drivers) — 内置与动态驱动、配置、健康
- [告警管理](./alarms) — 告警规则和通知设置
- [用户与权限](./users) — 账号、角色、会话

## 核心概念

### Assistant（大脑）

每个 workspace 有一个常驻 Assistant。它的身份、记忆和默认职责来自工作区文件；它被 Schedule、设备事件或你的消息唤醒，在同一条 Session Loop 里工作。

### Session（会话）

Session 是独立的执行线程：`chat`、`schedule`、`event`。它们共享 Assistant 的身份与记忆，不共享对话上下文。

### Harness

Harness 是产品本体：Session Loop、Skill、Todo、Ask、Subagent、安全层。它不绑定某个场景；巡检、故障诊断、节能、视频巡检都是 `SKILL.md`。

### 物 (Thing)

物是 TinyIoTHub 管理面的核心实体，代表物理或虚拟的 IoT 对象。每个物具有：

- **唯一名称**：名称在工作空间（Workspace）内唯一
- **物类型**：`device` / `space` / `line` / `building`
- **层级**：`parent_id` 构成树；例如 楼宇 → 楼层 → 房间 → 设备
- **属性 / 事件 / 动作**：物的第一类要素，详情页按 Tab 查看
- **知识资源**：挂载文档、手册、图纸等，供 Assistant 检索
- **状态**：在线 / 离线 / 告警；非设备物没有连接状态

### 驱动 (Driver)

驱动是设备与系统通信的桥梁。当前内置：

- `simulator` — 模拟驱动，开箱即用
- `modbus_rtu` — Modbus RTU/TCP（当前返回模拟数据）
- `snmp` — SNMP（当前返回模拟数据）

动态驱动通过 ABI v2 加载，参考 `drivers/demo-declarative`。真实 ONVIF / RTSP 驱动仍在路线图上。

### 告警 (Alarm)

告警系统实时监控物的数据，支持：

- 阈值告警
- 范围告警
- 变化告警
- 持续时间告警
- 组合条件
- 物事件规则（`thing/{id}/event/{name}`）

通知支持 MQTT、邮件等通道；确认告警只表示已知晓，不等于修复。

### 物模板 (Thing Template)

物模板简化物的创建：

- 驱动类型
- 配置参数
- 属性 / 事件 / 动作
- 告警规则

模板除内置外，也可从「应用市场」安装；支持 DTDL / WoT 导入和 DTDL 导出。

### AI 助手与自治运维

Assistant 由设备事件、定时 Schedule 或用户消息触发，在统一 Session Loop 中诊断并操作设备。权限三档：

| 模式 | 行为 |
|---|---|
| `read_only` | 只看 |
| `ask`（默认） | 写操作需批准 |
| `full_access` | 会话内免逐次批准，但不绕过联锁、e-stop、Effect、unknown 对账 |

所有写操作经过 policy / trust / approval，执行后回读验证，全程进入安全/审计账本。

## 下一步

- 新用户：从 [快速开始](/getting-started/) 开始
- 想理解 Agent：读 [Harness 模型](./harness)
- 想搭场景：读 [编写 Skill](./skills)
- 接设备：读 [物管理](./devices) 和 [驱动管理](./drivers)
