//! Bounded internal general entities. Deliberately has no external resource resolver.
use crate::ExecutionBudget;
use std::collections::HashMap;

pub(super) const SOURCE_LIMIT: usize = 8 * 1024 * 1024;
fn invalid(message: &str) -> String {
    format!("Invalid XML: {message}")
}
fn exceeded() -> String {
    "Execution aborted: internal entity expansion limit exceeded".into()
}
fn space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\r' | '\n')
}
fn whitespace(input: &mut &str, required: bool) -> Result<(), String> {
    let rest = input.trim_start_matches(space);
    if required && rest.len() == input.len() {
        return Err(invalid("expected whitespace in DOCTYPE"));
    }
    *input = rest;
    Ok(())
}
fn name_start(c: char) -> bool {
    matches!(c, ':' | 'A'..='Z' | '_' | 'a'..='z' | '\u{c0}'..='\u{d6}' | '\u{d8}'..='\u{f6}'
        | '\u{f8}'..='\u{2ff}' | '\u{370}'..='\u{37d}' | '\u{37f}'..='\u{1fff}'
        | '\u{200c}'..='\u{200d}' | '\u{2070}'..='\u{218f}' | '\u{2c00}'..='\u{2fef}'
        | '\u{3001}'..='\u{d7ff}' | '\u{f900}'..='\u{fdcf}' | '\u{fdf0}'..='\u{fffd}'
        | '\u{10000}'..='\u{effff}')
}
fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(name_start) && chars.all(|c| name_start(c) || matches!(c, '-' | '.' | '0'..='9' | '\u{b7}' | '\u{300}'..='\u{36f}' | '\u{203f}'..='\u{2040}'))
}
fn entity_value(value: &str, budget: &ExecutionBudget) -> Result<String, String> {
    let mut result = String::new();
    let mut text = value;
    for c in value.chars() {
        if !matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)
        {
            return Err(invalid("invalid XML character"));
        }
    }
    while let Some(start) = text.find('&') {
        budget.tick_loop()?;
        result.push_str(&text[..start]);
        let (token, rest) = text[start + 1..]
            .split_once(';')
            .ok_or_else(|| invalid("unterminated entity reference"))?;
        if let Some(digits) = token.strip_prefix('#') {
            let (digits, radix) = digits
                .strip_prefix('x')
                .map_or((digits, 10), |digits| (digits, 16));
            if digits.is_empty() {
                return Err(invalid("empty character reference"));
            }
            let mut point = 0u32;
            for c in digits.chars() {
                point = point
                    .checked_mul(radix)
                    .and_then(|n| n.checked_add(c.to_digit(radix)?))
                    .filter(|n| *n <= 0x10ffff)
                    .ok_or_else(|| invalid("invalid character reference"))?;
            }
            let c = char::from_u32(point).filter(|c| matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..))
                .ok_or_else(|| invalid("invalid XML character"))?;
            result.push(c);
        } else {
            if !valid_name(token) {
                return Err(invalid("invalid entity reference"));
            }
            result.push_str(&text[start..start + token.len() + 2]);
        }
        text = rest;
    }
    result.push_str(text);
    Ok(result)
}
fn name<'a>(input: &mut &'a str) -> Result<&'a str, String> {
    let end = input
        .find(|c| space(c) || matches!(c, '[' | ']' | '>' | '\'' | '"'))
        .unwrap_or(input.len());
    let (name, rest) = input.split_at(end);
    if !valid_name(name) {
        return Err(invalid("invalid entity name"));
    }
    *input = rest;
    Ok(name)
}

