use super::{Candidate, JVal, JqFault, JqScope, integer, parse_scalar_float, timestamp};
use std::borrow::Cow;

fn tag(candidate: &Candidate) -> &str {
    if candidate
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        return "";
    }
    candidate
        .style
        .as_ref()
        .and_then(|style| {
            style
                .custom_tag
                .as_deref()
                .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                .or_else(|| style.float.as_ref().map(|_| "!!float"))
                .or_else(|| style.null.as_ref().map(|_| "!!null"))
        })
        .unwrap_or_else(|| super::super::yq_tag(&candidate.value))
}

fn text(candidate: &Candidate) -> Cow<'_, str> {
    candidate
        .style
        .as_ref()
        .and_then(|style| style.alias.as_ref())
        .map(|alias| alias.name.as_str())
        .or_else(|| candidate.scalar_spelling())
        .map_or_else(
            || Cow::Owned(candidate.value.to_raw_string(true, false)),
            Cow::Borrowed,
        )
}

pub(super) fn compare(
    first: &Candidate,
    second: &Candidate,
    op: &str,
    vars: &JqScope<'_>,
) -> Result<bool, JqFault> {
    let left_tag = tag(first);
    let right_tag = tag(second);
    let left_alias = first
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some());
    if !left_alias {
        match &*first.value {
            JVal::Object(_) => return Err("maps not yet supported for comparison".into()),
            JVal::Array(_) => return Err("arrays not yet supported for comparison".into()),
            _ => {}
        }
    }
    if matches!(&*second.value, JVal::Array(_) | JVal::Object(_))
        || second
            .style
            .as_ref()
            .is_some_and(|style| style.alias.is_some())
    {
        return Err(format!(
            "{right_tag} ({}) cannot be subtracted from {left_tag}",
            second.nice_path()
        )
        .into());
    }
    let left_text = text(first);
    let right_text = text(second);
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(left_text.len().saturating_add(right_text.len()))
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let left = first.guessed_tag(&left_text, left_tag);
    let right = second.guessed_tag(&right_text, right_tag);
    let date_time =
        left_tag == "!!timestamp" || left == "!!str" && timestamp::is_timestamp(&left_text);
    let order = if date_time || left == "!!str" && right == "!!str" {
        left_text.cmp(&right_text)
    } else if left == "!!int" && right == "!!int" {
        super::super::compare_jval(&integer(&left_text)?, &integer(&right_text)?)
    } else if matches!(left.as_ref(), "!!int" | "!!float")
        && matches!(right.as_ref(), "!!int" | "!!float")
    {
        let left = parse_scalar_float(&left_text)?;
        let right = parse_scalar_float(&right_text)?;
        let Some(order) = left.partial_cmp(&right) else {
            return Ok(false);
        };
        order
    } else if left == "!!null" || right == "!!null" {
        return Ok(op.ends_with('=') && left == right);
    } else {
        return Err(format!("{left_tag} not yet supported for comparison").into());
    };
    Ok(match op {
        "<" => order.is_lt(),
        "<=" => order.is_le(),
        ">" => order.is_gt(),
        _ => order.is_ge(),
    })
}
