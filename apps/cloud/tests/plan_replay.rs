//! Replay the harness session log through `TurnProjection` (P0 report).
//!
//! Manual report, never runs in CI:
//!
//! ```sh
//! TINYIOTHUB_PLAN_REPLAY_DB=data/agents/ws-default-001/harness/harness.db \
//!   cargo test -p tinyiothub-cloud --test plan_replay -- --ignored --nocapture
//! ```
//!
//! It folds each recorded turn from the raw session events (no runner, no
//! writes) and compares the agenda-only outcome with the outcome recorded on
//! `turn/end`. Differences are the vocabulary gaps the plan model has to
//! explain before it becomes the write authority.

use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;
use tinyiothub_agent::harness::TurnProjection;

#[tokio::test]
#[ignore = "manual report: set TINYIOTHUB_PLAN_REPLAY_DB"]
async fn replay_turns_through_the_turn_projection() {
    let Some(path) = std::env::var("TINYIOTHUB_PLAN_REPLAY_DB").ok() else {
        eprintln!("plan replay: TINYIOTHUB_PLAN_REPLAY_DB not set; skipped");
        return;
    };
    let limit: i64 = std::env::var("TINYIOTHUB_PLAN_REPLAY_TURNS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(200);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{path}"))
        .await
        .expect("open harness db");

    let turns: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT turn_id, status, started_at FROM session_turns \
         WHERE turn_id IS NOT NULL AND started_at IS NOT NULL \
         ORDER BY started_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(&pool)
    .await
    .expect("read turns");

    let mut with_agenda = 0usize;
    let mut outcome_mismatches = 0usize;
    let mut pending_mismatches = 0usize;
    let mut completed_items = 0usize;
    let mut completed_without_evidence = 0usize;
    let mut completed_items_post = 0usize;
    let mut completed_without_evidence_post = 0usize;
    let mut auto_completions = 0usize;
    const GATE_AT: &str = "2026-12-14T06:30";
    let mut examples: Vec<String> = Vec::new();

    for (turn_id, _status, started_at) in &turns {
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT seq, type, payload_json FROM session_events \
             WHERE turn_id = ? ORDER BY seq",
        )
        .bind(turn_id)
        .fetch_all(&pool)
        .await
        .expect("read events");

        let mut projection = TurnProjection::default();
        let mut recorded_outcome: Option<String> = None;
        let mut recorded_pending: Option<Vec<String>> = None;
        for (seq, event_type, payload_json) in &rows {
            let payload: Value = serde_json::from_str(payload_json).unwrap_or(Value::Null);
            if event_type == "skill/completed"
                && (payload.get("auto").and_then(Value::as_bool) == Some(true)
                    || payload
                        .get("summary")
                        .and_then(Value::as_str)
                        .is_some_and(|summary| summary.contains("自动结算")))
            {
                auto_completions += 1;
            }
            let _ = projection.apply(*seq, event_type, &payload);
            if event_type == "turn/end" {
                recorded_outcome = payload.get("outcome").and_then(Value::as_str).map(str::to_string);
                recorded_pending = payload
                    .get("pendingAgenda")
                    .and_then(Value::as_array)
                    .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect());
            }
        }
        if projection.agenda.is_empty() {
            continue;
        }
        with_agenda += 1;

        let computed = projection.agenda_outcome();
        let recorded = recorded_outcome.as_deref().unwrap_or("missing");
        if matches!(recorded, "completed" | "partial") && computed != recorded {
            outcome_mismatches += 1;
            if examples.len() < 10 {
                examples.push(format!(
                    "outcome {turn_id}: recorded={recorded} computed={computed} pending={:?}",
                    projection
                        .pending_items()
                        .iter()
                        .map(|item| item.key.clone())
                        .collect::<Vec<_>>()
                ));
            }
        }
        let mut computed_pending: Vec<String> =
            projection.pending_items().iter().map(|item| item.key.clone()).collect();
        if let Some(recorded_pending) = &recorded_pending {
            let mut recorded_sorted = recorded_pending.clone();
            recorded_sorted.sort();
            computed_pending.sort();
            if recorded_sorted == computed_pending {
                // same set, different order: not a vocabulary mismatch
                let _ = recorded_pending;
            } else {
                pending_mismatches += 1;
                if examples.len() < 20 {
                    examples.push(format!(
                        "pending {turn_id}: recorded={recorded_pending:?} computed={computed_pending:?}"
                    ));
                }
            }
        }
        let mut turn_completed = 0usize;
        for item in &projection.agenda {
            if item.status == tinyiothub_agent::harness::AgendaStatus::Completed {
                completed_items += 1;
                turn_completed += 1;
            }
        }
        let missing = projection.completed_without_evidence().len();
        completed_without_evidence += missing;
        if started_at.as_str() >= GATE_AT {
            completed_items_post += turn_completed;
            completed_without_evidence_post += missing;
        }
    }

    let evidence_rate = if completed_items == 0 {
        0.0
    } else {
        (completed_items - completed_without_evidence) as f64 / completed_items as f64
    };
    println!("plan replay: {} turns, {} with agenda", turns.len(), with_agenda);
    println!("outcome mismatches: {outcome_mismatches}");
    println!("pending-agenda mismatches: {pending_mismatches}");
    println!(
        "completed items: {completed_items}, without evidence: {completed_without_evidence} ({:.1}% with evidence)",
        evidence_rate * 100.0
    );
    println!(
        "after gate ({GATE_AT}): completed items {completed_items_post}, without evidence {completed_without_evidence_post}"
    );
    println!("auto-settled completions: {auto_completions}");
    for example in &examples {
        println!("  {example}");
    }
    assert!(!turns.is_empty(), "the replay window had no turns");
}
