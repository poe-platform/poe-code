use super::{Candidate, ControlFlow, Emit, Evaluation, JqFault, JqScope, MatchingList};

pub(super) fn evaluate(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    emit: &mut Emit<'_>,
) -> Evaluation {
    // Native yq accepts a signed decimal literal directly after `parent`.
    let argument = &expression["parent".len()..];
    let level = if argument.is_empty() || argument == "()" {
        1
    } else {
        let number = argument
            .strip_prefix('(')
            .and_then(|argument| argument.strip_suffix(')'))
            .ok_or("bad expression, please check expression syntax")?;
        let digits = number.strip_prefix(['+', '-']).unwrap_or(number);
        if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("bad expression, please check expression syntax".into());
        }
        number
            .parse::<i64>()
            .map_err(|_| format!("strconv.ParseInt: parsing \"{number}\": value out of range"))?
    };
    'inputs: for input in inputs {
        // Negative levels count from the root: -1 selects the root itself.
        let levels = if level < 0 {
            (input.path.len() as i64 + 1).saturating_add(level).max(0)
        } else {
            level
        };
        let mut candidate = input.current();
        let mut source = candidate.source.clone();
        for _ in 0..levels {
            vars.check_stack()?;
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            let parent = source
                .as_ref()
                .and_then(|source| source.borrow().parent.clone());
            let Some((parent, _)) = parent else {
                continue 'inputs;
            };
            source = Some(parent);
        }
        if levels > 0
            && let Some(source) = source
        {
            candidate = source.borrow().candidate.clone();
            candidate.source = Some(source);
        }
        if emit(candidate)?.is_break() {
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(MatchingList::Fresh))
}
