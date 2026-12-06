//! Token estimation shared by every context consumer.

/// Estimate tokens for mixed ASCII/CJK text.
///
/// ASCII is billed near four characters per token and CJK near one, so the
/// heuristic rounds up rather than under-budgeting a request.
pub fn estimate_tokens(text: &str) -> u64 {
    let units: f64 = text.chars().map(|ch| if ch.is_ascii() { 0.25 } else { 1.0 }).sum();
    units.ceil() as u64
}

#[cfg(test)]
mod tests {
    use super::estimate_tokens;

    #[test]
    fn empty_text_costs_zero() {
        assert_eq!(estimate_tokens(""), 0);
    }

    #[test]
    fn ascii_is_four_chars_per_token() {
        assert_eq!(estimate_tokens(&"a".repeat(400)), 100);
    }

    #[test]
    fn cjk_is_one_char_per_token() {
        assert_eq!(estimate_tokens(&"中".repeat(100)), 100);
    }

    #[test]
    fn mixed_text_rounds_up() {
        assert_eq!(estimate_tokens("a中"), 2);
    }

    #[test]
    fn emoji_counts_as_one_unit_without_panicking() {
        assert_eq!(estimate_tokens("🙂"), 1);
    }
}
