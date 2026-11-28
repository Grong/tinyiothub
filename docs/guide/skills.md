# 编写 Skill

Skill 是 Assistant 的工作手册：**怎么做一件事**。它不是工具，也不是 workflow；它是模型按需加载的 Markdown 步骤说明。

场景差异应该写进 Skill，而不是写进 Rust。新增「空压机巡检」不需要改循环，只需要一个技能文件。

## 技能放在哪里

| 位置 | 作用 |
|---|---|
| `data/agents/<workspace>/skills/*.md` | 当前 workspace 的技能 |
| `data/skills/*.md` | 全局技能，所有 workspace 可用 |
| `apps/cloud/templates/skills/*.md` | 仓库内置模板，初始化 workspace 时写入 |

同名技能按 workspace > 全局的顺序覆盖。每个技能是一个带 frontmatter 的 Markdown 文件；习惯上叫 `SKILL.md`，内置模板是扁平 `<name>.md`。

## 最小示例

```markdown
---
name: compressor-inspection
title: 空压机巡检
description: 检查空压机压力、温度与运行状态，发现异常时按分级建议处理。
version: "1"
trigger: /compressor-inspection
inject: index
---

## 适用场景

当用户要求巡检空压机，或定时巡检范围包含空压机时使用。

## 步骤

1. 用 `list_devices` 找到 `thing_type=device` 且名称/标签匹配空压机的物。
2. 对每个物调用 `read_device`，读取压力、温度、运行状态、告警。
3. 按以下阈值判断：
   - 压力 > 0.8 MPa 或温度 > 95°C：告警级；
   - 任一设备离线：记录并继续；
   - 数据缺失：说明缺口，不猜测。
4. 用 `todo_write` 维护进度，每个设备一项。
5. 输出摘要：设备数、异常数、每台异常的物 ID、证据、建议动作。
6. 需要停机/复位等写操作时，调用 `call_device` 并等待审批；批准后回读属性确认。

## 约束

- 不编造未读取到的属性值。
- 不在没有证据时给出“已修复”结论。
- 写操作一次只做一个设备，不批量下发。
```

## Frontmatter

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | 是 | 技能 id，`get_skill` 与 API 使用；建议 kebab-case |
| `title` | 否 | 展示名；不填则用第一个 `# ` 标题 |
| `description` | 是 | 进入模型技能索引的一句话；决定模型会不会加载它 |
| `version` | 否 | 技能版本，便于审计 |
| `trigger` | 否 | `/xxx` 直接触发；用户消息以它开头时注入正文 |
| `inject` | 否 | `index`（默认）/ `always` / `trigger` |
| `builtin` | 否 | 内置版本标记，由系统维护 |

### inject 模式

| 模式 | 行为 |
|---|---|
| `index` | 系统 prompt 只放一行索引；模型用 `get_skill` 加载正文 |
| `always` | 正文常驻系统 prompt；适合很短、每轮都需要的规则 |
| `trigger` | 不进基础 prompt；用户消息以 `trigger` 开头时把正文注入本轮 |

大部分技能用 `index`。`always` 会持续占用上下文，慎用。

## 串行执行

一轮内的技能按工作区 `TURN_BRIEF.md` 的顺序执行：

```markdown
# TURN_BRIEF

1. 使用 `inspection` 完成设备巡检。
2. 使用 `troubleshooting` 诊断上一步发现的异常。
```

执行规则：

1. 模型一次只能加载一个技能；已有 active skill 时 `get_skill` 会被拒绝。
2. 模型完成（或跳过 / 阻塞）后调用 `complete_skill`。
3. `complete_skill` 返回下一个技能的正文，并写入 `skill/completed` 事件。
4. 失败、阻塞、跳过都算结算，不会卡住整轮。

因此：**不要在技能里写“先加载另一个技能”**。技能顺序由 `TURN_BRIEF.md` 决定，正文只写本技能范围内的步骤。

