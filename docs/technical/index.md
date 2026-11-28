# 技术文档

## 架构

- [架构总览](./architecture.md) — relay 范式、依赖方向、Harness 落位
- [事件处理架构](./event-handler-architecture.md) — EventBus、订阅者、优先级
- [配置系统](./configuration/configuration-system.md) — 配置加载、校验、注入

## 告警

- [告警模块概览](./alarm-module-overview.md) — 核心概念、工作流、模块结构
- [告警实现进度（历史）](./alarm-implementation-progress.md) — 阶段性记录，不代表当前状态

## 前端与协议

- [A2UI IoT Catalog](./iot-catalog.md) — Agent 驱动 UI 的组件契约
- [设备事件上报契约](../device-event-contract.md) — `thing/{id}/event/{name}`
- [MQTT 协议](../api/mqtt.md) — 网关配对、主题、消息格式

## 部署与运维

- [Docker 构建优化](./docker-build-optimization.md) — 多阶段构建、多架构
- [Harness 恢复](../runbooks/harness-recovery.md)
- [Harness 性能](../runbooks/harness-performance.md)
- [Harness Soak](../runbooks/harness-soak.md)
- [Runtime 灰度](../runbooks/runtime-rollout.md)

## Harness 专题

- [Harness 模型](../guide/harness.md) — Session Loop、Primitive、安全边界
- [Harness API](../api/harness.md) — HUD、Task、审批、watch、策略
- [Assistant Suppression](../dev/assistant-suppression.md) — 抑制门与错误目录

## 历史文档

- [API 重组记录](./changelog/api-reorganization.md)
- 历史设计记录：`docs/designs/`（保留在仓库，不进入文档站点）
- AI 辅助设计/规格：`docs/superpowers/`（不进入文档站点导航）

> 标注“历史”的文档只用于追溯，不作为当前接口或行为的依据。当前状态以 `README.md`、`docs/guide/`、`docs/api/` 与代码为准。
