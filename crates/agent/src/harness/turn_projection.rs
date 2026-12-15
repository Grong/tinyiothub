//! Replayable turn projection.
//!
//! The runner emits session events; this fold reconstructs the stable turn
//! phase and agenda from those events. It performs no I/O and can be used by a
//! snapshot cache or a replay test.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::turn_state::{AgendaItem, AgendaStatus, TurnPhase};

/// One projected todo item. The status vocabulary matches the model-facing
/// todo tool (`pending` / `in_progress` / `completed`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectedTodoStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectedTodo {
    pub content: String,
    pub status: ProjectedTodoStatus,
}

/// One tool result attributed to the skill that was active when it landed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectedEvidence {
    pub item_key: String,
    pub seq: i64,
    pub tool: String,
}

/// Session events that are harness plumbing, never evidence of work.
const HARNESS_TOOLS: &[&str] = &["get_skill", "complete_skill", "todo_write", "ask_user"];

/// Current projection of one turn, advanced by session events in seq order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnProjection {
    pub turn_id: Option<String>,
    pub phase: TurnPhase,
    pub agenda: Vec<AgendaItem>,
    pub todos: Vec<ProjectedTodo>,
    pub last_seq: i64,
    /// Tool results attributed to the active skill (P0 evidence report).
    #[serde(default)]
    pub evidence: Vec<ProjectedEvidence>,
    /// Seq at which each skill became the active one.
    #[serde(default)]
    pub item_started: BTreeMap<String, i64>,
}

impl Default for TurnProjection {
    fn default() -> Self {
        Self {
            turn_id: None,
            phase: TurnPhase::Planning,
            agenda: Vec::new(),
            todos: Vec::new(),
            last_seq: 0,
            evidence: Vec::new(),
            item_started: BTreeMap::new(),
        }
    }
}

impl TurnProjection {
    /// Apply one event. Events outside the turn projection are ignored.
    pub fn apply(&mut self, seq: i64, event_type: &str, payload: &Value) -> bool {
        if seq <= self.last_seq {
            return false;
        }
        let changed = match event_type {
            "turn/start" => {
                self.turn_id = payload.get("turnId").and_then(Value::as_str).map(str::to_string);
                self.phase = TurnPhase::Planning;
                self.todos.clear();
                true
            }
            "agenda/set" | "agenda/update" => self.apply_agenda(payload),
            "skill/loaded" => self.apply_skill_loaded(seq, payload),
            "skill/completed" => self.apply_skill_completed(payload),
            "tool/result" => self.apply_tool_result(seq, payload),
            "todo/write" => self.apply_todos(payload),
            "step/start" => {
                self.phase = TurnPhase::Executing;
                true
            }
            "turn/incomplete" => {
                self.phase = TurnPhase::Verifying;
                true
            }
            "turn/end" => {
                self.phase = match payload.get("outcome").and_then(Value::as_str) {
                    Some("completed") => TurnPhase::Completed,
                    Some("partial") => TurnPhase::Partial,
                    Some("cancelled") => TurnPhase::Cancelled,
                    _ => TurnPhase::Failed,
                };
                true
            }
            _ => false,
        };
        if changed {
            self.last_seq = seq;
        }
        changed
    }

    fn apply_todos(&mut self, payload: &Value) -> bool {
        let Some(items) = payload.get("todos").and_then(Value::as_array) else {
            return false;
        };
        self.todos = items
            .iter()
            .filter_map(|item| {
                let record = item.as_object()?;
                let content = record.get("content")?.as_str()?.to_string();
                let status = match record.get("status")?.as_str()? {
                    "in_progress" => ProjectedTodoStatus::InProgress,
                    "completed" => ProjectedTodoStatus::Completed,
                    _ => ProjectedTodoStatus::Pending,
                };
                Some(ProjectedTodo { content, status })
            })
            .collect();
        self.phase = TurnPhase::Executing;
        true
    }

    /// A skill load starts its agenda item (ad-hoc skills outside the agenda
    /// are ignored: the plan only tracks planned work).
    fn apply_skill_loaded(&mut self, seq: i64, payload: &Value) -> bool {
        let Some(name) = payload.get("name").and_then(Value::as_str) else {
            return false;
        };
        let Some(item) = self.agenda.iter_mut().find(|item| item.key == name) else {
            return false;
        };
        if item.status == AgendaStatus::InProgress {
            return false;
        }
        item.status = AgendaStatus::InProgress;
        self.item_started.entry(name.to_string()).or_insert(seq);
        self.phase = TurnPhase::Executing;
        true
    }

