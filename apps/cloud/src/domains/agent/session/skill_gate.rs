//! Wake-turn plan gate: work tools stay blocked until the first agenda skill
//! is loaded.

use crate::domains::agent::session::skill_state::SkillState;

/// Harness tools that must stay callable before the first skill is loaded.
const SKILL_GATE_EXEMPT: &[&str] = &["get_skill", "complete_skill", "todo_write", "ask_user"];

/// Returns the skip reason when `tool` must wait for the first agenda skill.
pub fn gate_message(skills: &SkillState, session_key: &str, tool: &str) -> Option<String> {
    if SKILL_GATE_EXEMPT.contains(&tool) {
        return None;
    }
    if skills.active(session_key).is_some() || !skills.finished(session_key).is_empty() {
        return None;
    }
    let pending = skills.pending(session_key);
    let first = pending.first()?;
    Some(format!(
        "未执行 {}：本轮 Agenda 有 {} 个技能待执行，先加载技能「{}」（{}）。加载后按正文执行步骤，完成后再调用 complete_skill。",
        tool,
        pending.len(),
        first.title,
        first.key
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domains::agent::session::skill_state::SkillEntry;

    #[test]
    fn work_tools_wait_for_the_first_agenda_skill() {
        let skills = SkillState::new();
        let session = "agent:ws:agent/s1";
        skills.begin(session, vec![SkillEntry::new("inspection", "设备巡检")], true);

        let reason = gate_message(&skills, session, "read_device").unwrap();
        assert!(reason.contains("未执行 read_device"));
        assert!(reason.contains("inspection"));
        assert!(gate_message(&skills, session, "get_skill").is_none());

        skills.request(session, "inspection", "设备巡检").unwrap();
        assert!(gate_message(&skills, session, "read_device").is_none());
    }

    #[test]
    fn chat_without_agenda_is_not_gated() {
        let skills = SkillState::new();
        assert!(gate_message(&skills, "chat", "read_device").is_none());
    }
}
