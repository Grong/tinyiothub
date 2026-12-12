//! System prompt 构建器 — vendored 自 zeroclaw-runtime `agent/prompt.rs`
//! （PromptSection trait / PromptContext / SystemPromptBuilder，连接规则一致：
//! 逐 section `trim_end` 后加 `"\n\n"`，空 section 跳过）。
//!
//! PromptContext 只保留 9 个 vendored section 实际用到的字段；zeroclaw 原字段
//! （skills / skills_prompt_mode / identity_config / dispatcher_instructions /
//! sends_native_tool_specs / autonomy_level）未 port，理由见 prompt_sections.rs
//! 模块注释。

use std::path::Path;

pub trait PromptSection: Send + Sync {
    fn name(&self) -> &str;
    fn build(&self, ctx: &PromptContext<'_>) -> anyhow::Result<String>;
}

pub struct StaticPromptSection {
    name: String,
    content: String,
}

impl StaticPromptSection {
    pub fn new(name: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            content: content.into(),
        }
    }
}

impl PromptSection for StaticPromptSection {
    fn name(&self) -> &str {
        &self.name
    }

    fn build(&self, _ctx: &PromptContext<'_>) -> anyhow::Result<String> {
        Ok(self.content.clone())
    }
}

pub struct PromptContext<'a> {
    pub workspace_dir: &'a Path,
    pub agent_workspace_dir: &'a Path,
    pub model_name: &'a str,
    pub tool_specs: Vec<crate::port::tool::ToolSpec>,
    pub security_summary: Option<String>,
}

pub struct SystemPromptBuilder {
    sections: Vec<Box<dyn PromptSection>>,
    /// Report captured by the caller that assembled the prompt elsewhere.
    ///
    /// The composition layer builds the real prompt (workspace files, memory,
    /// snapshots) and hands over its section report; a builder constructed
    /// from that static text must return the caller's report instead of one
    /// fake `static` section.
    static_report: Option<Vec<crate::context::SectionTokens>>,
}

impl SystemPromptBuilder {
    pub fn empty() -> Self {
        Self {
            sections: vec![],
            static_report: None,
        }
    }

    pub fn from_static(prompt: String) -> Self {
        Self::empty().add_section(Box::new(StaticPromptSection::new("static", prompt)))
    }

    /// A static prompt plus the section report the caller produced while
    /// assembling it.
    pub fn from_static_with_sections(prompt: String, sections: Vec<crate::context::SectionTokens>) -> Self {
        let mut builder = Self::from_static(prompt);
        builder.static_report = Some(sections);
        builder
    }

    pub fn with_defaults() -> Self {
        Self {
            sections: vec![
                Box::new(crate::port::prompt_sections::DateTimeSection),
                Box::new(crate::port::prompt_sections::IdentitySection),
                Box::new(crate::port::prompt_sections::ToolHonestySection),
                Box::new(crate::port::prompt_sections::ToolsSection),
                Box::new(crate::port::prompt_sections::SafetySection),
                Box::new(crate::port::prompt_sections::SkillsSection),
                Box::new(crate::port::prompt_sections::WorkspaceSection),
                Box::new(crate::port::prompt_sections::RuntimeSection),
                Box::new(crate::port::prompt_sections::ChannelMediaSection),
            ],
            static_report: None,
        }
    }

    pub fn add_section(mut self, section: Box<dyn PromptSection>) -> Self {
        self.sections.push(section);
        self
    }

    pub fn build(&self, ctx: &PromptContext<'_>) -> anyhow::Result<String> {
        self.build_with_report(ctx).map(|(text, _)| text)
    }

    /// Build the prompt and report every non-empty section's token size.
    ///
    /// A builder carrying a caller-supplied report returns that report: the
    /// assembled text is the caller's, so re-splitting it would invent
    /// section boundaries the caller never had.
    pub fn build_with_report(
        &self,
        ctx: &PromptContext<'_>,
    ) -> anyhow::Result<(String, Vec<crate::context::SectionTokens>)> {
        let mut output = String::new();
        let mut computed = Vec::new();
        for section in &self.sections {
            let part = section.build(ctx)?;
            if part.trim().is_empty() {
                continue;
            }
            let rendered = part.trim_end();
            output.push_str(rendered);
            output.push_str("\n\n");
            computed.push(crate::context::SectionTokens {
                name: section.name().to_string(),
                tokens: crate::context::estimate_tokens(rendered),
            });
        }
        let report = self.static_report.clone().unwrap_or(computed);
        Ok((output, report))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_sections_skip_empty_content() {
        let prompt = SystemPromptBuilder::empty()
            .add_section(Box::new(StaticPromptSection::new("empty", "")))
            .add_section(Box::new(StaticPromptSection::new("contract", "rule")));
        let context = PromptContext {
            workspace_dir: Path::new("/tmp"),
            agent_workspace_dir: Path::new("/tmp"),
            model_name: "test",
            tool_specs: vec![],
            security_summary: None,
        };
        assert_eq!(prompt.build(&context).unwrap(), "rule\n\n");
    }

    fn test_context() -> PromptContext<'static> {
        PromptContext {
            workspace_dir: Path::new("/tmp"),
            agent_workspace_dir: Path::new("/tmp"),
            model_name: "test",
            tool_specs: vec![],
            security_summary: None,
        }
    }

    #[test]
    fn build_reports_each_non_empty_section() {
        let prompt = SystemPromptBuilder::empty()
            .add_section(Box::new(StaticPromptSection::new("contract", "rule")))
            .add_section(Box::new(StaticPromptSection::new("empty", "")))
            .add_section(Box::new(StaticPromptSection::new("assistant", "职责")));
        let (text, sections) = prompt.build_with_report(&test_context()).unwrap();
        assert_eq!(text, "rule\n\n职责\n\n");
        assert_eq!(
            sections.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["contract", "assistant"]
        );
        assert_eq!(sections[0].tokens, 1);
        assert_eq!(sections[1].tokens, 2);
    }

    #[test]
    fn caller_supplied_report_wins_over_one_static_section() {
        let prompt = SystemPromptBuilder::from_static_with_sections(
            "whole prompt".into(),
            vec![crate::context::SectionTokens {
                name: "harness".into(),
                tokens: 3,
            }],
        );
        let (text, sections) = prompt.build_with_report(&test_context()).unwrap();
        assert_eq!(text, "whole prompt\n\n");
        assert_eq!(
            sections,
            vec![crate::context::SectionTokens {
                name: "harness".into(),
                tokens: 3
            }]
        );
    }
}
