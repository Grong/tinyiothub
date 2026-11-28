---
layout: home

hero:
  name: "TinyIoTHub"
  text: "给 AI 一副能安全操作物理世界的手"
  tagline: IoT agent harness — 设备接入是底座，Session Loop / Skill / 安全层才是产品本体
  actions:
    - theme: brand
      text: 快速开始
      link: /getting-started/
    - theme: alt
      text: Harness 模型
      link: /guide/harness
    - theme: alt
      text: 界面预览
      link: /guide/work-log
    - theme: alt
      text: API 参考
      link: /api/

features:
  - title: 统一 Session Loop
    details: SessionRunner 是 Assistant Turn 的唯一执行入口；对话、定时巡检、事件处置共用一条循环。TriggerRouter 只产生 wake，不执行 Turn。
  - title: 主流 harness primitive
    details: SKILL.md 渐进披露并串行结算、todo_write 自维护待办、ask_user 阻塞提问、spawn_subagent 隔离上下文、get_skill / complete_skill 控制技能生命周期；Plan mode 仍在路线图上。
  - title: 物理世界安全边界
    details: policy / trust / approval 三层门控，Effect / Decision 单赢家，unknown 状态停下对账，设备动作回读验证；full_access 也不绕过联锁与 e-stop。
  - title: 以「物」为本体
    details: 设备、空间、产线、楼宇统一为层级化「物」，属性 / 事件 / 操作 + 知识文档一体建模；Assistant 靠本体做决策，而不是靠用户喂上下文。
  - title: 可观测、可审计
    details: session_events 是唯一 UI 时间线；HUD 常驻显示 Assistant 状态、设备、告警、待答、待批与下次唤醒；安全账本与 UI 时间线分离。
  - title: 轻量可私有
    details: Rust + 单进程 + 内置 SQLite，无外部数据库依赖；Docker 多架构镜像，MIT 开源，支持私有化部署。
---

## 界面预览

[![AI 工作纪实：巡检](/screenshots/ai-work-log-inspection.jpg)](/guide/work-log)

*巡检：告警检查 → 设备清单 → 视频抓图，证据直接出现在时间线上。*

[![AI 工作纪实：故障诊断与节能分析](/screenshots/ai-work-log-diagnosis.jpg)](/guide/work-log)

*故障诊断、知识检索、节能分析在同一轮里连续执行。*

[查看完整的 AI 工作纪实 →](/guide/work-log)
