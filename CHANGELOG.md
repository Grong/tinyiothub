# Changelog

## [Unreleased]

### Added

- **Assistant suppression gate (additive, opt-in)**: workspace modes `off`
  (default), `shadow`, `canary` and `enforce`; a `shadow` Turn still executes
  fully while recording `wouldSkip`, and only `canary`/`enforce` may dispatch a
  skip.
- **Suppression HTTP API** under
  `/api/v1/workspaces/{workspaceId}/agent`: `GET suppression/preflight`, `GET
  suppression/report`, `POST suppression/wake`, `POST
  suppression/reconcile`, `POST suppression/gate-artifacts` and `POST
  suppression/false-skip`. Writes require workspace write plus an
  `Idempotency-Key`; `PUT schedule` accepts `suppressionMode` and
  `reconciliationSeconds`.
- **Additive DDL only** (no destructive migration, no codemod):
  `20261114000001_assistant_suppression.sql` adds the schedule suppression
  columns; `20261114000002_harness_assistant_suppression_workspace.sql` adds
  `suppression_state`, `suppression_idempotency` and append-only
  `suppression_gate_evaluations`;
  `20261114000003_harness_suppression_fence_attempt_ids.sql` adds durable
  fence attempt identities;
  `20261115000001_harness_suppression_observations.sql` adds
  `suppression_observations`;
  `20261116000001_harness_suppression_linearization_and_sources.sql` adds the
  workspace mode/config generation and restart-safe Source ref/tombstone
  retention.
- **Typed suppression errors** with stable `code`, safe `what`/`fix`,
  recovery bounds, `codeAnchor`, allowlisted context, trace and redaction.
  Catalog: `docs/dev/assistant-suppression.md` (one anchor per code).
- **Exact provider context budgets** for non-off suppression: the model-call
  boundary measures the complete OpenAI request and returns
  `context_too_large` or `context_budget_unavailable` without advancing the
  baseline. Configure `TINYIOTHUB__LLM__PROVIDERS__<NAME>__CONTEXT_WINDOW`,
  `TINYIOTHUB__LLM__PROVIDERS__<NAME>__TOKENIZE_URL` and
  `TINYIOTHUB__LLM__PROVIDERS__<NAME>__COUNTING_METHOD`; `off` remains unchanged.
- **Loopback quickstart fixture**:
  `cargo run -p tinyiothub-cloud --example suppression_quickstart` serves
  synthetic Sources on `127.0.0.1:3109` with in-memory SQLite and synthetic
  `test-token`; no provider, device or credential is contacted. Synthetic gate
  evidence is enabled only by fixture server configuration.

### Changed

- **LLM provider configuration is now an `[llm]` table (breaking)**:
  `[minimax]` is removed. Every deployment must move model config to
  `[llm.providers.<name>]` and, when more than one provider is configured,
  set `llm.default`. Each provider takes `base_url`, `auth_token`, `model`
  plus optional `context_window`, `tokenize_url`, `counting_method`. Any
  OpenAI-compatible chat-completions endpoint works, so a self-hosted or
  private-network model can serve the agent loop. Environment overrides are
  now `TINYIOTHUB__LLM__DEFAULT` and
  `TINYIOTHUB__LLM__PROVIDERS__<NAME>__<FIELD>`; the old
  `TINYIOTHUB__MINIMAX__*` names no longer apply.

### Compatibility

| Item | Version / rule |
|---|---|
| `TURN_STATE_VERSION` (`stateVersion`) | 1. Unknown envelope versions are rejected; additive fields inside v1 are allowed. |
| `sourceVersion` | 1 (`SOURCE_VERSION`). Snapshots are compatible only with an equal registered descriptor version; a bump makes older gate artifacts stale via `registryVersion`. |
| `registryVersion` | `sha256` of the canonical ordered `(sourceId, sourceVersion)` descriptor list. Any registration change invalidates existing gate artifacts. |
| `suppressionConfigVersion` | Per workspace, starts at 1 and increments on every accepted suppression update. |
| Gate artifact `contentSha256` | SHA-256 over canonical JCS bytes excluding the hash field; tampering is rejected. |

Existing workspaces start in `off`; the feature is invisible until a mode is
explicitly chosen, and `canary`/`enforce` require approved current evidence.

### Rollback

- Immediate kill switch: `PUT /api/v1/workspaces/{id}/agent/schedule` with
  `{"suppressionMode":"off"}`. It needs no other fields or evidence.
- Roll back the code without a data rollback: the suppression tables are
  additive and ignored by older binaries. No codemod, destructive DDL or
  backfill is required.
- After a confirmed false skip, stay `off`, run `POST suppression/reconcile`,
  and re-enable only after root-cause repair, two clean preflights and fresh
  approved evidence. See `docs/runbooks/assistant-suppression.md`.

## [0.5.2.0] - 2026-09-14

### Added

- **AI 处置流（大脑主干化 P0）**：报警产生即由 AI 值班员调查判断（噪声/可自愈/需人工），人只处理例外。Critical/Error 报警直达工单并附带 AI 并行调查结论；Warning/Info 进入 AI 分诊。
- **处置中心（新页面）**：AI 判断动态 feed——判断理由、证据摘录、审批倒计时、「对/错」反馈按钮；导航栏有待处理角标，离线回来后第一眼可见。
- **分级信任护栏**：影子期默认 annotate 模式（AI 只标注不动报警）；验证准确率后可按工作区翻开 suppress 模式（仅 Warning/Info 可被抑制，Critical/Error 永不）。kill switch 可整体回退到人工路径。
- **审批与执行闭环**：可自愈判断生成审批卡，批准后按白名单动作模板执行，执行验证（verified）通过才消警；未验证/执行异常自动转人工确认工单。审批 24h 未响应自动转工单。
- **判断质量基线**：24 场景 eval 套件（与生产同一 prompt 模板与解析器），每周 CI 定时跑（非阻断哨兵）。
- **/judgments API**：feed 列表（游标分页/48h 窗口/同设备规则折叠）、头部摘要（消化数/延迟 p50/p90/按类别反馈聚合）、反馈/批准/拒绝端点。
- **误判恢复**：点「错」并填原因 → 原因写入 AI 记忆（下次调查注入）、被抑制报警恢复活跃、判断自动重开重新调查。
- **演示种子脚本**：`scripts/demo_seed_dispositions.py` 一键重现「10 条报警进来」的演示场景（4 噪声/3 审批/3 工单）。