struct Expansion<'a> {
    entities: HashMap<&'a str, &'a str>,
    output: String,
    references: usize,
    budget: &'a ExecutionBudget,
    memory: &'a crate::budget::alloc::AllocationScope,
    admitted: usize,
}
impl Expansion<'_> {
    fn append(&mut self, text: &str) -> Result<(), String> {
        if text.len() > SOURCE_LIMIT.saturating_sub(self.output.len()) {
            return Err(exceeded());
        }
        let length = self.output.len() + text.len();
        if length > self.admitted {
            let next = length.div_ceil(4096) * 4096;
            self.memory
                .reserve((next - self.admitted) * 16)
                .map_err(|error| format!("Execution aborted: {error}"))?;
            self.admitted = next;
        }
        self.output.push_str(text);
        Ok(())
    }
    fn expand(&mut self, mut text: &str, attribute: bool, depth: usize) -> Result<(), String> {
        if depth > 20 {
            return Err(exceeded());
        }
        let mut tag = false;
        let mut quote = None;
        let mut balance = 0i32;
        let mut closing = false;
        let mut previous = '\0';
        while !text.is_empty() {
            self.budget.tick_loop()?;
            if !attribute
                && quote.is_none()
                && (text.starts_with("<!--")
                    || text.starts_with("<![CDATA[")
                    || text.starts_with("<?"))
            {
                let close = if text.starts_with("<!--") {
                    "-->"
                } else if text.starts_with("<?") {
                    "?>"
                } else {
                    "]]>"
                };
                let end = text
                    .find(close)
                    .ok_or_else(|| invalid("unterminated XML markup"))?
                    + close.len();
                self.append(&text[..end])?;
                text = &text[end..];
            } else if let Some(entity) = text.strip_prefix('&') {
                if tag && quote.is_none() {
                    return Err(invalid("entity reference outside an XML value"));
                }
                let (key, rest) = entity
                    .split_once(';')
                    .ok_or_else(|| invalid("unterminated entity"))?;
                if let Some(value) = self
                    .entities
                    .get(key)
                    .copied()
                    .filter(|_| !matches!(key, "amp" | "lt" | "gt" | "apos" | "quot"))
                {
                    self.references += 1;
                    if self.references > 10000 {
                        return Err(exceeded());
                    }
                    self.expand(value, attribute || quote.is_some(), depth + 1)?;
                } else {
                    self.append(&text[..key.len() + 2])?;
                }
                text = rest;
            } else {
                let c = text.chars().next().unwrap();
                if attribute && c == '<' {
                    return Err(invalid("entity markup is forbidden in attributes"));
                }
                if attribute && matches!(c, '\'' | '"') {
                    self.append(if c == '"' { "&#34;" } else { "&#39;" })?;
                } else {
                    self.append(&text[..c.len_utf8()])?;
                    if !attribute {
                        if let Some(q) = quote {
                            if c == q {
                                quote = None;
                            }
                        } else if tag && matches!(c, '\'' | '"') {
                            quote = Some(c);
                        } else if c == '<' {
                            tag = true;
                            closing = text.starts_with("</");
                        } else if c == '>' && tag {
                            tag = false;
                            if closing {
                                balance -= 1;
                            } else if previous != '/' {
                                balance += 1;
                            }
                            if depth != 0 && balance < 0 {
                                return Err(invalid("unbalanced entity replacement"));
                            }
                        }
                    }
                }
                previous = c;
                text = &text[c.len_utf8()..];
            }
        }
        if depth != 0 && (tag || quote.is_some() || balance != 0) {
            return Err(invalid("unbalanced entity replacement"));
        }
        Ok(())
    }
}

pub(super) fn expand(
    source: &str,
    budget: &ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
) -> Result<(String, String, usize), String> {
    if source.len() > SOURCE_LIMIT {
        return Err(exceeded());
    }
    let mut input = source;
    let mut prolog_nodes = 0;
    loop {
        budget.tick_loop()?;
        whitespace(&mut input, false)?;
        let close = if input.starts_with("<!--") {
            "-->"
        } else if input.starts_with("<?") {
            "?>"
        } else {
            break;
        };
        let end = input
            .find(close)
            .ok_or_else(|| invalid("unterminated XML prolog"))?
            + close.len();
        if !(input.starts_with("<?xml") && input[5..].starts_with(space)) {
            prolog_nodes += 1;
        }
        input = &input[end..];
    }
    let prefix = &source[..source.len() - input.len()];
    let mut doctype = String::new();
    let mut entities = HashMap::new();
    if let Some(rest) = input.strip_prefix("<!DOCTYPE") {
        input = rest;
        whitespace(&mut input, true)?;
        let root = name(&mut input)?;
        whitespace(&mut input, false)?;
        doctype = format!("<!DOCTYPE {root}");
        if let Some(rest) = input.strip_prefix('[') {
            input = rest;
            doctype.push_str(" [\n");
            loop {
                budget.tick_loop()?;
                whitespace(&mut input, false)?;
                if let Some(rest) = input.strip_prefix(']') {
                    input = rest;
                    whitespace(&mut input, false)?;
                    doctype.push(']');
                    break;
                }
                input = input.strip_prefix("<!ENTITY").ok_or_else(|| {
                    invalid("only internal general entity declarations are supported")
                })?;
                whitespace(&mut input, true)?;
                let key = name(&mut input)?;
                whitespace(&mut input, true)?;
                let quote = input
                    .chars()
                    .next()
                    .filter(|c| matches!(c, '\'' | '"'))
                    .ok_or_else(|| invalid("external and parameter entities are forbidden"))?;
                let (value, rest) = input[1..]
                    .split_once(quote)
                    .ok_or_else(|| invalid("unterminated entity declaration"))?;
                if value.contains('%') {
                    return Err(invalid("parameter entities are forbidden"));
                }
                input = rest;
                whitespace(&mut input, false)?;
                input = input
                    .strip_prefix('>')
                    .ok_or_else(|| invalid("invalid entity declaration"))?;
                let replacement = entity_value(value, budget)?;
                entities.entry(key).or_insert(replacement);
                if entities.len() > 1024 {
                    return Err(exceeded());
                }
                doctype.push_str(&format!(
                    "<!ENTITY {key} \"{}\">\n",
                    value.replace('"', "&#34;")
                ));
            }
        }
        input = input
            .strip_prefix('>')
            .ok_or_else(|| invalid("external DOCTYPE subsets are forbidden"))?;
        doctype.push('>');
    }
    let mut expansion = Expansion {
        entities: entities
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect(),
        output: String::new(),
        references: 0,
        budget,
        memory,
        admitted: 0,
    };
    expansion.append(prefix)?;
    expansion.expand(input, false, 0)?;
    Ok((expansion.output, doctype, prolog_nodes))
}
