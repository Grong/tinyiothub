//! Open scheduled plan: the durable work order that survives turns.
//!
//! The turn projection folds one turn; this projection folds the *scheduled*
//! plan across turns, so an event wake in between cannot drop an unfinished
//! inspection round (design 2026-12-14 §3.7/§3.10, P2).
//!
//! Only `agenda/set` with `planKind == "scheduled"` starts a plan; event and
//! chat turns are ignored. Skill events apply only while the plan's own turn
//! is the current turn.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::turn_state::{AgendaItem, AgendaStatus};

/// Template identity for resume: the brief and the versions of its skills.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanTemplate {
    pub brief_hash: String,
    #[serde(default)]
    pub skills: Vec<PlanSkillVersion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSkillVersion {
    pub key: String,
    pub version: String,
}

/// A scheduled plan that may still have unfinished items.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPlan {
    pub turn_id: Option<String>,
    pub items: Vec<AgendaItem>,
    #[serde(default)]
    pub template: Option<PlanTemplate>,
    #[serde(default)]
    pub rounds: u32,
}

impl OpenPlan {
    pub fn pending_items(&self) -> Vec<&AgendaItem> {
        self.items.iter().filter(|item| !item.status.is_terminal()).collect()
    }

    /// A plan is resumable while it still has unfinished work and a template
    /// to compare against.
    pub fn is_resumable(&self) -> bool {
        self.template.is_some() && !self.pending_items().is_empty()
    }

    /// Items handed to the next attempt. Interrupted work restarts: the model
    /// must load the skill again rather than inherit half a step.
    pub fn carried_items(&self) -> Vec<AgendaItem> {
        self.items
            .iter()
            .map(|item| AgendaItem {
                key: item.key.clone(),
                label: item.label.clone(),
                status: if item.status == AgendaStatus::InProgress {
                    AgendaStatus::Pending
                } else {
                    item.status
                },
            })
            .collect()
    }
}

/// Fold state persisted as a projection snapshot (plain JSON).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPlanProjection {
    pub plan: Option<OpenPlan>,
    pub current_turn: Option<String>,
    pub last_seq: i64,
}

impl OpenPlanProjection {
    pub fn apply(&mut self, seq: i64, event_type: &str, payload: &Value) -> bool {
        if seq <= self.last_seq {
            return false;
        }
        let changed = match event_type {
            "turn/start" => {
                let turn = payload.get("turnId").and_then(Value::as_str).map(str::to_string);
                let changed = self.current_turn != turn;
                self.current_turn = turn;
                changed
            }
            "turn/end" => {
                let changed = self.current_turn.is_some();
                self.current_turn = None;
                changed
            }
            "agenda/set" => self.apply_plan(payload),
            "agenda/update" => self.apply_agenda_update(payload),
            "skill/loaded" => self.apply_skill_loaded(payload),
            "skill/completed" => self.apply_skill_completed(payload),
            _ => false,
        };
        if changed {
            self.last_seq = seq;
        }
        changed
    }

    fn apply_plan(&mut self, payload: &Value) -> bool {
        if payload.get("planKind").and_then(Value::as_str) != Some("scheduled") {
            return false;
        }
        let items = parse_items(payload);
        if items.is_empty() {
            return false;
        }
        let template = payload
            .get("template")
            .cloned()
            .and_then(|value| serde_json::from_value::<PlanTemplate>(value).ok());
        let rounds = payload.get("rounds").and_then(Value::as_u64).unwrap_or(1) as u32;
        let plan = OpenPlan {
            turn_id: payload
                .get("turnId")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| self.current_turn.clone()),
            items,
            template,
            rounds,
        };
        let changed = self.plan.as_ref() != Some(&plan);
        self.plan = Some(plan);
        changed
    }

    fn apply_agenda_update(&mut self, payload: &Value) -> bool {
        let Some(plan) = self.plan.as_mut() else {
            return false;
        };
        if payload.get("turnId").and_then(Value::as_str) != plan.turn_id.as_deref() {
            return false;
        }
        let items = parse_items(payload);
        if items.is_empty() || items == plan.items {
            return false;
        }
        plan.items = items;
        true
    }

    fn plan_owned_by_current_turn(&self) -> bool {
        self.plan
            .as_ref()
            .is_some_and(|plan| plan.turn_id.is_some() && plan.turn_id == self.current_turn)
    }

    fn apply_skill_loaded(&mut self, payload: &Value) -> bool {
        if !self.plan_owned_by_current_turn() {
            return false;
        }
        let Some(name) = payload.get("name").and_then(Value::as_str) else {
            return false;
        };
        let Some(plan) = self.plan.as_mut() else {
            return false;
        };
        let Some(item) = plan.items.iter_mut().find(|item| item.key == name) else {
            return false;
        };
        if item.status == AgendaStatus::InProgress {
            return false;
        }
        item.status = AgendaStatus::InProgress;
        true
    }

    fn apply_skill_completed(&mut self, payload: &Value) -> bool {
        if !self.plan_owned_by_current_turn() {
            return false;
        }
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
        let Some(plan) = self.plan.as_mut() else {
            return false;
        };
        let Some(item) = plan.items.iter_mut().find(|item| item.key == name) else {
            return false;
        };
        if item.status == status {
            return false;
        }
        item.status = status;
        true
    }
}