### Changed

- 报警不再唤醒心跳巡检，改为直达 thing-agent 调查派发（消除双路进 agent）；心跳回归主动巡检定位。
- 工单创建收敛为唯一入口（run 失败/需人工/审批拒绝/审批超时/Critical 直达五路共用，撞单自动折叠为复发事件）。
- 心跳唤醒的 ack 抑制与失败跳过语义不再作用于报警调查键域（复发故障不再被压 6 小时盲区）。

### Fixed

- AlarmStatus::Suppressed 补齐持久层（此前抑制状态无法落库、按抑制过滤静默返回全部）。
- 严重报警在日预算耗尽或同源抖动场景下不再丢失工单路径。
- 调查/执行卡死不再有永久悬挂状态（三态 SLA 清扫 + 迟到结果恢复路由）。

## [0.5.3.0] - 2026-09-27

### Added

- **AI 工作台（处置中心更名）**：AI 判断动态改读 brain_events 只读投影（judgments/proposals/runs/tick 聚合、同类折叠、置顶、游标分页），新增 `/brain-events` list/summary/detail 端点；行点击展开、五格状态、空态引导、SSE 断连提示条；证据懒加载与独立重试。
- **处置证据契约 v2**：判断附带完整审计记录，前端结构化呈现（不再暴露原始 LLM 推理轨迹）。
- **批准执行链补全**：AI 工作台批准的提案现在用与 Agent 会话同源的工具集执行——本体 9 工具 + MCP 16 工具全覆盖（此前 8/9 本体工具批准即「未注册」被误拒）；invoke_action 类提案批准即授权、自动确认下发设备命令；编排/会话工具（dispatch_thing_task/canvas/get_skill）与幻觉工具名一律自动拒绝并留痕。
- **工单页 Markdown**：简报问题描述、建议、解决方案、工单对话均渲染 Markdown（marked + DOMPurify 消毒）。

### Changed

- **批准通道安全护栏**：提案参数蛇形/驼峰键并容（thing_id/thingId 都收）；界面显示的 thingId 与执行参数不一致时拒绝执行（显示=执行，盲签防呆）；确认 token 校验工作区归属，跨工作区 token 不得下发。
- **巡检/调查提示词全中文化**：纪律规则收敛为唯一宪法段单源；巡检 tick 预算自知（提示词告知工具预算、要求聚合读取）；报警调查指令携带规则条件（规则名/属性名/当前值/阈值），AI 不再猜阈值；报警文案统一中文。
- **心跳任务启动补种**：重启后滞留判断从已完成 run 对账恢复，不再丢调查。
- **工单标题人话化**：裸触发标签（user:heartbeat 等）不再直接当标题，改为「心跳巡检失败： 设备.动作 失败（原因）」式可读标题。
- **BREAKING (DB/API)**: device schema 全面更名为 thing——表 `devices`→`things` 等 5 张，列 `device_id`→`thing_id`（13 张表）、`device_type`→`category`、`device_limit`→`thing_limit`；JSON 字段 `deviceId`→`thingId`、`deviceType`→`category`。老库经迁移 `20260825000001` 自动升级（启动前自动备份）。前端适配在后续 PR。
- **BREAKING (REST JSON)**: REST 响应/请求 JSON 键 `deviceId`→`thingId`、`deviceType`→`category` 对前端为破坏性变更（前端适配在 PR-2）。
- **BREAKING (cron 配置)**: `device_command` 类型定时任务的配置键 `device_id`→`thing_id`——已存量的 `device_command` 任务配置需手工更新，不提供数据迁移。
- **BREAKING (持久化策略)**: 策略动作名 `reboot_device`/`wipe_device`→`reboot_thing`/`wipe_thing`——存量数据中的旧动作名由迁移 `20260828000001` 自动改写（启动前自动备份），覆盖三处：`workspace_autonomy_policy.allowed_actions/denied_actions`（JSON 数组）、`policy_rules.target`（精确值，glob 模式不受影响）、`workspaces.heartbeat_trust_config`（TrustConfig JSON 的 `blocked_tools`/`allowed_destructive_tools` 数组）；不改写则旧名规则静默失配（如 deny `wipe_device` 不再拦截 `wipe_thing`）。
- **BREAKING (wire/驱动协议, PR-2)**: 驱动/MQTT/心跳/LLM 契约字段直接更名为 thing（无兼容层）——MQTT payload 键 `device_id`→`thing_id`、`device_type`→`category`；topic 段 `device/discover`→`thing/discover`、`/config/device`→`/config/thing`；心跳 JSON `deviceId`→`thingId`；LLM 心跳契约 `device_id`→`thing_id`（含 pending_proposals）；策略动作名 `reboot_device`/`wipe_device`→`reboot_thing`/`wipe_thing`；配对应答 `device_id`→`thing_id`。**边缘网关必须与云端同步升级**（edge 本地 REST 同步迁至 `/api/v1/things`；本地凭据文件键 `device_id`→`thing_id`——旧凭据文件（`device_id` 键）升级后失效，edge 需重新配对）。
- **BREAKING (MCP schema, PR-2)**: MCP 工具 input_schema 主键翻转为 `thingId`/`targetThingId`；旧键 `deviceId`/`targetDeviceId` 经 serde alias 继续接受（老客户端不受损）。
- **BREAKING (plugin sinks, PR-2)**: 存储 sink 默认列/tag 更名——postgres sink 默认列 `device_id`→`thing_id`，influxdb sink tag 同步；使用默认 schema 的外部表需相应调整。
- **BREAKING (types, PR-2)**: core/db/cloud 的 Device* 类型与模块全面更名 Thing*（如 `core::models::thing::Thing`、`ThingCriteria`、`find_thing_by_id`）；admin 监控/管理路由迁至 `/api/v1/things/admin/**`；旧 `/api/v1/devices/**` 路由移除，原地返回 410 Gone 并指引迁移。
- **BREAKING (data, PR-2)**: 迁移 `20260826000001` 将 `tag_bindings.target_type` 的 `'device'` 归并为 `'thing'`、permissions `device:*` 更名为 `thing:*`（id `perm-device-*`→`perm-thing-*`，`role_permissions`/`user_permissions` 引用同步）；API 写入 `target_type='device'` 会被归一化为 `'thing'`。
- **BREAKING (frontend/a2ui, PR-2)**: 前端类型 `Device*`→`Thing*`、SPA 路由 `/things/:id`；a2ui catalog 组件 `device-card`/`device-table`→`thing-card`/`thing-table`（`DeviceCard`/`DeviceTable` 保留过渡兼容别名，旧会话 LLM 输出不破图）。
- 保留不变：`events.source_type='device'`、`actor='device'`、`jobs.job_type='device_command'`、alarm 查询参数 `device_ids` 等枚举/wire 值（后续单独评估）。
- **apps/cloud 残留 Device\* 类型名改 Thing\*（PR-3，纯类型名）**：`DeviceFilterRequest`→`ThingFilterRequest`、`DeviceOnlineStatus`→`ThingOnlineStatus`、`DeviceSnapshot`→`ThingSnapshot`、`DeviceNotFound`→`ThingNotFound`、`DeviceCacheAdapter`→`ThingCacheAdapter`；serde/wire JSON 键不变。（marketplace 侧 `DeviceInfo`→`ThingInfo` 已于 PR-2 改名，不属本批。）

