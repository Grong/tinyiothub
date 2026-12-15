// 1. list_things — list things in workspace (paginated)

use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use tinyiothub_agent::port::attribution::{Attributable, Role, ToolKind};
use tinyiothub_agent::port::tool::{Tool, ToolResult};

use super::{clamp_limit, tool_err, tool_ok};
use crate::domains::thing::{service::ThingService, types::ListThingsParams};

pub struct ListThingsTool {
    pub(super) thing_service: Arc<ThingService>,
    pub(super) workspace_id: String,
}

impl Attributable for ListThingsTool {
    fn role(&self) -> Role {
        Role::Tool(ToolKind::Search)
    }
    fn alias(&self) -> &str {
        self.name()
    }
}

#[async_trait]
impl Tool for ListThingsTool {
    fn name(&self) -> &str {
        "list_things"
    }

    fn description(&self) -> &str {
        "列出工作空间内的物（Things）。支持按类型(device/space/line/building)、\
         父节点ID、标签和关键词(q)筛选，支持分页(limit/offset)。\
         当你需要了解工作空间中有哪些设备、空间、产线或建筑时使用此工具。"
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "thingType": {
                    "type": "string",
                    "description": "物类型筛选: device, space, line, building"
                },
                "parentId": {
                    "type": "string",
                    "description": "父节点ID，仅返回该节点下的直接子节点"
                },
                "tags": {
                    "type": "string",
                    "description": "按标签筛选（逗号分隔）"
                },
                "q": {
                    "type": "string",
                    "description": "关键词，模糊匹配名称和描述"
                },
                "limit": {
                    "type": "integer",
                    "description": "返回数量上限（默认50，最大200）",
                    "default": 50
                },
                "offset": {
                    "type": "integer",
                    "description": "分页偏移量（默认0）",
                    "default": 0
                }
            }
        })
    }

    async fn execute(&self, args: Value) -> anyhow::Result<ToolResult> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Input {
            // alias：提案/报告的 parameters 常随模板写成蛇形键。
            #[serde(alias = "thing_type")]
            thing_type: Option<String>,
            #[serde(alias = "parent_id")]
            parent_id: Option<String>,
            tags: Option<String>,
            q: Option<String>,
            limit: Option<u32>,
            offset: Option<u32>,
        }

        let input: Input = serde_json::from_value(args).map_err(|e| anyhow::anyhow!("参数解析失败: {}", e))?;

        let limit = clamp_limit(input.limit, 50, 200);
        let offset = input.offset.unwrap_or(0);

        let params = ListThingsParams {
            thing_type: input.thing_type,
            parent_id: input.parent_id,
            tags: input.tags,
            q: input.q,
            limit: Some(limit),
            offset: Some(offset),
        };

        match self.thing_service.list_things(&self.workspace_id, &params).await {
            Ok(result) => tool_ok(result),
            Err(e) => tool_err(e.to_string()),
        }
    }
}

/// Compact device listing: id/name/status/zone/alarmCount only. Full detail
/// stays in `get_device_profile`; pagination is preserved (default limit 20).
pub struct ListDevicesTool {
    pub(super) thing_service: Arc<ThingService>,
    pub(super) workspace_id: String,
}

impl Attributable for ListDevicesTool {
    fn role(&self) -> Role {
        Role::Tool(ToolKind::Search)
    }
    fn alias(&self) -> &str {
        self.name()
    }
}

#[async_trait]
impl Tool for ListDevicesTool {
    fn name(&self) -> &str {
        "list_devices"
    }