fn parse_items(payload: &Value) -> Vec<AgendaItem> {
    let Some(items) = payload.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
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
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scheduled(turn: &str, items: &[(&str, &str)]) -> (i64, &'static str, Value) {
        let items: Vec<Value> = items
            .iter()
            .map(|(key, status)| json!({"key": key, "label": key, "status": status}))
            .collect();
        (
            1,
            "agenda/set",
            json!({
                "turnId": turn,
                "planKind": "scheduled",
                "rounds": 1,
                "template": {"briefHash": "h", "skills": []},
                "items": items
            }),
        )
    }

    #[test]
    fn scheduled_plan_survives_an_intervening_event_turn() {
        let mut projection = OpenPlanProjection::default();
        let (_, kind, payload) = scheduled("t1", &[("inspection", "pending"), ("energy-saving", "pending")]);
        assert!(projection.apply(1, kind, &payload));
        projection.apply(2, "turn/start", &json!({"turnId": "t1"}));
        projection.apply(3, "skill/loaded", &json!({"name": "inspection"}));
        projection.apply(4, "turn/end", &json!({"outcome": "partial"}));

        // An event wake opens and closes its own plan; the scheduled plan stays.
        assert!(projection.apply(5, "turn/start", &json!({"turnId": "e1"})));
        projection.apply(
            6,
            "agenda/set",
            &json!({"turnId": "e1", "planKind": "event", "items": [{"key": "alarm-management", "label": "告警", "status": "pending"}]}),
        );
        projection.apply(7, "skill/loaded", &json!({"name": "alarm-management"}));
        projection.apply(8, "turn/end", &json!({"outcome": "completed"}));

        let plan = projection.plan.expect("scheduled plan is still open");
        assert_eq!(plan.turn_id.as_deref(), Some("t1"));
        assert_eq!(plan.items[0].status, AgendaStatus::InProgress);
        assert_eq!(plan.items[1].status, AgendaStatus::Pending);
        assert!(plan.is_resumable());
    }

    #[test]
    fn carried_items_restart_interrupted_work_and_keep_settled_ones() {
        let plan = OpenPlan {
            turn_id: Some("t1".into()),
            items: vec![
                AgendaItem {
                    key: "inspection".into(),
                    label: "巡检".into(),
                    status: AgendaStatus::InProgress,
                },
                AgendaItem {
                    key: "energy-saving".into(),
                    label: "节能".into(),
                    status: AgendaStatus::Completed,
                },
                AgendaItem {
                    key: "alarm-management".into(),
                    label: "告警".into(),
                    status: AgendaStatus::Skipped,
                },
            ],
            template: Some(PlanTemplate {
                brief_hash: "h".into(),
                skills: Vec::new(),
            }),
            rounds: 2,
        };
        let carried = plan.carried_items();
        assert_eq!(carried[0].status, AgendaStatus::Pending);
        assert_eq!(carried[1].status, AgendaStatus::Completed);
        assert_eq!(carried[2].status, AgendaStatus::Skipped);
        assert_eq!(plan.pending_items().len(), 1);
    }

    #[test]
    fn a_new_scheduled_plan_replaces_the_open_one() {
        let mut projection = OpenPlanProjection::default();
        let (_, kind, payload) = scheduled("t1", &[("inspection", "pending")]);
        projection.apply(1, kind, &payload);
        let (_, kind, payload) = scheduled("t2", &[("inspection", "pending"), ("energy-saving", "pending")]);
        assert!(projection.apply(2, kind, &payload));
        assert_eq!(projection.plan.unwrap().items.len(), 2);
    }

    #[test]
    fn agenda_updates_from_another_turn_are_ignored() {
        let mut projection = OpenPlanProjection::default();
        let (_, kind, payload) = scheduled("t1", &[("inspection", "pending")]);
        projection.apply(1, kind, &payload);
        projection.apply(
            2,
            "agenda/update",
            &json!({"turnId": "other", "items": [{"key": "inspection", "label": "巡检", "status": "completed"}]}),
        );
        assert_eq!(projection.plan.unwrap().items[0].status, AgendaStatus::Pending);
    }
}
