use super::{JVal, JqFault, JqScope, ZeroRegex, split_jq_top};
use mcp_protocol_rust::unicode::general_category;

pub(super) fn evaluate(
    args: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    evaluate: &mut dyn FnMut(&str) -> Result<Vec<String>, JqFault>,
) -> Result<JVal, JqFault> {
    let JVal::Str(text) = input else {
        return Err("can only substitute strings".into());
    };
    let parts = split_jq_top(args, ';')
        .or_else(|| split_jq_top(args, ','))
        .filter(|parts| parts.len() == 2)
        .ok_or("sub expects two arguments")?;
    let pattern = evaluate(parts[0].trim())?
        .into_iter()
        .next()
        .unwrap_or_default();
    let replacement = evaluate(parts[1].trim())?
        .into_iter()
        .next()
        .unwrap_or_default();
    replace(text, &pattern, &replacement, vars).map(JVal::Str)
}

fn replace(
    text: &str,
    pattern: &str,
    replacement: &str,
    vars: &JqScope<'_>,
) -> Result<String, JqFault> {
    let charge = |bytes: usize| {
        let remaining = vars
            .remaining_loop_iterations
            .get()
            .checked_sub(bytes.max(1))?;
        vars.remaining_loop_iterations.set(remaining);
        Some(())
    };
    charge(pattern.len()).ok_or(JqFault::Limit("maxSteps"))?;
    if text.len().saturating_add(pattern.len()).saturating_mul(32) > vars.max_value_bytes {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    let rx = ZeroRegex::yq(pattern)?;
    charge(replacement.len()).ok_or(JqFault::Limit("maxSteps"))?;
    let mut out = String::new();
    let mut append = |value: &str| {
        if out.len().saturating_add(value.len()) > vars.max_value_bytes {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        charge(value.len()).ok_or(JqFault::Limit("maxSteps"))?;
        out.push_str(value);
        Ok(())
    };
    let mut copied = 0;
    let mut previous_end = None;
    let mut fault = None;
    let scanned = rx.scan_bounded(
        text.as_bytes(),
        replacement.contains('$'),
        charge,
        |start, end, caps| {
            let mut expand = || -> Result<(), JqFault> {
                // Go ignores empty matches immediately following an earlier match.
                if start == end && previous_end == Some(start) {
                    return Ok(());
                }
                charge(replacement.len()).ok_or(JqFault::Limit("maxSteps"))?;
                append(&text[copied..start])?;
                let mut source = replacement;
                while let Some((literal, rest)) = source.split_once('$') {
                    append(literal)?;
                    if let Some(tail) = rest.strip_prefix('$') {
                        append("$")?;
                        source = tail;
                        continue;
                    }
                    let braced = rest.starts_with('{');
                    let key = if braced { &rest[1..] } else { rest };
                    let len = key
                        .find(|c: char| {
                            c != '_'
                                && !matches!(
                                    general_category(c),
                                    "Lu" | "Ll" | "Lt" | "Lm" | "Lo" | "Nd"
                                )
                        })
                        .unwrap_or(key.len());
                    if len == 0 || (braced && !key[len..].starts_with('}')) {
                        append("$")?;
                        source = rest;
                        continue;
                    }
                    source = &key[len + usize::from(braced)..];
                    let name = &key[..len];
                    let number = if name.len() > 1 && name.starts_with('0') {
                        None
                    } else {
                        name.parse::<usize>()
                            .ok()
                            .filter(|&number| number < 1_000_000_000)
                    };
                    let span = match number {
                        Some(0) => Some((start, end)),
                        Some(i) => caps.get(i - 1).copied().flatten(),
                        None => {
                            let mut span = None;
                            for (capture, i) in &rx.capture_names {
                                charge(capture.len().min(name.len()))
                                    .ok_or(JqFault::Limit("maxSteps"))?;
                                if capture == name {
                                    span = caps.get(*i).copied().flatten();
                                    if span.is_some() {
                                        break;
                                    }
                                }
                            }
                            span
                        }
                    };
                    if let Some((a, b)) = span {
                        append(&text[a..b])?;
                    }
                }
                append(source)?;
                copied = end;
                previous_end = Some(end);
                Ok(())
            };
            fault = expand().err();
            fault.is_none()
        },
    );
    scanned.ok_or(JqFault::Limit("maxSteps"))?;
    if let Some(fault) = fault {
        return Err(fault);
    }
    append(&text[copied..])?;
    Ok(out)
}