### Fixed

- **报警调查判断质量**：判据区分点明确化（已自行恢复的是 noise 不是 self_healable——self_healable 要求问题仍存在；不确定时选 needs_human）——此前模型把已自恢复的越限/闪断误判为可自愈。judgment eval 基线 91.7%（24 场景，needs_human→noise 零容忍方向 0 误判）；eval 套件新增 EVAL_ONLY 诊断过滤、unparseable 原始输出留痕、单次 LLM 调用失败不再中止全量，max_tokens 预算显式可配。
- **批准执行大面积「工具未注册」误拒**：批准通道只查 MCP 注册表，而提案词表来自 Agent 会话工具——8/9 本体工具批准即被误拒；现改用 Agent 会话同源注册表。
- **批准执行参数解析失败**（missing field `thingId`）：提案蛇形键与工具驼峰 schema 不匹配，工具 Input 加 serde alias 后并容。
- **事件内容预览按字符截断**，修复中文内容 panic。
- **同 tool:thing 重复提案**就地刷新（problem_key 折叠），不再每次新增。
- **历史回放工具配对清洗**——recall 窗口错切导致 LLM 400 全灭。
- **节流中的报警被误自动恢复**（throttle 路径错标 non_triggered）。
- **Critical 报警直达工单被 NULL workspace 拒升** + 启动竞态恢复；处置流空转（报警缺 workspace_id 时从 thing 回填解析）。
- **处置中心操作防重入**（同一判断按钮飞行中禁用）；页面样式真正生效（补 createRenderRoot）；证据重试不走 toggle 语义。
- **MQTT gateway discovery 端到端修复（PR-3）**：cloud 路由守卫 off-by-one——6 段 `thing/discover` topic 被 `parts.len() >= 7` 守卫静默丢弃（pre-existing 死链）；edge 发布 topic `{prefix}/discovery`→`{prefix}/thing/discover`、payload 对齐 `ThingDiscoverMessage`；edge `publish_discovery` 已接线，cloud `handle_thing_discover → create_things_batch` 真实落库。
- **edge telemetry payload 对齐 cloud 契约（PR-3）**：edge 上行 telemetry 包装为 `TelemetryMessage` 形状（`type`/`data`/`timestamp`），与 cloud `route_data_message` 解析端一致；**edge 须与 cloud 同步升级**。
- **agent tools catalog 工具 id 对齐 MCP 注册名（PR-3）**：静态兜底 catalog 的 `search_devices`/`get_device`/`create_device`/`delete_device` 更名为 `search_things`/`get_thing`/`create_thing`/`delete_thing`（对齐 `mcp/tools/thing.rs` 注册名）；存量 `agent_configs.config` `tool_denylist` 中的旧名经迁移 `20260831000001` 自动翻转（带引号 token 精确替换，不误伤前缀/子串）。
- **tag stats by_type 恒 0 死桶修复（PR-3）**：统计键 `device`→`thing`（原桶恒 0，前端无消费）；410 tombstone 文案补全 `/api/v1` 前缀。
- **edge pairing ack 缺 `thing_id` 显式报错（PR-3）**：原静默写入空凭据导致后续全部请求失败，现在 fail fast 并附契约测试钉住。

### Notes

- **MCP 工具输入 schema（PR-2 更新）**: 对外公布的主键已翻转为 `thingId`/`targetThingId`；`deviceId`/`targetDeviceId` 作为别名继续接受。
- **Known follow-ups**（PR-2 收尾后仍遗留）: ③ 演示种子 `job-001` 引用了尚未存在的 `/api/things/sync-status` 路由；⑤ `examples/bacnet-driver`、`examples/example-plugin` 的 manifest 仍指向已不存在的 `sdks/driver-sdk`（crates 重组遗留，非本次更名引入）；⑥ `drivers/*` 未列入 workspace members，无法独立构建（e9e70b3c 遗留）。原 ① `tag_bindings.target_type` 数据迁移、② 权限字符串 `device:*` 更名、④ A2UI catalog 组件更名已在 PR-2 完成（见上方 BREAKING 条目）。

## [0.5.1.0] - 2026-09-08

### Added

- 应用市场上架 3 个场景包模板（智慧楼层 / 智慧楼宇 / 智慧园区），marketplace 服务可直接浏览；模板详情完整返回场景参数与子设备结构（此前会被裁剪）
- 市场列表分页接受 `page_size`、驱动协议过滤接受 `protocol_type`（与前端实际发送的参数名对齐）
- 市场数据加载加固：同名条目去重告警、缺名字段丢弃、不合规文件加载期即告警且不计入列表总数、列表按名称稳定排序

