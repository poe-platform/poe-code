use super::{JVal, JqFault, jval_primitive_str};
use crate::ExecutionBudget;

type Output<'a> = dyn FnMut(&str) -> Result<(), JqFault> + 'a;

fn name(value: &str, budget: &ExecutionBudget) -> Result<(), JqFault> {
    if value.is_empty() {
        return Err(JqFault::Halt(1, "xq: empty XML output name\n".into()));
    }
    for (i, c) in value.chars().enumerate() {
        if i % 512 == 0 {
            budget.tick_iteration()?;
        }
        let start = matches!(c, ':' | 'A'..='Z' | '_' | 'a'..='z' | '\u{c0}'..='\u{d6}'
            | '\u{d8}'..='\u{f6}' | '\u{f8}'..='\u{2ff}' | '\u{370}'..='\u{37d}'
            | '\u{37f}'..='\u{1fff}' | '\u{200c}'..='\u{200d}' | '\u{2070}'..='\u{218f}'
            | '\u{2c00}'..='\u{2fef}' | '\u{3001}'..='\u{d7ff}' | '\u{f900}'..='\u{fdcf}'
            | '\u{fdf0}'..='\u{fffd}' | '\u{10000}'..='\u{effff}');
        if !start
            && !(i > 0
                && matches!(c, '-' | '.' | '0'..='9' | '\u{b7}'
            | '\u{300}'..='\u{36f}' | '\u{203f}'..='\u{2040}'))
        {
            return Err(JqFault::Halt(1, "xq: invalid XML output name\n".into()));
        }
    }
    Ok(())
}

fn escaped(
    text: &str,
    attribute: bool,
    budget: &ExecutionBudget,
    out: &mut Output<'_>,
) -> Result<(), JqFault> {
    let mut start = 0;
    for (i, (at, c)) in text.char_indices().enumerate() {
        if i % 512 == 0 {
            budget.tick_iteration()?;
        }
        let replacement = match c {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' if attribute => "&quot;",
            '\n' if attribute => "&#10;",
            '\t' if attribute => "&#9;",
            '\r' => "&#13;",
            '\t' | '\n' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'.. => continue,
            _ => {
                return Err(JqFault::Halt(
                    1,
                    "xq: invalid XML output character\n".into(),
                ));
            }
        };
        out(&text[start..at])?;
        out(replacement)?;
        start = at + c.len_utf8();
    }
    out(&text[start..])
}

pub(super) fn write(
    value: &JVal,
    root: Option<&str>,
    budget: &ExecutionBudget,
    out: &mut Output<'_>,
) -> Result<(), JqFault> {
    enum Part<'a> {
        Entries(std::slice::Iter<'a, (String, JVal)>, usize),
        Array(&'a str, std::slice::Iter<'a, JVal>, usize),
        Element(&'a str, &'a JVal, usize),
        Close(&'a str, Option<&'a JVal>, bool, usize),
    }
    // Keep only the active ancestors, including nested arrays, on the stack.
    let mut pending = vec![if let Some(root) = root {
        Part::Element(root, value, 0)
    } else if let JVal::Object(entries) = value {
        Part::Entries(entries.iter(), 0)
    } else {
        return Err(JqFault::Halt(
            1,
            "xq: cannot represent non-object types at top level; use --xml-root=name\n".into(),
        ));
    }];
    while let Some(part) = pending.pop() {
        budget.tick_iteration()?;
        match part {
            Part::Entries(mut entries, depth) => {
                if let Some((key, value)) =
                    entries.find(|(key, _)| depth == 0 || !key.starts_with('@') && key != "#text")
                {
                    pending.push(Part::Entries(entries, depth));
                    pending.push(Part::Element(key, value, depth));
                }
            }
            Part::Array(key, mut items, depth) => {
                if let Some(value) = items.next() {
                    pending.push(Part::Array(key, items, depth));
                    pending.push(Part::Element(key, value, depth));
                }
            }
            Part::Element(key, value, depth) => {
                if let JVal::Array(items) = value {
                    pending.push(Part::Array(key, items.iter(), depth));
                    continue;
                }
                name(key, budget)?;
                for _ in 0..depth {
                    out("  ")?;
                }
                out("<")?;
                out(key)?;
                let mut children = false;
                let mut text = Some(value);
                if let JVal::Object(entries) = value {
                    text = None;
                    for (key, value) in entries {
                        budget.tick_iteration()?;
                        if let Some(key) = key.strip_prefix('@') {
                            name(key, budget)?;
                            out(" ")?;
                            out(key)?;
                            out("=\"")?;
                            escaped(&jval_primitive_str(value), true, budget, out)?;
                            out("\"")?;
                        } else if key == "#text" {
                            text = Some(value);
                        } else {
                            children = true;
                        }
                    }
                    pending.push(Part::Close(key, text, children, depth));
                    pending.push(Part::Entries(entries.iter(), depth + 1));
                } else {
                    pending.push(Part::Close(key, text, children, depth));
                }
                out(if children { ">\n" } else { ">" })?;
            }
            Part::Close(key, text, children, depth) => {
                if let Some(text) = text {
                    escaped(&jval_primitive_str(text), false, budget, out)?;
                }
                if children {
                    for _ in 0..depth {
                        out("  ")?;
                    }
                }
                out("</")?;
                out(key)?;
                out(if depth == 0 { ">" } else { ">\n" })?;
            }
        }
    }
    out("\n")
}
