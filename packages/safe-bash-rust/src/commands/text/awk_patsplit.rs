use super::{AwkState, Scalar, ZeroRegex, eval_awk_text};

pub(super) fn evaluate(args: &[String], state: &mut AwkState) -> Result<Scalar, String> {
    let text = eval_awk_text(&args[0], state);
    let target = args[1].trim();
    let pattern = if let Some(pattern) = args.get(2) {
        let raw = pattern.trim();
        if raw.starts_with('/') && raw.ends_with('/') && raw.len() >= 2 {
            raw[1..raw.len() - 1].to_owned()
        } else {
            eval_awk_text(raw, state)
        }
    } else {
        eval_awk_text("FPAT", state)
    };
    let separators = args.get(3).map(|name| name.trim());
    if pattern.is_empty() {
        return Err("patsplit: third argument must be non-null".into());
    }
    if separators == Some(target) {
        return Err("patsplit arrays must be distinct".into());
    }
    for name in [Some(target), separators].into_iter().flatten() {
        if !state.arrays.contains_key(name)
            && state
                .vars
                .get(name)
                .is_some_and(|value| !matches!(value, Scalar::Untyped))
        {
            return Err(format!("attempt to use scalar '{name}' as an array"));
        }
        state.arrays.entry(name.to_owned()).or_default().clear();
    }
    if text.is_empty() || state.runtime_err.is_some() {
        return Ok(Scalar::Number(0.0));
    }

    let budget = state.budget;
    let memory = budget.alloc_guard.scope();
    let mut entries = 0usize;
    // Include arrays retained by earlier calls while admitting the new fields.
    for array in state.arrays.values() {
        for (key, value) in array {
            budget.tick_iteration()?;
            entries += 1;
            let bytes = match value {
                Scalar::Text(text) | Scalar::NumericText(text, _) => text.len(),
                _ => 0,
            };
            memory
                .reserve(size_of::<(String, Scalar)>() + key.len() + bytes)
                .map_err(|error| budget.record_exceeded(error))?;
        }
    }
    let mut insert = |name: &str, index: usize, value: &str| -> Result<(), String> {
        budget.tick_iteration()?;
        if entries >= budget.limits.max_expansion_fields {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxExpansionFields",
                budget.limits.max_expansion_fields,
            )));
        }
        let key = index.to_string();
        memory
            .reserve(size_of::<(String, Scalar)>() + key.len() + value.len())
            .map_err(|error| budget.record_exceeded(error))?;
        state
            .arrays
            .get_mut(name)
            .unwrap()
            .insert(key, Scalar::input(value.to_owned()));
        entries += 1;
        Ok(())
    };
    let mut count = 0;
    let mut end = 0;
    let mut previous_end = None;
    let mut result = Ok(());
    ZeroRegex::awk(&pattern, false).scan_bounded(
        text.as_bytes(),
        false,
        |bytes| {
            budget
                .tick_iteration()
                .and_then(|()| memory.reserve(bytes))
                .map_err(|error| budget.record_exceeded(error))
                .ok()
        },
        |start, stop, _| {
            // Do not emit an empty field immediately after a nonempty match.
            if start == stop && previous_end == Some(start) {
                return true;
            }
            result = (|| {
                if let Some(name) = separators {
                    insert(name, count, &text[end..start])?;
                }
                insert(target, count + 1, &text[start..stop])
            })();
            if result.is_err() {
                return false;
            }
            count += 1;
            end = stop;
            previous_end = Some(stop);
            true
        },
    );
    result?;
    budget.check_exceeded()?;
    if let Some(name) = separators {
        insert(name, count, &text[end..])?;
    }
    Ok(Scalar::Number(count as f64))
}