    fn description(&self) -> &str {
        "列出工作区内的设备（紧凑投影：id/name/status/zone/alarmCount，limit 默认 10、最大 20；更多用 offset）。详情用 get_device_profile，告警用 alarm_list。"
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "thingType": { "type": "string", "description": "device, space, line, building" },
                "parentId": { "type": "string", "description": "父节点 ID（可选）" },
                "q": { "type": "string", "description": "名称/描述关键词" },
                "tags": { "type": "string", "description": "标签（逗号分隔）" },
                "limit": { "type": "integer", "default": 10, "maximum": 20 },
                "offset": { "type": "integer", "default": 0 }
            }
        })
    }

    async fn execute(&self, args: Value) -> anyhow::Result<ToolResult> {
        let mut args = args;
        if let Some(object) = args.as_object_mut() {
            if object.get("limit").is_none() {
                object.insert("limit".to_string(), json!(10));
            }
            if object
                .get("limit")
                .and_then(Value::as_u64)
                .is_some_and(|limit| limit > 20)
            {
                object.insert("limit".to_string(), json!(20));
            }
        }
        let inner = ListThingsTool {
            thing_service: self.thing_service.clone(),
            workspace_id: self.workspace_id.clone(),
        };
        let listed = inner.execute(args).await?;
        if !listed.success {
            return Ok(listed);
        }
        let value: Value =
            serde_json::from_str(&listed.output).map_err(|error| anyhow::anyhow!("list_devices output: {error}"))?;
        let items = value
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let ids: Vec<String> = items
            .iter()
            .filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        let counts = self.thing_service.active_alarm_counts(&ids).await;
        let payload = json!({
            "items": project_devices(&items, &counts),
            "total": value.get("total").cloned().unwrap_or(Value::Null),
            "limit": value.get("limit").cloned().unwrap_or(Value::Null),
            "offset": value.get("offset").cloned().unwrap_or(Value::Null),
            "note": "紧凑投影；详情用 get_device_profile，告警列表用 alarm_list。",
        });
        Ok(ToolResult {
            success: true,
            output: payload.to_string(),
            error: None,
            attachments: vec![],
        })
    }
}

fn project_devices(items: &[Value], counts: &std::collections::HashMap<String, u32>) -> Vec<Value> {
    items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?;
            let name = item
                .get("displayName")
                .and_then(Value::as_str)
                .or_else(|| item.get("name").and_then(Value::as_str))
                .unwrap_or("");
            let status = item
                .get("status")
                .and_then(Value::as_str)
                .or_else(|| item.get("summaryStatus").and_then(Value::as_str))
                .or_else(|| item.get("health").and_then(Value::as_str))
                .unwrap_or("");
            let mut row = json!({"id": id, "name": name, "status": status});
            if let Some(online) = item.get("online").and_then(Value::as_bool) {
                row["online"] = json!(online);
            }
            if let Some(zone) = zone_of(item) {
                row["zone"] = json!(zone);
            }
            if item.get("thingType").and_then(Value::as_str) == Some("device") {
                row["alarmCount"] = json!(counts.get(id).copied().unwrap_or(0));
            }
            Some(row)
        })
        .collect()
}

fn zone_of(item: &Value) -> Option<&str> {
    let breadcrumb = item.get("breadcrumb").and_then(Value::as_array)?;
    let parent = breadcrumb
        .len()
        .checked_sub(2)
        .and_then(|index| breadcrumb.get(index))?;
    parent.get("name").and_then(Value::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_devices_keeps_only_the_compact_fields() {
        let items = vec![json!({
            "id": "d1",
            "name": "cam_a",
            "displayName": "入口摄像头",
            "thingType": "device",
            "summaryStatus": "ok",
            "ontologySummary": "long summary",
            "tags": [{"id": "t1", "name": "tag"}],
            "breadcrumb": [
                {"id": "root", "name": "工厂"},
                {"id": "zone", "name": "入口"},
                {"id": "d1", "name": "cam_a"}
            ]
        })];
        let mut counts = std::collections::HashMap::new();
        counts.insert("d1".to_string(), 2u32);
        let rows = project_devices(&items, &counts);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "d1");
        assert_eq!(rows[0]["name"], "入口摄像头");
        assert_eq!(rows[0]["status"], "ok");
        assert_eq!(rows[0]["zone"], "入口");
        assert_eq!(rows[0]["alarmCount"], 2);
        assert!(rows[0].get("ontologySummary").is_none());
        assert!(rows[0].get("tags").is_none());
    }
}
