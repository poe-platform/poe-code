use super::{Candidate, JVal, JqFault, JqScope, charge};
use std::{collections::BTreeMap, rc::Rc};

pub(super) fn sort(input: &Candidate, vars: &JqScope<'_>) -> Result<(), JqFault> {
    if input
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        return Ok(());
    }
    let JVal::Object(entries) = &*input.value else {
        return Ok(());
    };
    let mut remaining = vars.max_value_bytes;
    charge(&input.value, &mut remaining)?;
    let mut ordered = BTreeMap::new();
    for (index, (name, _)) in entries.iter().enumerate() {
        let key = input.style.as_ref().and_then(|style| style.keys.get(index));
        let text = key.map_or_else(
            || name.clone(),
            |key| {
                let candidate = Candidate {
                    value: Rc::new(key.value.clone()),
                    style: key.style.clone(),
                    scalar_text: None,
                    source: None,
                    ..input.clone()
                };
                if let Some(alias) = candidate
                    .style
                    .as_ref()
                    .and_then(|style| style.alias.as_ref())
                {
                    alias.name.clone()
                } else if matches!(key.value, JVal::Array(_) | JVal::Object(_)) {
                    String::new()
                } else {
                    candidate
                        .scalar_spelling()
                        .map(str::to_owned)
                        .unwrap_or_else(|| key.value.to_raw_string(true, false))
                }
            },
        );
        // Bound tree comparisons, key storage, and construction as well as traversal.
        let work =
            (text.len() + 1).saturating_mul(entries.len().ilog2().saturating_add(1) as usize);
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(work)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        remaining = remaining
            .checked_sub(text.len() + size_of::<(String, usize, usize)>())
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        let entry = ordered.entry(text).or_insert((index, 0usize));
        entry.0 = index;
        entry.1 += 1;
    }
    let mut result = input.clone();
    let mut values = Vec::with_capacity(entries.len());
    let mut keys = Vec::new();
    for (index, count) in ordered.into_values() {
        for _ in 0..count {
            charge(&entries[index].1, &mut remaining)?;
            values.push(entries[index].clone());
            if let Some(key) = input.style.as_ref().and_then(|style| style.keys.get(index)) {
                keys.push(key.clone());
            }
        }
    }
    result.value = Rc::new(JVal::Object(values));
    if let Some(style) = &mut result.style {
        let style = Rc::make_mut(style);
        let key_bytes = |key: &super::super::yq_style::Key| {
            size_of::<super::super::yq_style::Key>()
                + match &key.value {
                    JVal::Str(value) => value.len(),
                    JVal::Number(_, Some(text)) => text.text().len(),
                    _ => 0,
                }
                + key.style.as_ref().map_or(0, |style| style.bytes)
                + key.value_style.as_ref().and_then(Option::as_ref).map_or(0, |style| style.bytes)
        };
        style.bytes -= style.keys.iter().map(key_bytes).sum::<usize>();
        style.bytes = keys.iter().fold(style.bytes, |bytes, key| {
            bytes.saturating_add(key_bytes(key))
        });
        style.keys = keys;
    }
    result.commit(vars)
}
