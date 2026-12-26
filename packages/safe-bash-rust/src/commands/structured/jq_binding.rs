use super::jq_generator::{Flow, visit_jq};
use super::jq_index::index_value;
use super::{JVal, JqScope, split_jq_binary, split_jq_top};

pub(super) fn collect_vars(pattern: &str, names: &mut Vec<String>) {
    let pattern = pattern.trim();
    if let Some(name) = pattern.strip_prefix('$') {
        if !names.iter().any(|old| old == name) {
            names.push(name.into());
        }
    } else if pattern.starts_with(['[', '{']) && pattern.len() >= 2 {
        let inner = &pattern[1..pattern.len() - 1];
        for entry in split_jq_top(inner, ',').unwrap_or_else(|| vec![inner.into()]) {
            if pattern.starts_with('{')
                && let Some((key, value)) = split_jq_binary(&entry, ":")
            {
                if key.trim().starts_with('$') {
                    collect_vars(&key, names);
                }
                collect_vars(&value, names);
            } else {
                collect_vars(&entry, names);
            }
        }
    }
}

pub(super) fn bind<'a>(
    pattern: &str,
    value: &JVal,
    vars: &JqScope<'a>,
    bound: &mut JqScope<'a>,
    emit: &mut dyn FnMut(&mut JqScope<'a>) -> Flow,
) -> Flow {
    vars.check_stack()?;
    let pattern = pattern.trim();
    if let Some(name) = pattern.strip_prefix('$') {
        bound.bindings.insert(name.trim().into(), value.clone());
        return emit(bound);
    }
    let array = pattern.starts_with('[') && pattern.ends_with(']');
    if array || (pattern.starts_with('{') && pattern.ends_with('}')) {
        let inner = pattern[1..pattern.len() - 1].trim();
        let entries = split_jq_top(inner, ',').unwrap_or_else(|| {
            if inner.is_empty() {
                Vec::new()
            } else {
                vec![inner.into()]
            }
        });
        return fields(&entries, value, vars, bound, array.then_some(0), emit);
    }
    Err("invalid binding pattern".into())
}

fn fields<'a>(
    entries: &[String],
    value: &JVal,
    vars: &JqScope<'a>,
    bound: &mut JqScope<'a>,
    index: Option<usize>,
    emit: &mut dyn FnMut(&mut JqScope<'a>) -> Flow,
) -> Flow {
    vars.check_stack()?;
    let Some((entry, tail)) = entries.split_first() else {
        return emit(bound);
    };
    if let Some(index) = index {
        return bind(
            entry,
            index_value(value, &JVal::Number(index as f64, None))?,
            vars,
            bound,
            &mut |next| fields(tail, value, vars, next, Some(index + 1), emit),
        );
    }
    let (key, pattern) =
        split_jq_binary(entry, ":").unwrap_or_else(|| (entry.clone(), entry.clone()));
    let key = key.trim();
    let mut select = |key_value| {
        let selected = index_value(value, &key_value)?;
        bind(&pattern, selected, vars, bound, &mut |next| {
            if let Some(name) = key.strip_prefix('$') {
                // {$row:[$row]} binds the parent field after the nested pattern.
                next.bindings.insert(name.into(), selected.clone());
            }
            fields(tail, value, vars, next, None, emit)
        })
    };
    if key.starts_with('(') {
        // Keys see this object's input and the scope before any pattern bindings.
        visit_jq(key, value, vars, &mut select)
    } else {
        select(JVal::Str(
            key.trim_start_matches('$').trim_matches('"').into(),
        ))
    }
}