    /// A settled skill closes its agenda item; duplicate completions are
    /// idempotent (the runner used to emit an auto-settle after complete_skill).
    fn apply_skill_completed(&mut self, payload: &Value) -> bool {
        let Some(name) = payload
            .get("name")
            .or_else(|| payload.get("skillId"))
            .and_then(Value::as_str)
        else {
            return false;
        };
        let status = match payload.get("status").and_then(Value::as_str) {
            Some("skipped") => AgendaStatus::Skipped,
            Some("blocked") => AgendaStatus::Blocked,
            _ => AgendaStatus::Completed,
        };
        let Some(item) = self.agenda.iter_mut().find(|item| item.key == name) else {
            return false;
        };
        if item.status == status {
            return false;
        }
        item.status = status;
        true
    }

    /// Attribute a successful work tool result to the active item.
    fn apply_tool_result(&mut self, seq: i64, payload: &Value) -> bool {
        let Some(tool) = payload.get("tool").and_then(Value::as_str) else {
            return false;
        };
        if HARNESS_TOOLS.contains(&tool) {
            return false;
        }
        if payload
            .get("result")
            .and_then(Value::as_str)
            .is_some_and(|result| result.trim_start().starts_with("{\"success\":false"))
        {
            return false;
        }
        let Some(active) = self
            .agenda
            .iter()
            .find(|item| item.status == AgendaStatus::InProgress)
            .map(|item| item.key.clone())
        else {
            return false;
        };
        self.evidence.push(ProjectedEvidence {
            item_key: active,
            seq,
            tool: tool.to_string(),
        });
        true
    }

    fn apply_agenda(&mut self, payload: &Value) -> bool {
        let Some(items) = payload.get("items").and_then(Value::as_array) else {
            return false;
        };
        let parsed = items
            .iter()
            .filter_map(|item| {
                let record = item.as_object()?;
                let key = record.get("key")?.as_str()?.to_string();
                let label = record.get("label")?.as_str()?.to_string();
                let status = match record.get("status")?.as_str()? {
                    "in_progress" => AgendaStatus::InProgress,
                    "completed" => AgendaStatus::Completed,
                    "skipped" => AgendaStatus::Skipped,
                    "blocked" => AgendaStatus::Blocked,
                    _ => AgendaStatus::Pending,
                };
                Some(AgendaItem { key, label, status })
            })
            .collect::<Vec<_>>();
        if parsed.is_empty() {
            return false;
        }
        self.agenda = parsed;
        if self.agenda.iter().any(|item| item.status == AgendaStatus::InProgress) {
            self.phase = TurnPhase::Executing;
        }
        true
    }
}

impl TurnProjection {
    /// The skill currently holding the floor, if any.
    pub fn active_item(&self) -> Option<&AgendaItem> {
        self.agenda.iter().find(|item| item.status == AgendaStatus::InProgress)
    }

    /// Items that have not reached a terminal status.
    pub fn pending_items(&self) -> Vec<&AgendaItem> {
        self.agenda.iter().filter(|item| !item.status.is_terminal()).collect()
    }

