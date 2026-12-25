use super::{ExecutionBudget, Scalar, ZeroRegex};

pub(super) fn split(
    pattern: &str,
    text: &str,
    ignore_case: bool,
    budget: &ExecutionBudget,
) -> Result<Vec<String>, String> {
    let memory = budget.alloc_guard.scope();
    let mut fields = Vec::new();
    let mut previous_end = None;
    let mut result = Ok(());
    ZeroRegex::awk(pattern, ignore_case).scan_bounded(
        text.as_bytes(),
        false,
        |bytes| {
            budget
                .tick_iteration()
                .and_then(|()| memory.reserve(bytes))
                .map_err(|error| budget.record_exceeded(error))
                .ok()
        },
        |start, end, _| {
            // As in patsplit, suppress an empty match just after a nonempty one.
            if start == end && previous_end == Some(start) {
                return true;
            }
            result = (|| {
                budget.tick_iteration()?;
                if fields.len() >= budget.limits.max_expansion_fields {
                    return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxExpansionFields",
                        budget.limits.max_expansion_fields,
                    )));
                }
                // Include the field's scalar representation and both vectors
                // while set_line converts the matched strings to input values.
                memory
                    .reserve(size_of::<Scalar>() + size_of::<String>() + end - start)
                    .map_err(|error| budget.record_exceeded(error))?;
                fields.push(text[start..end].to_owned());
                previous_end = Some(end);
                Ok(())
            })();
            result.is_ok()
        },
    );
    result?;
    budget.check_exceeded()?;
    Ok(fields)
}
