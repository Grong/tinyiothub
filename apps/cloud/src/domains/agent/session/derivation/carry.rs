//! 跨轮携带事实：上一轮结论、未结事项、更早结论。
//!
//! 会话日志保留全部历史；这里只派生模型真正需要的极小快照，
//! 避免把 120 条历史消息（含 90% 重复结论）整段重放。

/// Reduce one `turn/end` payload to its carry facts. `occurred_at` comes from
/// the event row, not the payload.
pub fn turn_digest(payload: &serde_json::Value) -> TurnDigest {
    TurnDigest {
        conclusion: payload
            .get("text")
            .and_then(serde_json::Value::as_str)
            .map(first_line)
            .unwrap_or_default(),
        pending_todos: string_list(payload, "pendingTodos"),
        pending_agenda: string_list(payload, "pendingAgenda"),
    }
}

/// The cross-turn block seeded before a wake turn, or `None` when there is
/// nothing to carry. `digests` is newest first.
pub fn carry_block(digests: &[TurnDigest], omitted_messages: i64) -> Option<String> {
    if digests.is_empty() && omitted_messages == 0 {
        return None;
    }
    let mut out = String::from("## 跨轮携带（系统生成，不是用户输入）\n\n");
    if let Some(latest) = digests.first() {
        if !latest.conclusion.is_empty() {
            out.push_str(&format!(
                "- 上一轮结论：{}\n",
                truncate_chars(&latest.conclusion, MAX_CONCLUSION_CHARS)
            ));
        }
        if !latest.pending_todos.is_empty() {
            out.push_str(&format!("- 未结 todo：{}\n", latest.pending_todos.join("；")));
        }
        if !latest.pending_agenda.is_empty() {
            out.push_str(&format!("- 未结 agenda：{}\n", latest.pending_agenda.join("；")));
        }
    }
    let older: Vec<String> = digests
        .iter()
        .skip(1)
        .take(MAX_OLDER_TURNS)
        .filter(|digest| !digest.conclusion.is_empty())
        .map(|digest| truncate_chars(&digest.conclusion, MAX_OLDER_CONCLUSION_CHARS))
        .collect();
    if !older.is_empty() {
        out.push_str("- 更早结论：\n");
        for conclusion in older {
            out.push_str(&format!("  - {conclusion}\n"));
        }
    }
    if omitted_messages > 0 {
        out.push_str(&format!(
            "- 历史：已省略 {omitted_messages} 条消息，原文保存在会话日志（session_events）；需要细节时用 query_events 查。\n"
        ));
    }
    out.push_str("\n以本轮证据为准；不要因为这里提过就当作当前已验证。\n");
    Some(out)
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn string_list(payload: &serde_json::Value, key: &str) -> Vec<String> {
    payload
        .get(key)
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        text.chars().take(max_chars).collect::<String>() + "…"
    }
}

/// One finished turn, reduced to what the next turn can act on.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TurnDigest {
    pub conclusion: String,
    pub pending_todos: Vec<String>,
    pub pending_agenda: Vec<String>,
}

/// Conclusion kept for the immediately previous turn.
pub const MAX_CONCLUSION_CHARS: usize = 200;
/// Conclusion kept for each older turn.
pub const MAX_OLDER_CONCLUSION_CHARS: usize = 120;
/// Older conclusions included besides the previous turn.
pub const MAX_OLDER_TURNS: usize = 2;

#[cfg(test)]
mod tests {
    use super::{TurnDigest, carry_block};

    fn digest(conclusion: &str, todos: &[&str], agenda: &[&str]) -> TurnDigest {
        TurnDigest {
            conclusion: conclusion.into(),
            pending_todos: todos.iter().map(|item| item.to_string()).collect(),
            pending_agenda: agenda.iter().map(|item| item.to_string()).collect(),
        }
    }

    #[test]
    fn digest_takes_first_line_and_pending_items() {
        let digest = super::turn_digest(&serde_json::json!({
            "text": "\n# 结论：全部在线\n\n详细报告…",
            "pendingTodos": ["复查阀门"],
            "pendingAgenda": ["inspection", "energy-saving"],
        }));
        assert_eq!(digest.conclusion, "# 结论：全部在线");
        assert_eq!(digest.pending_todos, vec!["复查阀门"]);
        assert_eq!(digest.pending_agenda, vec!["inspection", "energy-saving"]);
    }

    #[test]
    fn digest_tolerates_missing_fields() {
        let digest = super::turn_digest(&serde_json::json!({"outcome": "failed"}));
        assert_eq!(digest.conclusion, "");
        assert!(digest.pending_todos.is_empty());
        assert!(digest.pending_agenda.is_empty());
    }

    #[test]
    fn empty_digests_yield_no_block() {
        assert_eq!(carry_block(&[], 0), None);
    }

    #[test]
    fn block_carries_previous_conclusion_and_pending_items() {
        let block = carry_block(&[digest("30/30 在线，无需处置", &["复查阀门"], &["inspection"])], 7).expect("block");
        assert!(block.contains("30/30 在线，无需处置"), "{block}");
        assert!(block.contains("复查阀门"), "{block}");
        assert!(block.contains("inspection"), "{block}");
        assert!(block.contains("已省略 7 条消息"), "{block}");
    }

    #[test]
    fn block_keeps_at_most_two_older_conclusions() {
        let digests = vec![
            digest("最新", &[], &[]),
            digest("更早一", &[], &[]),
            digest("更早二", &[], &[]),
            digest("最旧不应出现", &[], &[]),
        ];
        let block = carry_block(&digests, 0).expect("block");
        assert!(block.contains("更早一") && block.contains("更早二"), "{block}");
        assert!(!block.contains("最旧不应出现"), "{block}");
    }

    #[test]
    fn long_conclusion_is_truncated() {
        let long = "结".repeat(500);
        let block = carry_block(&[digest(&long, &[], &[])], 0).expect("block");
        assert!(!block.contains(&long), "full conclusion must not be carried");
        assert!(block.contains(&"结".repeat(200)), "{block}");
    }
}
