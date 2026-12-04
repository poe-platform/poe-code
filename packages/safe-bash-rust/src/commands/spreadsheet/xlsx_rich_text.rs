use super::{escaped, text};
use std::{fmt::Write, sync::Arc};

// Preserve attribute insertion order for the workbook's shared-string identity.
#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct TextRun {
    pub text: String,
    pub attributes: Arc<Vec<(&'static str, String)>>,
}

impl TextRun {
    pub(in crate::commands::spreadsheet) fn validate_links(&self) -> Result<(), String> {
        let mut href = false;
        let mut tooltip = false;
        for (key, value) in self.attributes.iter() {
            match *key {
                "href" => {
                    if href
                        || value.is_empty()
                        || value.len() > 8192
                        || value.chars().any(char::is_control)
                    {
                        return Err("Invalid rich-text link target".into());
                    }
                    href = true;
                }
                "link-tooltip" => {
                    if tooltip
                        || value.len() > 4096
                        || value
                            .chars()
                            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                    {
                        return Err("Invalid rich-text link tooltip".into());
                    }
                    tooltip = true;
                }
                _ => {}
            }
        }
        if tooltip && !href {
            return Err("Rich-text link tooltip has no target".into());
        }
        Ok(())
    }
}

pub(super) fn write(runs: &[TextRun], limit: usize) -> Option<String> {
    let rich = runs.iter().any(|r| !r.attributes.is_empty());
    if !rich {
        let mut value = String::new();
        for run in runs {
            if run.text.len() > limit.saturating_sub(value.len()) {
                return None;
            }
            value.push_str(&run.text);
        }
        let out = text(&value);
        return (out.len() <= limit).then_some(out);
    }
    let mut out = String::new();
    for run in runs {
        run.validate_links().ok()?;
        let attr = |key| {
            run.attributes
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| v.as_str())
        };
        let mut props = String::new();
        let linked = attr("href");
        if let Some(href) = linked {
            write!(props, r#"<pc:link href="{}""#, escaped(href)).ok()?;
            if let Some(tooltip) = attr("link-tooltip") {
                write!(
                    props,
                    r#" tooltip="{}""#,
                    escaped(tooltip)
                        .replace('\n', "&#10;")
                        .replace('\r', "&#13;")
                        .replace('\t', "&#9;")
                )
                .ok()?;
            }
            props.push_str("/>");
        }
        for (key, name) in [
            ("bold", "b"),
            ("italic", "i"),
            ("strikethrough", "strike"),
            ("outline", "outline"),
            ("shadow", "shadow"),
        ] {
            if let Some(value) = attr(key) {
                write!(
                    props,
                    r#"<{name} val="{}"/>"#,
                    u8::from(value.parse::<f64>().ok()? != 0.)
                )
                .ok()?;
            }
        }
        if let Some(size) = attr("size") {
            let size = size.parse::<f64>().ok()?;
            let size = if size.is_finite() {
                (size / 1024.).to_string()
            } else {
                return None;
            };
            write!(props, r#"<sz val="{size}"/>"#).ok()?;
        }
        if let Some(family) = attr("family") {
            write!(
                props,
                r#"<rFont val="{}"/>"#,
                escaped(family).replace('\n', "&#10;").replace('\t', "&#9;")
            )
            .ok()?;
        }
        if let Some(family) = attr("font-family-class") {
            write!(props, r#"<family val="{family}"/>"#).ok()?;
        }
        if let Some(charset) = attr("font-charset") {
            write!(props, r#"<charset val="{charset}"/>"#).ok()?;
        }
        if let Some(color) = attr("color") {
            write!(props, r#"<color rgb="{color}"/>"#).ok()?;
        }
        if let Some(underline) = attr("underline") {
            write!(props, r#"<u val="{underline}"/>"#).ok()?;
        }
        let script = if attr("subscript") == Some("1") {
            Some("subscript")
        } else if attr("superscript") == Some("1") {
            Some("superscript")
        } else if attr("subscript").is_some() || attr("superscript").is_some() {
            Some("baseline")
        } else {
            None
        };
        if let Some(script) = script {
            write!(props, r#"<vertAlign val="{script}"/>"#).ok()?;
        }
        let props = if !props.is_empty() {
            format!("<rPr>{props}</rPr>")
        } else {
            String::new()
        };
        // SpreadsheetML has no native per-run hyperlink. The ignorable child
        // retains it for capable readers without changing Excel's text runs.
        let namespaces = if linked.is_some() {
            r#" xmlns:pc="urn:poe-code:spreadsheet:text-link:1" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="pc""#
        } else {
            ""
        };
        write!(out, "<r{namespaces}>{props}{}</r>", text(&run.text)).ok()?;
        if out.len() > limit {
            return None;
        }
    }
    Some(out)
}

/// Excel phonetic guides are metadata, never part of the scalar cell value.
#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct PhoneticRun {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Phonetics {
    pub runs: Vec<PhoneticRun>,
    pub font_id: Option<usize>,
    pub kind: Option<String>,
    pub alignment: Option<String>,
}

impl Phonetics {
    pub(super) fn write(&self, limit: usize) -> Option<String> {
        let mut out = String::new();
        for run in &self.runs {
            if run.text.len() > limit.saturating_sub(out.len()) {
                return None;
            }
            write!(
                out,
                r#"<rPh sb="{}" eb="{}">{}</rPh>"#,
                run.start,
                run.end,
                text(&run.text)
            )
            .ok()?;
            if out.len() > limit {
                return None;
            }
        }
        if let Some(font_id) = self.font_id {
            write!(out, r#"<phoneticPr fontId="{font_id}""#).ok()?;
            for (key, value) in [("type", &self.kind), ("alignment", &self.alignment)] {
                if let Some(value) = value {
                    if value.len() > limit.saturating_sub(out.len()) {
                        return None;
                    }
                    write!(out, r#" {key}="{}""#, escaped(value)).ok()?;
                }
            }
            out.push_str("/>");
        }
        (out.len() <= limit).then_some(out)
    }
}

impl<S> super::TypedCell<S> {
    // Internal targets are references; external URLs and their fragments stay literal.
    pub(in crate::commands::spreadsheet) fn rewrite_text_links(
        &mut self,
        mut rewrite: impl FnMut(&str) -> Result<String, String>,
    ) -> Result<(), String> {
        let Some(runs) = &mut self.rich_text else { return Ok(()); };
        for index in 0..runs.len() {
            let Some((attribute, (_, target))) = runs[index].attributes.iter().enumerate()
                .find(|(_, (key, value))| *key == "href" && value.starts_with('#')) else { continue; };
            let replacement = format!("#{}", rewrite(&target[1..])?);
            if replacement.len() > 8192 || replacement.chars().any(char::is_control) {
                return Err("Invalid rich-text link target".into());
            }
            if replacement != *target {
                let run = &mut Arc::make_mut(runs)[index];
                Arc::make_mut(&mut run.attributes)[attribute].1 = replacement;
            }
        }
        Ok(())
    }
}
