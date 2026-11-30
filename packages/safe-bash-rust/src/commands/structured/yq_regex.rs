use super::{JVal, JqFault, JqScope, ZeroRegex, is_matching_outer_delim, split_jq_binary};
use std::ops::ControlFlow::{self, Continue};

pub(super) fn arguments(
    args: &str,
    vars: &JqScope<'_>,
    evaluate: &mut dyn FnMut(&str) -> Result<Vec<String>, JqFault>,
) -> Result<(String, String), JqFault> {
    let mut args = args.trim();
    while is_matching_outer_delim(args, '(', ')') {
        args = args[1..args.len() - 1].trim();
    }
    let comma = split_jq_binary(args, ",");
    let pair = split_jq_binary(args, ";").filter(|(left, _)| {
        comma
            .as_ref()
            .is_none_or(|(first, _)| left.len() < first.len())
    });
    let mut argument = |source: &str| {
        Ok::<_, JqFault>(
            yq_regex_values(source, vars, evaluate)?
                .into_iter()
                .next()
                .unwrap_or_default(),
        )
    };
    let flags = pair
        .as_ref()
        .map(|(_, flags)| argument(flags))
        .transpose()?
        .unwrap_or_default();
    if flags.contains('i') {
        return Err("'i' is not a valid option for match. To ignore case, use an expression like match(\"(?i)cat\")".into());
    }
    let remaining = flags.replace('g', "");
    if !remaining.is_empty() {
        return Err(format!("unrecognised match params '{remaining}', please see docs at https://mikefarah.gitbook.io/yq/operators/string-operators").into());
    }
    let pattern = argument(pair.as_ref().map_or(args, |(source, _)| source))?;
    Ok((pattern, flags))
}

pub(super) fn extract(
    name: &str,
    pattern: &str,
    rx: &ZeroRegex,
    flags: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    emit: &mut dyn FnMut(JVal) -> Result<ControlFlow<()>, JqFault>,
) -> Result<ControlFlow<()>, JqFault> {
    let JVal::Str(text) = input else {
        return Err("can only match strings".into());
    };
    let charge = |bytes: usize| {
        let left = vars
            .remaining_loop_iterations
            .get()
            .checked_sub(bytes.max(1))?;
        vars.remaining_loop_iterations.set(left);
        Some(())
    };
    if text.len().saturating_add(pattern.len()).saturating_mul(32) > vars.max_value_bytes {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    if name == "test" {
        let mut matched = false;
        rx.scan_bounded(text.as_bytes(), true, charge, |_, _, _| {
            matched = true;
            false
        })
        .ok_or(JqFault::Limit("maxSteps"))?;
        return emit(JVal::Bool(matched));
    }
    let mut previous_end = None;
    let mut remaining_bytes = vars.max_value_bytes;
    let mut flow = Ok(Continue(()));
    let scanned = rx.scan_bounded(text.as_bytes(), true, charge, |start, end, caps| {
        // Go ignores empty matches immediately following an earlier match.
        if start == end && previous_end == Some(start) {
            return true;
        }
        previous_end = Some(end);
        let bytes = caps
            .iter()
            .flatten()
            .fold(end - start, |bytes, (lo, hi)| bytes.saturating_add(hi - lo))
            .saturating_add(
                rx.capture_names
                    .iter()
                    .map(|(name, _)| name.len())
                    .sum::<usize>(),
            )
            .saturating_add((caps.len() + 1).saturating_mul(8 * size_of::<JVal>()));
        let Some(left) = remaining_bytes.checked_sub(bytes) else {
            flow = Err(JqFault::Limit("maxMemoryBytes"));
            return false;
        };
        remaining_bytes = left;
        let mut names = rx.capture_names.iter().peekable();
        let mut captures = Vec::with_capacity(caps.len());
        let mut fields = Vec::with_capacity(caps.len());
        for (i, span) in caps.iter().enumerate() {
            let group_name = names.next_if(|(_, slot)| *slot == i).map(|(name, _)| name);
            if name == "capture" {
                fields.push((
                    group_name.cloned().unwrap_or_default(),
                    span.map_or(JVal::Null, |(lo, hi)| JVal::Str(text[lo..hi].into())),
                ));
            } else {
                let mut fields = match_fields(text, *span);
                if let Some(name) = group_name {
                    fields.push(("name".into(), JVal::Str(name.clone())));
                }
                captures.push(JVal::Object(fields));
            }
        }
        if name == "match" {
            fields = match_fields(text, Some((start, end)));
            fields.push(("captures".into(), JVal::Array(captures)));
        }
        flow = emit(JVal::Object(fields));
        matches!(flow, Ok(Continue(()))) && flags.contains('g')
    });
    scanned.ok_or(JqFault::Limit("maxSteps"))?;
    flow
}

fn match_fields(text: &str, span: Option<(usize, usize)>) -> Vec<(String, JVal)> {
    let (value, offset, length) = span.map_or((JVal::Null, -1.0, 0), |(start, end)| {
        (
            JVal::Str(text[start..end].into()),
            start as f64,
            end - start,
        )
    });
    vec![
        ("string".into(), value),
        ("offset".into(), JVal::Number(offset, None)),
        ("length".into(), JVal::Number(length as f64, None)),
    ]
}

fn yq_regex_values(
    expr: &str,
    vars: &JqScope<'_>,
    evaluate: &mut dyn FnMut(&str) -> Result<Vec<String>, JqFault>,
) -> Result<Vec<String>, JqFault> {
    vars.check_stack()?;
    let mut expr = expr.trim();
    while is_matching_outer_delim(expr, '(', ')') {
        expr = expr[1..expr.len() - 1].trim();
    }
    let comma = split_jq_binary(expr, ",");
    let block = split_jq_binary(expr, ";");
    if let Some((left, right)) = comma
        && block
            .as_ref()
            .is_none_or(|(first, _)| left.len() < first.len())
    {
        let mut values = yq_regex_values(&left, vars, evaluate)?;
        values.extend(yq_regex_values(&right, vars, evaluate)?);
        return Ok(values);
    }
    if block.is_some() {
        return Ok(Vec::new());
    }
    evaluate(expr)
}
