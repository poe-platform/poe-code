use super::{JVal, JqFault, ZeroRegex, split_jq_top};
use mcp_protocol_rust::unicode::general_category;

pub(super) fn evaluate(
    args: &str,
    input: &JVal,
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
    let rx = ZeroRegex::yq(&pattern)?;
    Ok(JVal::Str(replace(text, &rx, &replacement)))
}

pub(super) fn replace(text: &str, rx: &ZeroRegex, replacement: &str) -> String {
    let mut out = String::new();
    let mut copied = 0;
    let mut previous_end = None;
    rx.scan(
        text.as_bytes(),
        replacement.contains('$'),
        |start, end, caps| {
            // Go ignores empty matches immediately following an earlier match.
            if start == end && previous_end == Some(start) {
                return true;
            }
            out.push_str(&text[copied..start]);
            let mut source = replacement;
            while let Some((literal, rest)) = source.split_once('$') {
                out.push_str(literal);
                if let Some(tail) = rest.strip_prefix('$') {
                    out.push('$');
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
                    out.push('$');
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
                        .filter(|&index| index < 1_000_000_000)
                };
                let span = match number {
                    Some(0) => Some((start, end)),
                    Some(i) => caps.get(i - 1).copied().flatten(),
                    None => rx.capture_names.iter().find_map(|(capture, i)| {
                        (capture == name)
                            .then(|| caps.get(*i).copied().flatten())
                            .flatten()
                    }),
                };
                if let Some((a, b)) = span {
                    out.push_str(&text[a..b]);
                }
            }
            out.push_str(source);
            copied = end;
            previous_end = Some(end);
            true
        },
    );
    out.push_str(&text[copied..]);
    out
}
