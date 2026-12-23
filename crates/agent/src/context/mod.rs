//! Token estimation and request-envelope accounting.
//!
//! Consumers (context derivation, metering, turn payloads) share one
//! estimator so their numbers agree by construction.

pub mod estimate;

pub use estimate::estimate_tokens;

/// One system-prompt section and the tokens it costs.
///
/// The prompt builder produces these while assembling; the envelope carries
/// them so a turn can explain where its system tokens went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionTokens {
    pub name: String,
    pub tokens: u64,
}

/// Token sizes of the request envelope that is constant for a turn.
///
/// The system prompt and the tool schemas are fixed when the agent loop is
/// built; the seeded history is fixed when the turn starts. Per-call growth
/// (tool results produced during the turn) is not part of this report.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvelopeReport {
    pub system_tokens: u64,
    pub tools_tokens: u64,
    pub seeded_tokens: u64,
    /// Per-section breakdown of `system_tokens`, in assembly order.
    pub sections: Vec<SectionTokens>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_report_defaults_to_no_sections() {
        let report = EnvelopeReport::default();
        assert!(report.sections.is_empty());
        assert_eq!(report.system_tokens, 0);
    }
}