### Fixed

- 市场分页与驱动协议过滤此前被静默忽略（永远固定 20 条/页）——现在真正生效
- 市场模板/驱动卡片的"下载数""协议"字段不再空白（前端字段名对齐后端契约）
- 云端拉取市场目录不再被第 1 页 20 条静默截断：自动翻页拉全量，带页数上限与降级信号保护（冷缓存响应明确报错而不是当空目录落库）
- 市场服务数据目录异常时不再呈现"健康的空目录"：该资源列表带降级头、详情返回 503、健康检查按资源报告 degraded 及真实原因（此前 1 小时后误报 degraded 且原因为写死的 rate_limit_exhausted）
- 云端市场代理未配置时返回明确"市场未启用"错误，不再静默请求公网地址；代理透传上游降级头、详情路径参数正确 URL 编码
- 驱动安装入口前置明确报错（动态加载未支持），不再走完下载流程才失败；checksum 测试豁免收窄为 debug 构建 + `sha256:test` 前缀（旧子串匹配过宽）
- 发布模板到只读市场服务时返回可操作的错误指引（405 翻译为中文指引）
- 极大页码分页参数不再触发整数溢出（debug panic / release 回绕）
- 测试基建：cloud 市场测试不再依赖公网真实服务（测试环境禁用 marketplace，行为确定性）；web 新增 `.nvmrc` 锁定 Node 20（Node 18 下 vitest 全线 ERR_REQUIRE_ESM 无法运行）

## [0.5.0.0] - 2026-08-24

> **⚠️ 升级注意（破坏性变更）**：本次升级不提供存量数据迁移路径——68 个历史迁移已压缩为单一基线，旧数据库启动时会响亮中止并指引重建（启动前自动备份到 `backups/`）。需要保留数据请先用旧版本导出再升级。演示种子数据 `[seed] demo_data` 默认关闭，开发环境请在配置中显式开启。

### Added

- **crates/agent 独立 crate**: agent 运行时（自治 loop、心跳、工具框架、session、prompt、memory 纯逻辑）从 cloud 抽取为可复用库，为边缘侧接入和 SDK 发布铺路；crate 零 axum/零 sqlx 依赖由 CI 强制
- **内存+事件持久化架构**: agent 状态全在内存运行，状态变化经事件幂等投影落库（乱序防护 + 断流全量重同步 + 5 分钟周期对账），运行速度不再受数据库写延迟约束
- **持久化自愈能力**: 落库订阅者崩溃自动重启并立即补同步；事件总线关停前排空；心跳结果带稳定 tick 身份，重试/重放/对账三路径幂等不重复
- **单实例保护**: 启动时对数据库旁路文件取排他锁，第二个进程响亮失败——杜绝双开导致的重复巡检和投影互覆
- **crates/authn 认证 crate**: JWT/密码机制独立成库，构造注入零全局态；HarmonyOS token 验证改常量时间比较
- **架构守卫 CI**: SQL 住所（全部 SQL 只住 crates/db）、迁移 DDL-only、crate 纯度（源码+依赖树+清单三层）四类守卫，并配故意违规自证测试——守卫本身坏了会立刻变红

### Changed

- **Db 门面统一数据访问**: 23 个 Repository 结构体解散为领域函数 + `impl Db` 薄委托，`AppState` 只持一个 `Arc<Db>`——一套数据一种入口，新数据访问的写法在 AGENTS.md 成文
- **迁移基线化**: 68 个历史迁移压缩为单 `baseline.sql`（与旧链终态逐表 schema diff 为空），迁移 runner 六层补丁全删；种子数据两级化（系统必需 + 演示开关）
- **启动快失败**: 启动期数据库读失败一律中止启动并指明原因（信任配置不再静默降级为宽松默认）；老链数据库的报错直接给出删库重建指引，新旧版本混用也能分清
- **信任配置热更新真实生效**: 运行中的心跳 loop 即时看到信任配置变更（此前要重启才生效——本次评审发现的生产 bug）
- **配置错误码修正**: 数据库故障时运行记录查询返回 500 而非误导性 404

### Fixed

- **FK 级联数据丢失根治**: 迁移在专用连接上以 FK OFF 运行——`DROP TABLE` 不再隐式级联清空子表（曾导致设备属性种子丢失、profile API 返回空）
- **静默失败通道封堵（评审驱动，23 项）**: 持久化订阅者崩溃从"无告警全停"变为可观测可恢复；信任配置事件带时间戳防护，旧事件无法覆盖新配置；重同步不再丢失问题去重元数据；损坏的信任配置行记 error 而非静默重置
- **认证路径 DoS 修复**: 畸形 HarmonyOS token（奇数长度/多字节字符）不再让请求任务 panic
- **测试可靠性**: 关键异步断言改为屏障式/快速失败轮询，消除慢 CI 上的抖动

### Removed

- 知识图谱与旧 device API 残留视图（knowledge/local-resources，被 Thing 本体取代）
- 进程级全局配置访问器、heartbeat/pending-action 全局态（全部改为构造注入）
- 失效的 Repository 实例群与迁移 runner 补丁层

## [0.4.6.0] - 2026-08-03

### Added