## 写技能的原则

1. **一个技能只做一件事**：巡检负责发现，诊断负责根因，修复负责写操作。不要把所有事塞进一个技能。
2. **步骤可执行**：每一步对应一个工具或一个明确判断，不要写“分析一下”。
3. **证据优先**：先读再判断；数据缺失时说明缺口，不猜测。
4. **写操作显式**：说明目标、参数、风险、回读验证方式；不要写“批量重启所有设备”。
5. **不硬编码设备 ID / 凭据**：用 `list_devices`、标签、层级树发现目标。
6. **工具名用 canonical name**：`list_devices`、`read_device`、`set_device`、`call_device`、`alarm_list` 等；旧别名只用于审批回放，不要写进技能。
7. **正文可以长，索引必须短**：`description` 决定加载率，正文决定执行质量。
8. **不追求确定性**：不要写“必须严格按 1–10 执行”；模型可以重排、提问、跳过。把判断依据和边界写清楚，比写死步骤更有效。

## 常用工具

| 工具 | 用途 |
|---|---|
| `list_devices` | 按类型、父节点、标签、关键词发现物 |
| `get_device_profile` | 物档案（属性 / 事件 / 操作 / 知识） |
| `read_device` | 读取属性、事件、状态、图片等 Source |
| `read_device_knowledge` | 读取物的知识文档 |
| `set_device` | 写属性 |
| `call_device` | 调用设备动作 |
| `stop` | 停止正在执行的动作 |
| `watch` / `unwatch` | 设置/取消设备值守 |
| `get_thing_tree` | 物层级树 |
| `query_events` | 历史事件 |
| `alarm_list` / `alarm_acknowledge` | 告警查询与确认 |
| `search_knowledge` / `read_document` | 知识检索 |
| `todo_write` | 维护待办 |
| `ask_user` | 向用户提问 |
| `spawn_subagent` | 派生子代理 |
| `get_skill` / `complete_skill` | 技能加载与结算 |

## 内置技能

当前内置 10 个技能：

| 名称 | 用途 |
|---|---|
| `inspection` | 设备巡检：离线设备、高优先级告警、状态摘要 |
| `troubleshooting` | 已确认异常后的根因诊断 |
| `alarm-management` | 告警查询、确认、规则创建 |
| `device-management` | 设备读取与写入的唯一入口 |
| `driver-management` | 驱动列表与连通性测试 |
| `job-management` | 定时任务与自动化规则 |
| `energy-saving` | 能耗分析与节能机会 |
| `video-inspection` | 摄像头抓图检查火焰、烟雾、通道占用等 |
| `visualization` | A2UI 组件契约与 canvas 渲染 |
| `workspace` | 工作台大屏固定剧本 |

内置技能会被 workspace 技能覆盖；如需修改，优先复制到 workspace 后改，不要直接改模板。

## 通过 API 管理

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/agents/skills` | 列出技能 |
| `POST` | `/api/v1/agents/skills` | 创建/更新技能 |
| `GET` | `/api/v1/agents/skills/{name}` | 读取技能 |
| `PUT` | `/api/v1/agents/skills/{name}` | 更新技能 |
| `DELETE` | `/api/v1/agents/skills/{name}` | 删除技能 |

也可以在「Agent 管理 → 技能」页面编辑，或直接改工作区文件。

## 调试

1. 在对话框发送 `/技能名` 直接触发（需要 `trigger` 字段）。
2. 或在「Agent 管理 → 调度」把本轮提示词写成「按 `inspection` 执行」。
3. 到「AI 流水」看技能泳道：是否加载、执行了哪些工具、是否结算。
4. 如果技能没被加载，检查 `description` 是否能让模型判断“这件事该用它”，以及 `TURN_BRIEF.md` 是否写入了技能名。

## 延伸阅读

- [Harness 模型](/guide/harness)
- [AI 助手](/guide/assistant)
- [Harness API](/api/harness)
