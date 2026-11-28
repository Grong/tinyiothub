# 物管理

「物」(Thing) 是 TinyIoTHub 对物理或虚拟对象的统一抽象：设备、空间、产线、楼宇都是物。设备是默认的物类型。

管理面统一走 `/api/v1/things`；运行时数据面（属性值、追踪、性能、状态）走 `/api/v1/things/admin/{id}/...`。

## 物的类型

| `thing_type` | 说明 | 有连接状态 |
|---|---|---|
| `device` | 设备（默认） | 是 |
| `space` | 空间（房间、楼层、区域） | 否 |
| `line` | 产线 | 否 |
| `building` | 楼宇 | 否 |

非设备物用于组织层级和聚合告警；它们不需要驱动。

## 创建物

### 通过向导

1. 登录后进入「物管理 → 物列表」(`/things`)。
2. 点击「新建物」。
3. 选择物模板（内置模板或市场安装的模板）。
4. 填写：
   - 物名称（workspace 内唯一）；
   - `thing_type`；
   - 父节点（可选，用于层级）；
   - 驱动与驱动参数（仅设备）。
5. 保存。

### 通过 API

```http
POST /api/v1/things
Authorization: Bearer <token>
Content-Type: application/json

{
  "name": "3F-空调机组-01",
  "thing_type": "device",
  "parent_id": "floor-3-id",
  "driver_name": "simulator",
  "tags": "3号楼,空调"
}
```

### 通过 DTDL / WoT

```http
POST /api/v1/things/import/dtdl
POST /api/v1/things/import/wot
```

导入会创建或复用物模板/物定义；导出：

```http
GET /api/v1/things/templates/{id}/export/dtdl
```

## 层级树

`parent_id` 构成树，删除父节点受 RESTRICT 约束（有子节点时不能删）。

查看子树：

```http
GET /api/v1/things/{id}/tree?depth=3
```

物层级用于：

- 按楼宇/楼层组织设备；
- 告警按父节点聚合；
- Assistant 用 `get_thing_tree` 理解空间结构；
- 场景 3D 视图按树渲染。

## 标签与坐标

- `tags` 是扁平多维度分类，适合「3号楼」「消防」「关键设备」这类横切维度。
- 视频/空间关联会用位置标签；标签本身不形成层级。
- 位置坐标通过 `GET/PUT /api/v1/things/{id}/position` 读写，用于地图/3D 场景。

## 物详情

打开 `/things/{id}`，详情页包含：

| Tab | 内容 |
|---|---|
| 属性 | 当前值、历史、单位、只读/可写、派生表达式 |
| 动作 | 可调用动作、参数、最近执行结果 |
| 事件 | 该物的事件流 |
| 告警 | 告警记录与规则 |
| 知识 | 挂载的知识资源与物摘要 |

相关 API：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v1/things/{id}` | 物详情 |
| `GET` | `/api/v1/things/{id}/profile` | 物画像（属性/事件/动作/知识 + 摘要） |
| `GET` | `/api/v1/things/{id}/ontology` | 本体定义 |
| `GET` | `/api/v1/things/{id}/tree` | 子树 |
| `PUT` | `/api/v1/things/{id}` | 更新 |
| `DELETE` | `/api/v1/things/{id}` | 删除 |

## 属性、动作、事件

### 属性

运行时数据面：

```http
GET  /api/v1/things/admin/{id}/properties
POST /api/v1/things/admin/{id}/properties
PUT  /api/v1/things/admin/{id}/properties/{property_id}
PUT  /api/v1/things/admin/{id}/properties/{property_id}/value
```

属性可以是：

- 遥测值（由驱动/网关写入）；
- 可写设定值；
- 派生值（表达式计算）。

### 动作

管理面叫 `actions`，传输层仍叫 command：

```http
POST /api/v1/things/{id}/actions/{action_name}/invoke
POST /api/v1/things/{id}/actions/{action_name}/confirm
```

`invoke` 在需要确认时返回待确认信息；`confirm` 执行已确认动作。Assistant 调用设备动作时走同一套安全层：policy → approval → Effect → 回读验证。

### 事件

设备事件上报：

```
thing/{thing_id}/event/{event_name}
```

事件进入统一 `events` 表，可在「事件日志」或 `GET /api/v1/events` 查看。

## 知识资源

物可以挂载知识资源（文档、手册、图纸等），供 Assistant 用 `search_knowledge` / `read_document` / `read_device_knowledge` 检索。

```http
GET    /api/v1/things/resources/unassigned
POST   /api/v1/things/{id}/resources
DELETE /api/v1/things/{id}/resources/{rid}
```

工作区级资源：

```http
GET  /api/v1/workspaces/{id}/resources
POST /api/v1/workspaces/{id}/resources
POST /api/v1/workspaces/{id}/resources/upload
```

物画像中的 LLM 摘要会懒计算（带超时、单飞去重、用户文档 fencing）；摘要失败不影响物本身。

## 删除物

> 删除物会删除关联属性、事件、资源绑定等数据；有子节点时删除会被拒绝。

建议先：

1. 解除子节点或迁移父节点；
2. 导出需要的模板/数据；
3. 确认没有正在执行的 Job / Watch 引用。

## Assistant 如何使用物

Agent 不直接把物列表塞进 system prompt，而是通过工具消费：

| 工具 | 用途 |
|---|---|
| `list_devices` | 按类型/父节点/标签/关键词发现物 |
| `get_device_profile` | 读取物档案 |
| `read_device` | 读取属性/状态/图片 Source |
| `read_device_knowledge` | 读取知识文档 |
| `get_thing_tree` | 读取层级树 |
| `set_device` / `call_device` | 写属性 / 调动作（走安全层） |

## 延伸阅读

- [Harness 模型](/guide/harness)
- [驱动管理](/guide/drivers)
- [告警管理](/guide/alarms)
- [REST API](/api/)
