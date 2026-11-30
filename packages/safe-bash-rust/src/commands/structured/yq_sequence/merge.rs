use super::super::yq_style::Style;
use super::{Candidate, JVal, JqFault, JqScope, arithmetic, arithmetic_style, charge};
use std::{collections::BTreeMap, rc::Rc};

pub(super) fn multiply(
    left: &Candidate,
    right: &Candidate,
    operator: &str,
    vars: &JqScope<'_>,
) -> Result<Candidate, JqFault> {
    if let Some(result) = left.multiply_alias(right, vars.max_value_bytes)? {
        return Ok(result);
    }
    let tags = [left, right].map(|candidate| {
        if candidate
            .style
            .as_ref()
            .is_some_and(|style| style.alias.is_some())
        {
            ""
        } else {
            super::super::yq_tag(&candidate.value)
        }
    });
    if tags.contains(&"") {
        return Err(format!("cannot multiply {} with {}", tags[0], tags[1]).into());
    }
    let collections = matches!(
        (&*left.value, &*right.value),
        (JVal::Object(_), JVal::Object(_))
            | (JVal::Array(_), JVal::Array(_))
            | (JVal::Null, JVal::Object(_) | JVal::Array(_))
    );
    let result = if collections {
        let mut remaining = vars.max_value_bytes;
        merge(left, right, &operator[1..], vars, &mut remaining, 0)?
    } else {
        let value = arithmetic(
            left.arithmetic_value()?.as_ref(),
            right.arithmetic_value()?.as_ref(),
            "*",
            vars.max_value_bytes,
            (&left.nice_path(), &right.nice_path()),
            (left.scalar_spelling(), right.scalar_spelling()),
        )?;
        Candidate {
            style: arithmetic_style(left, right, "*", &value)?,
            value: Rc::new(value),
            scalar_text: None,
            ..left.clone()
        }
    };
    let mut remaining = vars.max_value_bytes;
    charge(&result.value, &mut remaining)?;
    if result.style.as_ref().is_some_and(|s| s.bytes > remaining) {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(Candidate {
        parsed_children: !matches!(&*result.value, JVal::Array(_) | JVal::Object(_))
            && left.parsed_children,
        value: result.value,
        style: result.style,
        scalar_text: result.scalar_text,
        source: None,
        root: false,
        missing: false,
        ..left.clone()
    })
}

fn child(parent: &Candidate, key: &str, index: usize, value: &JVal) -> Candidate {
    Candidate {
        value: Rc::new(value.clone()),
        style: parent
            .style
            .as_ref()
            .and_then(|s| s.entry_style(key, index).cloned()),
        scalar_text: None,
        source: None,
        ..parent.clone()
    }
}

fn merge(
    left: &Candidate,
    right: &Candidate,
    flags: &str,
    vars: &JqScope<'_>,
    remaining: &mut usize,
    depth: usize,
) -> Result<Candidate, JqFault> {
    if depth >= 128 {
        return Err(JqFault::Limit("maxDepth"));
    }
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let deep = flags.contains('d')
        && matches!(
            (&*left.value, &*right.value),
            (JVal::Array(_), JVal::Array(_))
        );
    if flags.contains('n')
        && !matches!(&*left.value, JVal::Null)
        && !matches!(
            (&*left.value, &*right.value),
            (JVal::Object(_), JVal::Object(_))
        )
        && !deep
    {
        return Ok(left.clone());
    }
    // Bound the copies at every level before allocating. Combined append/deep
    // merges may copy an incoming subtree more than once.
    for candidate in [left, right] {
        charge(&candidate.value, remaining)?;
        *remaining = remaining
            .checked_sub(candidate.style.as_ref().map_or(0, |s| s.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    }
    let (value, source, children, keys, flow) = match &*right.value {
        JVal::Object(incoming) => {
            let (mut entries, source) = if let JVal::Object(entries) = &*left.value {
                (entries.clone(), left)
            } else {
                (Vec::new(), right)
            };
            let mut positions: BTreeMap<String, usize> = entries
                .iter()
                .enumerate()
                .map(|(i, (key, _))| (key.clone(), i))
                .collect();
            let mut children = if matches!(&*left.value, JVal::Object(_)) {
                left.style
                    .as_ref()
                    .map_or_else(BTreeMap::new, |s| s.children.clone())
            } else {
                BTreeMap::new()
            };
            let mut keys = if matches!(&*left.value, JVal::Object(_)) {
                left.style
                    .as_ref()
                    .map_or_else(Vec::new, |s| s.keys.clone())
            } else {
                Vec::new()
            };
            let mut incoming_positions = BTreeMap::new();
            for (index, (key, _)) in incoming.iter().enumerate() {
                vars.remaining_loop_iterations.set(
                    vars.remaining_loop_iterations
                        .get()
                        .checked_sub(1)
                        .ok_or(JqFault::Limit("maxSteps"))?,
                );
                incoming_positions.insert(key, index);
            }
            for (key, _) in incoming {
                let Some(index) = incoming_positions.remove(key) else {
                    continue;
                };
                let value = &incoming[index].1;
                vars.remaining_loop_iterations.set(
                    vars.remaining_loop_iterations
                        .get()
                        .checked_sub(1)
                        .ok_or(JqFault::Limit("maxSteps"))?,
                );
                let rhs = child(right, key, index, value);
                let (position, merged) = if let Some(&position) = positions.get(key) {
                    let lhs = child(left, key, position, &entries[position].1);
                    (
                        position,
                        merge(&lhs, &rhs, flags, vars, remaining, depth + 1)?,
                    )
                } else {
                    if flags.contains('?') {
                        continue;
                    }
                    let merged = if !matches!(&*left.value, JVal::Object(_))
                        && matches!(value, JVal::Object(_))
                    {
                        merge(left, &rhs, flags, vars, remaining, depth + 1)?
                    } else {
                        rhs
                    };
                    let position = entries.len();
                    positions.insert(key.clone(), position);
                    entries.push((key.clone(), JVal::Null));
                    if let Some(metadata) = right.style.as_ref().and_then(|s| s.keys.get(index)) {
                        keys.push(metadata.clone());
                    }
                    (position, merged)
                };
                entries[position].1 = (*merged.value).clone();
                if let Some(key) = keys.get_mut(position) {
                    key.value_style = Some(merged.style.clone());
                }
                if let Some(style) = merged.style {
                    children.insert(key.clone(), style);
                } else {
                    children.remove(key);
                }
            }
            let flow = matches!(&*left.value, JVal::Object(entries) if !entries.is_empty())
                && source.style.as_ref().is_some_and(|s| s.flow.get());
            (JVal::Object(entries), source, children, keys, flow)
        }
        JVal::Array(incoming)
            if matches!(&*left.value, JVal::Array(_)) && (flags.contains('+') || deep) =>
        {
            let JVal::Array(existing) = &*left.value else {
                unreachable!()
            };
            let mut items = existing.clone();
            let mut children = left
                .style
                .as_ref()
                .map_or_else(BTreeMap::new, |s| s.children.clone());
            if flags.contains('+') && !flags.contains('n') {
                for (index, value) in incoming.iter().enumerate() {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    if let Some(style) = right
                        .style
                        .as_ref()
                        .and_then(|s| s.children.get(&index.to_string()))
                    {
                        children.insert(items.len().to_string(), style.clone());
                    }
                    items.push(value.clone());
                }
            }
            if deep {
                for (index, value) in incoming.iter().enumerate() {
                    let key = index.to_string();
                    let rhs = child(right, &key, index, value);
                    let merged = if let Some(value) = items.get(index) {
                        let lhs = Candidate {
                            value: Rc::new(value.clone()),
                            style: children.get(&key).cloned(),
                            ..left.clone()
                        };
                        merge(&lhs, &rhs, flags, vars, remaining, depth + 1)?
                    } else {
                        vars.remaining_loop_iterations.set(
                            vars.remaining_loop_iterations
                                .get()
                                .checked_sub(1)
                                .ok_or(JqFault::Limit("maxSteps"))?,
                        );
                        rhs
                    };
                    if index < items.len() {
                        items[index] = (*merged.value).clone();
                    } else {
                        items.push((*merged.value).clone());
                    }
                    if let Some(style) = merged.style {
                        children.insert(key, style);
                    } else {
                        children.remove(&key);
                    }
                }
            }
            (
                JVal::Array(items),
                left,
                children,
                Vec::new(),
                left.style.as_ref().is_some_and(|s| s.flow.get()),
            )
        }
        _ => {
            let mut result = right.clone();
            let target = left
                .style
                .as_ref()
                .and_then(|style| style.updated(&left.value, &right.value));
            result.style =
                Style::assigned(target.as_deref(), right.style.as_deref(), &right.value, true);
            if matches!(
                (&*left.value, &*right.value),
                (JVal::Array(_), JVal::Array(_))
            ) {
                result.style = arithmetic_style(left, right, "*", &right.value)?;
            }
            return Ok(result);
        }
    };
    let s = source.style.as_deref();
    let style = Style::new(
        s.and_then(|s| s.quote.get()),
        s.and_then(|s| s.key_quote.get()),
        s.and_then(|s| s.alias.clone()),
        s.and_then(|s| s.anchor.clone()),
        flow,
        children,
        s.and_then(|s| s.float.clone()),
        s.and_then(|s| s.null.clone()),
        s.is_some_and(|s| s.string_tagged.get()),
        s.and_then(|s| s.block.get()),
        s.and_then(|s| s.custom_tag.clone()),
        s.and_then(|s| s.typed.clone()),
        keys,
        None,
        s.and_then(|s| s.line_comment.clone()),
        s.is_some_and(|s| s.tagged.get()),
    );
    Ok(Candidate {
        value: Rc::new(value),
        style,
        scalar_text: None,
        ..left.clone()
    })
}