- **Thing Agent Loop（自治运维闭环）**: AI 不再只回答问题——它被设备事件、定时巡检或用户指令唤醒，查询物本体、自主决策、直接操作设备，行动后回读验证并留下完整审计。温度超限自动调节、设备离线自动诊断这类场景现在开箱即用（演示脚本见 `examples/thing-agent-e2e.md`）
- **三态自治策略门**: 每个工作区独立设置 `off | diagnose | act` 三档自治级别（默认 off，零 LLM 成本）；动作白/黑名单、每小时频率熔断、kill switch 即时生效——你可以在 `PUT /api/workspaces/{id}/agent/policy` 一键收紧或放开
- **流式执行与客观验证**: Agent 运行时框架实时捕获每次工具调用轨迹，25 次调用/5 分钟硬预算防失控；"已验证"标记由回读动作客观判定，不采信 AI 自述
- **统一策略面（X3）**: chat 确认令牌、心跳信任配置、自治策略门收敛为一个策略引擎三个接入面——同一个动作在任意路径上得到一致的裁决
- **心跳桥（X6）**: 心跳巡检发现的问题自动转交自治 Loop 处置，带结构化去重（6 小时窗口内同一问题不重复处理，人工 ack 后 7 天抑制）
- **管理 API**: `POST /agent/tasks`（提交自治指令）、`GET /agent/runs`（运行历史分页）、`POST /agent/runs/{id}/ack`（人工确认）、`GET/PUT /agent/policy`（策略读写），全部工作区隔离 + admin 角色
- **智能防刷**: 同类事件 30 秒合并一次唤醒（告警风暴看全貌而非刷屏）、每小时唤醒熔断、AI 自己动作产生的事件不再唤醒 AI（共振防护）、指令 60 秒去重
- **审计与成本可见**: 每次运行落库（触发源/动作/验证/耗时/token），按工作区按日聚合成本；失败时自动生成人工接管清单推送到 chat

### Changed

- **invoke_action 双轨确认**: chat 对话中的动作仍走人工确认令牌（体验不变）；自治 Loop 中的动作改走策略门（预声明规则替代逐次确认）
- **事件管线**: events 表新增 `actor` 列区分设备/AI 来源，支持进程内广播与游标补偿（重启不丢高级别事件）

### For contributors

- 新模块 `crates/ai/src/thing_agent`（trigger/scheduler/runner/report）+ `cloud/src/modules/agent/autonomous_factory.rs`；`crates/policy` 策略引擎 SQLite 持久化实现
- 设计与裁决记录：`docs/superpowers/specs/2026-07-29-thing-agent-loop-design.md`（O1-O29）、19 任务实现计划同名 plans 目录
- 1421+ 测试全绿；全链路集成测试真实路由进、真实驱动出（仅 LLM 可剧本化）

## [0.4.5.0] - 2026-07-27

### Added

- **Thing Ontology（物本体）**: devices generalized into Things — hierarchy (parent_id tree with cycle protection), thing templates as creation blueprints, per-thing properties/actions, knowledge documents with LLM-generated ontology summaries (lazy compute, dirty marking, single-flight), and full CRUD at `/api/things`
- **Thing event pipeline**: MQTT `thing/{id}/event/{name}` ingest with per-thing throttle (60/min, error/critical exempt), unknown-event degradation, event-sourced alarm rules (`rule_type='event'`), and status-vs-occurrence event semantics with dedup upsert
- **Agent ontology tools**: 9 tools (list_things, get_thing, get_thing_profile, get_thing_tree, read_property, invoke_action, query_events, search_knowledge, read_document) with workspace isolation and invoke_action confirmation flow
- **E1 marketplace**: thing_templates category with name-collision suffix install; **E3**: DTDL / WoT Thing Description import + DTDL export (format_version 2; WoT export tracked in TODOS)
- **Invoke endpoints**: `POST /things/{id}/actions/{name}/invoke` + `/confirm` — UI action execution with workspace-gated confirmation (D13 modal) and fail-closed default
- **Migration safety net**: automatic VACUUM backup before pending migrations, Rust-enforced foreign-key integrity check that aborts startup on violations, occurrence-aware events retention job (daily, status rows never time-purged)
- **Frontend**: things list (table/grid), detail page tabs, create wizard, confirm modal (params table, danger styling, focus trap), first-login upgrade banner, `/devices` → `/things` redirect
- **Tests**: 40+ new integration tests — event full-chain (MQTT→events→alarm), migration upgrade paths, tenant isolation, invoke confirm flow, retention exemption, open-API denied cases

### Changed

