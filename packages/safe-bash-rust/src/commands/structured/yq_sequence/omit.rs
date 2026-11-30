use super::{Candidate, JVal, JqFault, JqScope, MatchingList, charge, contains};
use std::{collections::BTreeMap, ops::ControlFlow, rc::Rc};

pub(super) fn evaluate(
    inputs: &[Candidate],
    argument: Option<&Candidate>,
    vars: &JqScope<'_>,
    emit: &mut dyn FnMut(Candidate) -> Result<ControlFlow<()>, JqFault>,
) -> Result<ControlFlow<(), MatchingList>, JqFault> {
    let mut remaining = vars.max_value_bytes;
    let mut requested = Vec::new();
    let mut fallback_keys = Vec::new();
    if let Some(argument) = argument
        && argument
            .style
            .as_ref()
            .is_none_or(|style| style.alias.is_none())
    {
        let node = contains::Node {
            value: &argument.value,
            style: argument.style.as_deref(),
            spelling: argument.scalar_spelling(),
        };
        // A mapping argument supplies alternating keys and values, just like yq content.
        let count = match &*argument.value {
            JVal::Array(items) => items.len(),
            JVal::Object(items) => items.len().saturating_mul(2),
            _ => 0,
        };
        remaining = remaining
            .checked_sub(count.saturating_mul(size_of::<contains::Node<'_>>()))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(count)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        match &*argument.value {
            JVal::Array(items) => {
                for (index, value) in items.iter().enumerate() {
                    requested.push(node.child(&index.to_string(), value));
                }
            }
            JVal::Object(items) => {
                charge(&argument.value, &mut remaining)?;
                fallback_keys.extend(items.iter().map(|(name, _)| JVal::Str(name.clone())));
                for (index, (name, value)) in items.iter().enumerate() {
                    requested.push(node.key(index, &fallback_keys[index]));
                    requested.push(contains::Node {
                        value,
                        style: argument
                            .style
                            .as_ref()
                            .and_then(|style| style.entry_style(name, index).map(AsRef::as_ref)),
                        spelling: None,
                    });
                }
            }
            _ => {}
        }
    }
    let unchanged = requested.is_empty()
        || inputs.iter().any(|input| {
            let input = input.current();
            input
                .style
                .as_ref()
                .is_some_and(|style| style.alias.is_some())
                || !matches!(&*input.value, JVal::Array(_) | JVal::Object(_))
        });
    if unchanged {
        for input in inputs {
            if emit(input.current())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Input));
    }
    for input in inputs {
        let input = input.current();
        charge(&input.value, &mut remaining)?;
        remaining = remaining
            .checked_sub(input.style.as_ref().map_or(0, |style| style.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        let mut result = Candidate {
            source: None,
            path: input.replacement_path(),
            key_node: None,
            parsed_children: false,
            ..input.clone()
        };
        let mut children = BTreeMap::new();
        let mut keys = Vec::new();
        let node = contains::Node {
            value: &input.value,
            style: input.style.as_deref(),
            spelling: None,
        };
        let omitted = |key: contains::Node<'_>| -> Result<bool, JqFault> {
            for requested in &requested {
                if contains::matches(*requested, key, true, vars, 0)? {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        result.value = Rc::new(match &*input.value {
            JVal::Object(entries) => {
                let mut retained = Vec::new();
                for (index, (name, value)) in entries.iter().enumerate() {
                    let fallback = JVal::Str(name.clone());
                    if omitted(node.key(index, &fallback))? {
                        continue;
                    }
                    charge(value, &mut remaining)?;
                    retained.push((name.clone(), value.clone()));
                    if let Some(style) = &input.style {
                        if let Some(key) = style.keys.get(index) {
                            keys.push(key.clone());
                        }
                        if let Some(child) = style.entry_style(name, index) {
                            children.insert(name.clone(), child.clone());
                        }
                    }
                }
                JVal::Object(retained)
            }
            JVal::Array(items) => {
                let mut retained = Vec::new();
                for (index, value) in items.iter().enumerate() {
                    let key = JVal::Number(index as f64, None);
                    if omitted(contains::Node {
                        value: &key,
                        style: None,
                        spelling: None,
                    })? {
                        continue;
                    }
                    charge(value, &mut remaining)?;
                    if let Some(child) = input
                        .style
                        .as_ref()
                        .and_then(|style| style.children.get(&index.to_string()))
                    {
                        children.insert(retained.len().to_string(), child.clone());
                    }
                    retained.push(value.clone());
                }
                JVal::Array(retained)
            }
            _ => unreachable!(),
        });
        if let Some(style) = &mut result.style {
            let style = Rc::make_mut(style);
            style.children = children;
            style.keys = keys;
            // The original style size remains a conservative retained-memory bound.
        }
        if emit(result)?.is_break() {
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(MatchingList::Fresh))
}
