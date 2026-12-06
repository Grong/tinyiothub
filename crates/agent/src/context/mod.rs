//! Token estimation and request-envelope accounting.
//!
//! Consumers (context derivation, metering, turn payloads) share one
//! estimator so their numbers agree by construction.

pub mod estimate;

pub use estimate::estimate_tokens;

/// Token sizes of the request envelope that is constant for a turn.
///
/// The system prompt and the tool schemas are fixed when the agent loop is
/// built; the seeded history is fixed when the turn starts. Per-call growth
/// (tool results produced during the turn) is not part of this report.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct EnvelopeReport {
    pub system_tokens: u64,
    pub tools_tokens: u64,
    pub seeded_tokens: u64,
}