- **BREAKING**: `/api/devices` management endpoints removed (use `/api/things`); open API and MCP contracts renamed to thing semantics (adjudicated OV4)
- **Templates are creation-time blueprints**: the thing model lives in per-thing instances; template edits no longer propagate (design v3 V1)
- **Tenant isolation enforced everywhere**: thing CRUD, agent tools, open API, ack API, resource attach/detach, and confirm tokens all workspace-scoped
- **Events unified to a single table**: real_time_events/lost_events/event_performance_metrics dropped; status rows upsert with occurrence_count, occurrence rows append-only
- **Open API key verification**: prefix lookup + constant-time SHA-256 secret comparison + working expiry enforcement (previously every call 401'd and expired keys were accepted)

### Fixed

- **Migration boot loop (DM-1)**: FK repoint no longer commits before real property data exists — inline UNION copy with ID preservation; synthetic seed capabilities removed; upgrade-path regression tests
- **Dead event path recidivism**: event_subtype now stores the event name (alarm matching works), workspace_id resolved from the thing (rules can match), AlarmService wired into MQTT ingest
- **Summary pipeline**: single-flight deadlock, lost-wakeup hang, and UTF-8 slice panic on Chinese documents
- **Open API**: property IDOR, send_command cross-tenant action injection, command list 500 (column mismatch), event wire-shape errors
- **Orphaned tables**: device_properties/device_commands data preserved (IDs intact, alarm rules keep resolving); device_alarms hidden FK repaired
- **N+1**: batched breadcrumb loading, single-CTE cycle check in transaction, covering index for workspace event scans
- **Frontend**: renderPage route regression, dead navigation to removed pages, keyboard accessibility on clickable cards, empty-name thing creation now rejected (422)

### Removed

- **Workspace knowledge graph** (entities/relations/parse jobs, retired permanently)
- **products table** (converged into thing_templates), device_event_triggers
- ~7k lines of dead code: legacy device/knowledge/local-resources views, a2ui.rs, unused confirm-modal wiring, legacy import compat

## [0.4.4.1] - 2026-07-21

### Fixed

- **Chat session isolation**: chat stream, history, and abort now reject session keys belonging to other workspaces — an unscoped token can no longer read or stream into another tenant's conversation
- **Approval transparency**: pending proposals now show the exact tool parameters before approval, so operators no longer blind-sign LLM-generated actions; approved proposals execute under the proper MCP authorization context
- **Abort feedback**: aborting an unknown or already-finished chat run now returns an error instead of silently succeeding
- **Heartbeat tasks source of truth**: tasks live in the database (legacy `HEARTBEAT.md` auto-migrates once), persistence aligned with the agent_actions schema, and new workspaces are seeded with the default task set
- **Trust enforcement**: tool trust is evaluated at execution time with declared safety levels and per-workspace DB configuration, closing paths where untrusted tools could run
- **Event publishing reliability**: AI events publish through a bounded serialized queue with graceful shutdown draining, DLQ failures now surface instead of vanishing, and heartbeat metrics are wired end to end
- **Memory pipeline hardening**: reflection sanitization bypass and memory-poisoning paths closed; dedup tightened
- **Heartbeat lifecycle**: workspace delete ordering, loop signal channels, loop supervisor, and agent-pool locking hardened against races and leaks
- **Run identity**: chat run IDs are server-minted and returned via the first SSE event, so clients can abort the exact run they started
- **Robustness batch**: malformed LLM JSON guarded, skill loader input limits added, paused-task recovery fixed, timeout hierarchy aligned, dead APIs removed, and orchestrator start/shutdown made idempotent

## [0.4.4.0] - 2026-07-02

### Added

- SSE Token authentication: short-lived tokens for SSE connections via `POST /api/v1/auth/sse-token`, keeping JWT out of URL query strings and server logs
- Knowledge resource fallback: when the knowledge graph has no indexed entities, `search_knowledge` now falls back to workspace resource search
- AGENTS.md template loaded into agent system prompt as "Agent Rules" section
- Slash-command skill loading: `/skill-name` prefix detection and `get_skill` blocking requirement in system prompt
- Device description field exposed in MCP device search results

### Changed

- Lint rules tightened from `warn` to `deny` (dead_code, unused_imports, unused_variables, unused_mut, non_snake_case)
- Token blacklist check is now async (`is_token_blacklisted`) to avoid blocking tokio worker threads in middleware
- Tag queries now support empty tenant_id (skip tenant filter for cross-tenant lookups)
- Workspace ID injected into chat system prompt for agent context
- A2UI canvas tool description simplified with clearer surface kind guidance

### Removed

- Performance monitoring module (load balancer, metrics, monitor, optimizer) — unused legacy code

## [0.4.3] - 2026-06-30

### Added — AI Subsystem (tinyiothub-ai crate)

- **Orchestrator**: cross-domain AI event dispatch via EventBus — AlarmCreated→signal, HeartbeatCompleted→persist, WorkspaceCreated→start/stop — with dead-letter queue for failed events
- **HeartbeatRunner**: per-workspace async loops with dynamic task/config refresh, LoopSignal channels (External/ReloadTasks/ReloadConfig), and graceful shutdown
- **Heartbeat loop**: reads shared `Arc<RwLock<Vec<HeartbeatTask>>>` + `Arc<RwLock<TrustConfig>>` on each tick, processes External signals from alarms, reloads tasks on demand
- **PatrolManager**: per-workspace lifecycle management with DB-backed TrustConfig and event-driven action persistence
- **MemoryService**: full reflection pipeline — LLM → parse facts → write MemoryStore — with in-memory dedup, prompt sanitization, and prompt injection defense
- **AiEventPublisher**: fire-and-forget EventBus wrapper with published/dropped counters and DropNotifier alerting
- **AiEvent types**: 10 variants (AlarmCreated, HeartbeatCompleted, ChatCompleted, WorkspaceCreated/Deleted, HeartbeatPersistFailed, ReflectionFailed, ProposalCreated/Resolved)
- **Policy engine**: TrustLevel-based tool gating (read-only/auto/manual) with allow/block lists and destructive tool classification
- **Tool trust system**: classify_tool_safety, evaluate_tool_trust, TrustConfig per workspace
- **A2UI catalog**: 12+ IoT-specific components — DeviceCard, DataChart, ControlPanel, AlarmCard, StatCard, Scene3D, and more
- **AI Ops dashboard**: real-time heartbeat monitor, memory dashboard, agent health view
- **Dead Letter Queue**: SQLite-backed DLQ for AiEvents that exhaust retries, with admin API for inspect/discard
- **LoggingDropNotifier**: production-default DropNotifier using tracing::warn! for dropped AiEvents

### Added — Simulated Driver Upgrade

- **Anomaly engine**: drift, spike, jitter, stuck anomaly types with property-aware category-tuned behavior
- **Signal composition**: periodic, trend, Gaussian noise generators with configurable parameters
- **Pattern matching**: property name pattern matching for 12+ device types (temperature, humidity, pressure, etc.)
- **Tag-based correlation**: device correlation via EnvironmentContext tag matching
- **Simulated device module**: scaffolding for anomaly, correlation, patterns, and signal sub-modules

### Added — Skills & Tools

- **GetSkillTool**: on-demand skill loading from compact skill index
- **SearchResourcesTool**: resource search across workspace
- **KnowledgeTool**: knowledge graph query capability
- **Skill index**: frontmatter-parsed skill catalog with glob-based capability matching

### Fixed

- **Dynamic refresh**: heartbeat loop now re-reads tasks and TrustConfig on each tick instead of snapshotting at startup
- **Shutdown coordination**: retry_with_backoff tasks check AtomicBool, preventing orphaned tasks after shutdown
- **Regex cache**: JSON fence regex uses std::sync::LazyLock, avoiding per-call Regex::new allocation
- **ChatCompleted dead code**: self-referential events now documented with explanatory comments; ChatCompleted reflection handled directly in chat/service.rs
- **ReflectionFailed**: now published to EventBus for observability (previously silently dropped)

### Internal

- **56 unit tests** in tinyiothub-ai (Orchestrator callbacks, EventBus publisher, tool trust, memory reflection, skills parsing)
- Removed `self_healing` module (replaced by AI heartbeat subsystem)
- Removed `reflection/` analyzers (simplified to single MemoryService pipeline)

## [0.4.1] - 2026-06-15

### Added

- **AI event integration design spec**: architecture for autonomous AI alarm processing channel, using AlarmService Hook + AutonomousAgentRunner + agent_actions audit log

## [0.4.2] - 2026-06-12

### Added — Alarm System

- **Alarm center page**: industrial control room design with real-time status filter (Active/Acknowledged/Resolved), alarm level indicators, and batch operations
- **Alarm rules engine**: 5 condition types — Threshold, Range, Change (increase/decrease/any), Duration (sustained condition), Composite (AND/OR/NOT)
- **Alarm rules management UI**: create/edit/delete rules per device with condition builder, notification config, and enable/disable toggle
- **Auto-resolve**: alarms auto-resolve when property values return to normal range, with `resolution_type='auto_resolved'` metadata
- **Rule engine**: evaluates property change events against enabled rules, respects workspace scoping and device-level rules
- **Notification dispatch**: Email/SMS/Webhook channel support with per-rule notification config and suppress duration

### Added — Alarm Operations

- **Acknowledge & resolve**: single and batch operations with user attribution and resolution type tracking (Fixed/FalseAlarm/Ignored/AutoResolved)
- **Suppress duplicates**: prevents repeated alarms for the same device+rule while one is still active
- **Oscillation throttle**: DashMap-based per-rule throttle with configurable suppress duration to prevent alarm storms
- **Duration tracking**: sustained-condition evaluation with auto-cleanup of stale tracking entries

### Fixed

- **FK constraint on `resolved_by`**: set to NULL for auto-resolve to avoid `FOREIGN KEY (resolved_by) REFERENCES users(id)` violation — no "system" user exists
- **Workspace filter in batch update**: skip workspace subquery when `workspace_id` is empty to prevent FK errors on unassigned devices
- **Memory leak**: `duration_first_seen` DashMap now cleaned with `retain()` to remove entries older than 24 hours
- **Duplicate AlarmRepository eliminated**: all callers now use shared `Arc<dyn AlarmRepository>` trait object, `AlarmRepositoryImpl` removed

### Changed

- **Device detail alarm tab**: shows device-level alarms with client-side filtering
- **Alarm list**: populated `device_name` via batch device lookup, uses `display_name` over `name`
- **Datetime parsing**: robust multi-format parser (RFC3339, SQLite, ISO 8601 without timezone)
- **Legacy condition support**: backward-compatible parsing of `{"operator":"gt","value":85}` format

### Internal

- 66 alarm-related tests (rule engine unit tests + integration tests)
- FK constraints added to integration test schema matching production
- Database migrations: `resolution_type` column, relaxed FK constraints on alarm rules, `notification_config` column

## [0.4.0] - 2026-05-28

### Added — Workspace Resource Management

- **Workspace resources CRUD**: SQLite-backed storage with `workspace_resources` table, composite indexes, and full-text search
- **Resource types**: scene, device_model, image, document — with metadata, tags, and file path tracking
- **REST API**: `POST/GET/PUT/DELETE /workspaces/{id}/resources` with tenant isolation, plus `GET /workspaces/{id}/resources/search` with relevance-scored keyword search
- **Semantic search**: multi-keyword search across name, description, and JSON tags with `UNION ALL` + `SUM(relevance)` deduplication

### Added — Scene3D A2UI Component

- **Scene3D LitElement**: Three.js-powered 3D building visualization with GLTF/GLB model loading, OrbitControls, and auto-fit camera
- **Device markers**: overlay markers with status colors (online/offline/warning/error), click-to-select, and floor-based filtering
- **Floor management**: configurable floor buttons with clipping-plane-based floor cut visualization
- **A2UI catalog registration**: Scene3D registered as `scene3d` component kind with full canvas tool description

### Added — A2UI Catalog Expansion

- **10 new catalog components**: CheckBox, ChoicePicker, DateTimeInput, Icon, Image, List, Modal, Slider, Tabs, TextField
- **DeviceCard enhancements**: device type-to-icon mapping, signal strength bars, relative time formatting ("刚刚", "N 分钟前")
- **ProgressIndicator**: improved styling and animation

### Added — Agent Tooling

- **`search_workspace_resources` tool**: natural language search for workspace multimedia resources, registered with dependency injection via `Arc<WorkspaceService>`
- **Canvas tool catalog**: expanded to 27 component kinds with complete Scene3D parameter schema

### Fixed

- **Search relevance**: fixed `UNION ALL` duplicate rows by wrapping with `GROUP BY id` and `SUM(relevance)`
- **Database indexing**: added composite `idx_resources_workspace_type` index for efficient type-filtered queries
- **ResizeObserver leak**: cleared observer reference on Scene3D dispose to prevent stale references on retry

### Changed — Workspace UI Redesign

- **Process log panel**: collapsible sections with message-card layout — user bubbles vs AI cards, visually distinct roles
- **Collapsible thinking**: thinking/reasoning content folded by default with expand/collapse toggle and chevron animation
- **Collapsible tool execution**: tool calls show name + status indicator (spinner for in-progress, checkmark for done), expandable to reveal args/results
- **Event-driven updates**: replaced 100ms polling with `onChange` callback on ChatState, reducing CPU usage
- **Glass panel refinement**: `color-mix()` backgrounds with `backdrop-filter`, highlight border, depth shadows for floating panels
- **Empty state redesign**: SVG icons with title, hint text, and clickable example prompt chips for both stage and insight panels
- **Title redesign**: uppercase 13px with accent dot glow and letter-spacing
- **Responsive insight panel**: width uses `clamp(320px, 28vw, 420px)` for viewport-aware sizing
- **Compose bar**: centered single-line glass input with send/abort buttons
- **Scene3D color alignment**: status marker colors now read from CSS variables (`--ok`, `--muted`, `--warn`, `--danger`)

---

## [0.3.0] - 2026-05-21

### Added — AI Agent v0.3

- **Capability-based architecture**: AgentPool, ConfigService, ToolService, ChatService replacing monolithic Agent
- **AgentPool**: lazy agent creation, idle cleanup (30min timeout), DashMap-based concurrent cache
- **ToolService**: MCP tool catalog with `tool_label()` / `tool_group()`, CanvasTool for A2UI, denylist-based tool filtering
- **ConfigService**: DB-backed AgentRuntimeConfig with `AgentConfig` strong-typed struct, hot-reload on next chat
- **SessionKey**: unified `agent:<agentId>:<mainKey>` format with workspace verification

### Added — Agent Workspace & Identity

- Workspace settings tab: SOUL.md, IDENTITY.md, TOOLS.md per-workspace file editing
- Simplified identity model: persona_preset / system_prompt deprecated, SOUL.md as single source of truth
- persona_layer removed from prompt builder — workspace files directly injected
- 4 Chinese workspace template files with comprehensive content

### Added — Agent Self-Evolution (Reflection Engine)

- **tinyiothub-memory crate**: MemoryStore trait, AgentMemory types with zone/confidence/tags/effectiveness
- **Memory Dashboard**: Lit 3 frontend with tabbed layout, search, zone filter, load/supersede/delete
- **Reflection Pipeline**: Analyzer trait + JoinSet-based parallel execution
- **MemoryAnalyzer**: LLM-driven memory extraction from conversation turns
- **SkillAnalyzer**: skill gap detection from workspace prompt files
- **SecurityAnalyzer**: prompt injection detection in conversation context
- **ReflectionService**: micro_reflect (post-turn) + compile_profile (summary) + metrics
- **NotificationService**: SSE broadcast for skill discovery and memory changes
- **Reference detection**: sliding-window probe with 20-char min length guard
- **Superseded filter**: SQL-level transitive closure pushdown with index
- **Rate limiting**: Semaphore-based max-concurrency (default 3) on reflection calls
- DB migrations: `agent_memories`, `reflection_queue`, `reflection_log` tables

### Added — Engineering

- **Justfile**: 18 standardized recipes (fmt, lint, test, ci, ci-full, build, web-*)
- **Git hooks**: pre-commit (gitleaks), pre-push (fmt + clippy + test quality gate)
- **GitHub Issue templates**: YAML forms for bug_report and feature_request
- **CI improvements**: concurrency control (`cancel-in-progress`), architecture check path fix
- **AGENTS.md**: ~230-line cross-tool project instructions (stability tiers, risk tiers, anti-patterns, dev-operational contracts)
- **CLAUDE.md**: slimmed to Claude Code-specific behavior guidelines + skill routing
- **github-pr skill**: project-level Claude Code skill for PR creation and update
- Project cleanup: 7000+ lines of dead code removed, stale paths updated, `.gitignore` hardened

### Changed
- `ApiResponseBuilder` moved to `tinyiothub-web` crate
- Repository implementations migrated from `cloud/src/shared/` to `tinyiothub-storage` crate
- Module structure: `cloud/src/modules/<module>/{types,service,handler/}` three-layer convention
- MQTT default credentials changed to `tinyiothub` / `tinyiothub.123`

### Fixed
- CI frontend architecture check path resolution when running from `web/` working directory
- Orphaned CSS properties in `home.css` causing frontend build failure
- Agent workspace tab infinite loading from stale render state
- Double `/api/v1` prefix in memory API handlers
- `record_reference` race condition: atomic put + load_count increment
- `resolve_queue_item` authorization bypass in reflection queue

## [0.2.1] - 2026-05-11

### Added
- Frontend marketplace UI with templates/drivers tabs, search, pagination, and install flow
- Driver health dashboard frontend with real-time status display
- Device export-as-template and clone actions in device list UI
- Tabbed template detail modal (basic/properties/commands/deviceInfo)
- Integration tests for marketplace and driver-health handlers

### Fixed
- Driver health status now reflects real `ref_count` (active/idle) instead of hardcoded "active"
- Path traversal prevention in marketplace driver/template installation (`sanitize_filename`)
- URL query parameter encoding in marketplace proxy handlers
- Marketplace CSS extracted from inline `<style>` to standalone stylesheet

## [0.2.0] - 2026-05-08

### Added
- C FFI driver hot-loading with `libloading`, `DynamicDeviceDriver`, and `DriverRegistry`
- Per-workspace driver isolation in `DriverRegistry` with `WorkspaceRegistry`
- Driver rehydration on startup from `driver_installations` database records
- `TemplateExporter` — export existing device as reusable `DeviceTemplate`
- `MarketplacePublisher` — publish device templates to marketplace.tinyiothub.com
- `/api/v1/devices/{id}/export-template` endpoint
- `/api/v1/devices/{id}/clone` endpoint
- `/api/v1/marketplace/publish/template` endpoint
- Driver health dashboard module with `/api/v1/driver-health/drivers` endpoint
- Workspace-scoped driver preference support via `workspace_driver_preferences` table
- Driver installation tracking with `driver_installations` table
- Integration test for `DriverRegistry` workspace isolation

### Fixed
- Export-template description handling (plain string vs JSON object)
- Removed raw SQL UPDATE from handler by adding `workspace_id` to `CreateDeviceTemplateRequest`
- Localized marketplace handler error messages to Chinese
- Registry write lock now released between rehydration iterations
- Removed redundant `driver_registry` field from `AppState` (uses global singleton)

## [0.1.3] - 2026-05-07

### Fixed
- Consistent workspace resolution across monitoring and auth handlers (#30)
- Role repository column name mismatch: `IsAdministrator` -> `is_administrator` (#37)
- Security config persistence deduplicated through `SecureEventService` layer (#40)
- Silent failure in `update_security_config` handler — now routes through service (#39)
- `sysinfo::System` cached in `AppState` to avoid per-request allocation (#42)
- Health check uses `count_devices()` instead of loading full device list (#38)
- Removed dead product handler tests from test suite (#37)

### Added
- Role permission handler tests with real permission IDs from migrations (#44)
- Monitoring handler tests for health endpoints with workspace seeding (#43)
- Admin gate tests for system metrics endpoint (#44)
- `SecureEventService.update_config()` and `save_config_to_db()` for atomic config updates