    /// Outcome implied by the agenda alone: every item terminal means done.
    pub fn agenda_outcome(&self) -> &'static str {
        if self.agenda.is_empty() {
            "no-agenda"
        } else if self.pending_items().is_empty() {
            "completed"
        } else {
            "partial"
        }
    }

    /// Whether an item settled as Completed has at least one evidence event
    /// after it started. This is the P1 invariant, measured here (P0 report).
    pub fn completed_without_evidence(&self) -> Vec<&AgendaItem> {
        self.agenda
            .iter()
            .filter(|item| item.status == AgendaStatus::Completed)
            .filter(|item| {
                let Some(start) = self.item_started.get(&item.key) else {
                    return true;
                };
                !self
                    .evidence
                    .iter()
                    .any(|evidence| evidence.item_key == item.key && evidence.seq > *start)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn folds_agenda_updates_and_terminal_status() {
        let mut projection = TurnProjection::default();
        projection.apply(1, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(
            2,
            "agenda/set",
            &json!({"items": [
                {"key": "inspection", "label": "巡检", "status": "pending"},
                {"key": "energy", "label": "节能", "status": "pending"}
            ]}),
        );
        projection.apply(
            3,
            "agenda/update",
            &json!({"items": [
                {"key": "inspection", "label": "巡检", "status": "completed"},
                {"key": "energy", "label": "节能", "status": "in_progress"}
            ]}),
        );
        projection.apply(
            4,
            "todo/write",
            &json!({"todos": [
                {"content": "扫描告警", "status": "completed"},
                {"content": "生成摘要", "status": "in_progress"}
            ]}),
        );
        projection.apply(5, "turn/end", &json!({"outcome": "partial"}));

        assert_eq!(projection.turn_id.as_deref(), Some("t1"));
        assert_eq!(projection.phase, TurnPhase::Partial);
        assert_eq!(projection.agenda[0].status, AgendaStatus::Completed);
        assert_eq!(projection.agenda[1].status, AgendaStatus::InProgress);
        assert_eq!(projection.todos[0].content, "扫描告警");
        assert_eq!(projection.todos[1].status, ProjectedTodoStatus::InProgress);
        assert_eq!(projection.last_seq, 5);
    }

    #[test]
    fn skill_events_drive_status_and_attribute_evidence() {
        let mut projection = TurnProjection::default();
        projection.apply(1, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(
            2,
            "agenda/set",
            &json!({"items": [
                {"key": "inspection", "label": "巡检", "status": "pending"},
                {"key": "energy-saving", "label": "节能分析", "status": "pending"}
            ]}),
        );
        projection.apply(3, "skill/loaded", &json!({"name": "inspection"}));
        projection.apply(4, "tool/result", &json!({"tool": "read_device", "result": "{}"}));
        projection.apply(5, "tool/result", &json!({"tool": "todo_write", "result": "{}"}));
        projection.apply(
            6,
            "tool/result",
            &json!({"tool": "call_device", "result": "{\"success\":false,\"error\":\"denied\"}"}),
        );
        projection.apply(
            7,
            "skill/completed",
            &json!({"name": "inspection", "status": "completed"}),
        );
        projection.apply(8, "skill/loaded", &json!({"name": "energy-saving"}));
        projection.apply(
            9,
            "skill/completed",
            &json!({"name": "energy-saving", "status": "skipped"}),
        );

        assert_eq!(projection.agenda[0].status, AgendaStatus::Completed);
        assert_eq!(projection.agenda[1].status, AgendaStatus::Skipped);
        assert_eq!(projection.evidence.len(), 1, "only successful work tools count");
        assert_eq!(projection.evidence[0].item_key, "inspection");
        assert_eq!(projection.agenda_outcome(), "completed");
        assert!(projection.completed_without_evidence().is_empty());
    }

    #[test]
    fn completion_without_evidence_is_reported() {
        let mut projection = TurnProjection::default();
        projection.apply(1, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(
            2,
            "agenda/set",
            &json!({"items": [{"key": "inspection", "label": "巡检", "status": "pending"}]}),
        );
        projection.apply(3, "skill/loaded", &json!({"name": "inspection"}));
        projection.apply(
            4,
            "skill/completed",
            &json!({"name": "inspection", "status": "completed"}),
        );

        let missing = projection.completed_without_evidence();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].key, "inspection");
    }

    #[test]
    fn unstarted_items_stay_pending_and_ad_hoc_skills_are_ignored() {
        let mut projection = TurnProjection::default();
        projection.apply(1, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(
            2,
            "agenda/set",
            &json!({"items": [
                {"key": "inspection", "label": "巡检", "status": "pending"},
                {"key": "video-inspection", "label": "视频巡检", "status": "pending"}
            ]}),
        );
        // An all-completed todo list must not settle the agenda.
        projection.apply(
            3,
            "todo/write",
            &json!({"todos": [{"content": "x", "status": "completed"}]}),
        );
        // A skill outside the agenda does not create an item.
        projection.apply(4, "skill/loaded", &json!({"name": "visualization"}));
        projection.apply(
            5,
            "skill/completed",
            &json!({"name": "visualization", "status": "completed"}),
        );

        assert_eq!(projection.agenda[0].status, AgendaStatus::Pending);
        assert_eq!(projection.agenda_outcome(), "partial");
        assert_eq!(projection.evidence.len(), 0);
    }

    #[test]
    fn duplicate_completion_is_idempotent() {
        let mut projection = TurnProjection::default();
        projection.apply(1, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(
            2,
            "agenda/set",
            &json!({"items": [{"key": "inspection", "label": "巡检", "status": "pending"}]}),
        );
        assert!(projection.apply(
            3,
            "skill/completed",
            &json!({"name": "inspection", "status": "completed"})
        ));
        assert!(!projection.apply(
            4,
            "skill/completed",
            &json!({"name": "inspection", "status": "completed"})
        ));
        assert_eq!(projection.agenda[0].status, AgendaStatus::Completed);
    }

    #[test]
    fn ignores_out_of_order_events() {
        let mut projection = TurnProjection::default();
        projection.apply(2, "turn/start", &json!({"turnId": "t1"}));
        assert!(!projection.apply(1, "turn/end", &json!({"outcome": "completed"})));
        assert_eq!(projection.phase, TurnPhase::Planning);
    }
}
