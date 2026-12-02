//! Named calculated-item references reuse the native pivot AST. The lexical
//! qualification and cell/total contracts follow Formulon e49de9e5 (Apache-2.0,
//! LICENSE.Formulon), src/eval/pivot_formula.cpp and src/pivot/calculated.cpp.
use super::{Calculation, Coord, Value, pivot_fields};
use crate::commands::spreadsheet::case_fold::sheet_key;
use std::collections::BTreeMap;

pub(in crate::commands::spreadsheet) struct Compiled {
    pub references: Vec<Reference>,
    pub ast: pivot_fields::Compiled,
}

pub(in crate::commands::spreadsheet) enum Reference {
    Name(String),
    At(i32),
    Offset(i32),
}

pub(super) fn position(token: &str) -> Result<Reference, String> {
    let content = token.strip_prefix('[').and_then(|s| s.strip_suffix(']'))
        .ok_or("Invalid calculated-item position")?.trim();
    let digits = content.strip_prefix(['+', '-']).unwrap_or(content);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid calculated-item position".into());
    }
    let value = content.parse::<i32>().map_err(|_| "Calculated-item position is out of range")?;
    Ok(if content.starts_with(['+', '-']) { Reference::Offset(value) } else { Reference::At(value) })
}

fn quoted(source: &str, start: usize, quote: u8) -> Result<usize, String> {
    let bytes = source.as_bytes();
    let mut end = start + 1;
    while end < bytes.len() {
        if bytes[end] == quote {
            end += 1;
            if bytes.get(end) != Some(&quote) {
                return Ok(end);
            }
        }
        end += 1;
    }
    Err("Unterminated quoted pivot item".into())
}

fn decode(name: &str) -> String {
    name.strip_prefix('\'')
        .and_then(|s| s.strip_suffix('\''))
        .map_or_else(|| name.to_owned(), |s| s.replace("''", "'"))
}

/// Convert own-field qualifications into quoted item names. Strings, errors,
/// numbers and function calls remain for the standard parser. Positions use
/// bare brackets so source-header renames cannot change their field identity.
pub(in crate::commands::spreadsheet) fn unqualify(
    formula: &str,
    field: &str,
    work: &mut usize,
) -> Result<String, String> {
    *work = work
        .checked_sub(
            formula
                .len()
                .saturating_mul(8)
                .saturating_add(field.len().saturating_mul(4)),
        )
        .ok_or("Pivot formula exceeds limit")?;
    let bytes = formula.as_bytes();
    let mut output = String::new();
    let mut at = 0;
    while at < bytes.len() {
        let start = at;
        let byte = bytes[at];
        if byte == b'"' {
            at = quoted(formula, at, b'"')?;
        } else if byte == b'\''
            || byte.is_ascii_alphanumeric()
            || byte >= 128
            || matches!(byte, b'_' | b'.' | b'$')
        {
            at = if byte == b'\'' {
                quoted(formula, at, b'\'')?
            } else {
                let mut end = at + 1;
                while end < bytes.len()
                    && (bytes[end].is_ascii_alphanumeric()
                        || bytes[end] >= 128
                        || matches!(bytes[end], b'_' | b'.' | b'$'))
                {
                    end += 1;
                }
                end
            };
            if bytes.get(at) == Some(&b'[') {
                if sheet_key(&decode(&formula[start..at])) != sheet_key(field) {
                    return Err("Calculated items can reference only their own field".into());
                }
                let content = at + 1;
                at = content;
                while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
                    at += 1;
                }
                let name = if bytes.get(at) == Some(&b'\'') {
                    let end = quoted(formula, at, b'\'')?;
                    let name = decode(&formula[at..end]);
                    at = end;
                    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
                        at += 1;
                    }
                    name
                } else {
                    while at < bytes.len() && bytes[at] != b']' {
                        at += 1;
                    }
                    let name = formula[content..at].trim();
                    let digits = name.strip_prefix(['+', '-']).unwrap_or(name);
                    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                        if bytes.get(at) != Some(&b']') { return Err("Invalid calculated-item reference".into()); }
                        let token = format!("[{name}]");
                        position(&token)?;
                        output.push_str(&token);
                        at += 1;
                        continue;
                    }
                    name.to_owned()
                };
                if bytes.get(at) != Some(&b']') || name.is_empty() {
                    return Err("Invalid calculated-item reference".into());
                }
                at += 1;
                output.push('\'');
                output.push_str(&name.replace('\'', "''"));
                output.push('\'');
                continue;
            }
        } else {
            at += 1;
        }
        output.push_str(&formula[start..at]);
    }
    Ok(output)
}

pub(in crate::commands::spreadsheet) fn compile(
    formula: &str,
    work: &mut usize,
) -> Result<Compiled, String> {
    // Let the real parser identify references, including quoted names and names
    // resembling cell addresses. Never interpret string/function tokens as items.
    let parsed = pivot_fields::compile(formula, &BTreeMap::new(), Some(&BTreeMap::new()), work)?;
    let mut bindings = BTreeMap::new();
    let mut positions = BTreeMap::new();
    let mut references = Vec::new();
    for (start, length, _) in parsed.tokens {
        *work = work
            .checked_sub(length.saturating_mul(4).saturating_add(128))
            .ok_or("Pivot formula exceeds limit")?;
        let token = &formula[start..start + length];
        if token.starts_with('[') {
            let reference = position(token)?;
            positions.entry(token.to_owned()).or_insert_with(|| {
                let index = references.len();
                references.push(reference);
                index
            });
        } else {
            let name = decode(token);
            let key = sheet_key(&name);
            bindings.entry(key).or_insert_with(|| {
                let index = references.len();
                references.push(Reference::Name(name));
                Some(index)
            });
        }
    }
    Ok(Compiled {
        ast: pivot_fields::compile(formula, &bindings, Some(&positions), work)?,
        references,
    })
}

impl Calculation<'_> {
    pub(super) fn pivot_item_formula(
        &mut self,
        compiled: &Compiled,
        values: BTreeMap<usize, Value>,
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        let previous = std::mem::replace(&mut self.pivot_values, values);
        let locals = std::mem::take(&mut self.locals);
        let array = std::mem::replace(&mut self.array, false);
        let value = self.eval(&compiled.ast.expression, pos, depth + 1, false);
        self.pivot_values = previous;
        self.locals = locals;
        self.array = array;
        Some(match value? {
            value @ (Value::Number(_) | Value::Error(_) | Value::LiteralError(_)) => value,
            Value::Bool(b) => Value::Number(f64::from(b)),
            Value::Blank | Value::Empty => Value::Number(0.),
            value @ (Value::Text(_) | Value::UninternedText(_)) => {
                // Excel's original calc_items.xlsx evaluates East&West as a
                // number, and includes that number in the pivot totals.
                self.charge_value(&value)?;
                value.numeric().map(Value::number).unwrap_or(Value::Error("#VALUE!"))
            }
            _ => Value::Error("#VALUE!"),
        })
    }
}
