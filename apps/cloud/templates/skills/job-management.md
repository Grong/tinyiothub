---
name: job-management
title: 定时任务管理
description: 定时任务与自动化规则的增删改查（Cron + 设备操作）。不负责巡检计划本身。
version: "2"
trigger: /job-management
inject: index
tools: call_device, read_device, list_devices
builtin: "4"
---

# 定时任务管理 (Schedule Management)

管理定时任务和自动化规则，让设备操作按计划自动执行。

定时任务工具属于平台扩展平面，仅在当前工具列表提供时可用；未提供时说明无法查看或创建，不要假设工具名。

## 可用工具

| 工具 | 用途 | 风险 |
|---|---|---|
| `list_schedules` | 查看工作空间的所有定时任务 | 低 |
| `create_schedule` | 创建定时任务（Cron 表达式 + 设备操作） | 中 |
| `update_schedule` | 修改定时任务 | 中 |
| `delete_schedule` | 删除定时任务 | 中 |

## 典型场景
- "有哪些定时任务？" → `list_schedules`
- "每天早上 8 点读取所有传感器的温度" → `create_schedule`（cron: `0 8 * * *`）
- "把这个定时任务改成每小时执行一次" → `update_schedule`
- "删除这个不再需要的定时任务" → `delete_schedule`

## 注意事项
- 创建定时任务需要 Cron 表达式（分 时 日 月 周）
- 任务执行的操作通过 `call_device` 或 `read_device` 等工具完成
- 修改或删除定时任务前确认用户意图
