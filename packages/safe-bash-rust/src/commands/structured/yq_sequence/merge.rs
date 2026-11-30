//! Flagged multiplication uses the same recursive merge rules for maps and arrays.
use super::super::yq_style::Style;
use super::*;

pub(super) fn multiply(
    left: &Candidate,
    right: &Candidate,
    flags: &str,
    vars: &JqScope<'_>,
) -> Result<Candidate, JqFault> {
    let mut remaining = vars.max_value_bytes;
    // Admit the largest possible result before cloning: append+deep can retain
    // the RHS twice, once appended and once merged into the original indices.
    for candidate in [left, right]
        .into_iter()
        .chain(flags.contains('+').then_some(right))
    {
        charge(&candidate.value, &mut remaining)?;
        remaining = remaining
            .checked_sub(candidate.style.as_ref().map_or(0, |s| s.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    }
    let (l, r) = (&*left.value, &*right.value);
    let collection = matches!(
        (l, r),
        (JVal::Object(_), JVal::Object(_))
            | (JVal::Array(_), JVal::Array(_))
            | (JVal::Null, JVal::Array(_) | JVal::Object(_))
    );
    if collection {
        if left.style.as_ref().is_some_and(|s| s.alias.is_some())
            || right.style.as_ref().is_some_and(|s| s.alias.is_some())
        {
            return Err(format!(
                "cannot multiply {} with {}",
                if left.style.as_ref().is_some_and(|s| s.alias.is_some()) {
                    ""
                } else {
                    super::super::yq_tag(l)
                },
                if right.style.as_ref().is_some_and(|s| s.alias.is_some()) {
                    ""
                } else {
                    super::super::yq_tag(r)
                }
            )
            .into());
        }
        return merge(left, right, flags, vars, 0);
    }
    if let Some(alias) = left.multiply_alias(right, vars.max_value_bytes)? {
        return Ok(alias);
    }
    let value = arithmetic(
        left.arithmetic_value()?.as_ref(),
        right.arithmetic_value()?.as_ref(),
        "*",
        vars.max_value_bytes,
        (&left.nice_path(), &right.nice_path()),
        (left.scalar_spelling(), right.scalar_spelling()),
    )?;
    let style = arithmetic_style(left, right, "*", &value)?;
    Ok(Candidate {
        source: None,
        value: Rc::new(value),
        style,
        scalar_text: None,
        root: false,
        ..left.clone()
    })
}

fn merge(
    left: &Candidate,
    right: &Candidate,
    flags: &str,
    vars: &JqScope<'_>,
    depth: usize,
) -> Result<Candidate, JqFault> {
    vars.check_stack()?;
    if depth >= 128 {
        return Err(JqFault::Limit("maxDepth"));
    }
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let (l, r) = (&*left.value, &*right.value);
    let deep = flags.contains('d') && matches!((l, r), (JVal::Array(_), JVal::Array(_)));
    if flags.contains('n')
        && !matches!(l, JVal::Null)
        && !matches!((l, r), (JVal::Object(_), JVal::Object(_)))
        && !deep
    {
        return Ok(Candidate {
            source: None,
            root: false,
            ..left.clone()
        });
    }
    let mut source = left;
    let mut children = left
        .style
        .as_ref()
        .map_or_else(BTreeMap::new, |s| s.children.clone());
    let mut keys = left
        .style
        .as_ref()
        .map_or_else(Vec::new, |s| s.keys.clone());
    let value = if let JVal::Object(incoming) = r {
        let mut output = if let JVal::Object(items) = l {
            items.clone()
        } else {
            source = right;
            children.clear();
            keys.clear();
            Vec::new()
        };
        for (index, (name, _)) in incoming.iter().enumerate() {
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            let mut existing = None;
            for (index, (key, _)) in output.iter().enumerate() {
                vars.remaining_loop_iterations.set(
                    vars.remaining_loop_iterations
                        .get()
                        .checked_sub(1)
                        .ok_or(JqFault::Limit("maxSteps"))?,
                );
                if key == name {
                    existing = Some(index);
                    break;
                }
            }
            let incoming = right.entry(index);
            let child = if let Some(index) = existing {
                let mut base = left.selected(output[index].1.clone(), name);
                base.style = children.get(name).cloned();
                merge(&base, &incoming, flags, vars, depth + 1)?
            } else if flags.contains('?') {
                continue;
            } else if !matches!(l, JVal::Object(_)) && matches!(&*incoming.value, JVal::Object(_)) {
                merge(left, &incoming, flags, vars, depth + 1)?
            } else {
                incoming
            };
            if let Some(style) = child.style {
                children.insert(name.clone(), style);
            } else {
                children.remove(name);
            }
            if let Some(index) = existing {
                output[index].1 = (*child.value).clone();
            } else {
                if let Some(key) = child.key {
                    keys.push(key);
                }
                output.push((name.clone(), (*child.value).clone()));
            }
        }
        JVal::Object(output)
    } else if let (JVal::Array(items), JVal::Array(incoming)) = (l, r)
        && (flags.contains('+') || deep)
    {
        let mut output = items.clone();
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
                    children.insert(output.len().to_string(), style.clone());
                }
                output.push(value.clone());
            }
        }
        if deep {
            for (index, value) in incoming.iter().enumerate() {
                vars.remaining_loop_iterations.set(
                    vars.remaining_loop_iterations
                        .get()
                        .checked_sub(1)
                        .ok_or(JqFault::Limit("maxSteps"))?,
                );
                let key = index.to_string();
                let incoming = right.selected(value.clone(), &key);
                let child = if let Some(value) = output.get(index) {
                    let mut base = left.selected(value.clone(), &key);
                    base.style = children.get(&key).cloned();
                    merge(&base, &incoming, flags, vars, depth + 1)?
                } else {
                    incoming
                };
                if let Some(style) = child.style {
                    children.insert(key, style);
                } else {
                    children.remove(&key);
                }
                if index < output.len() {
                    output[index] = (*child.value).clone();
                } else {
                    output.push((*child.value).clone());
                }
            }
        }
        JVal::Array(output)
    } else {
        return Ok(Candidate {
            source: None,
            root: false,
            value: right.value.clone(),
            scalar_text: None,
            parsed_children: false,
            style: if matches!((l, r), (JVal::Array(_), JVal::Array(_))) {
                arithmetic_style(left, right, "*", r)?
            } else {
                right.style.clone()
            },
            ..left.clone()
        });
    };
    let base = source.style.as_deref();
    let style = Style::new(
        None,
        None,
        None,
        base.and_then(|s| s.anchor.clone()),
        matches!(l, JVal::Array(_) | JVal::Object(_)) && base.is_some_and(|s| s.flow.get()),
        children,
        None,
        None,
        false,
        None,
        base.and_then(|s| s.custom_tagged.clone()),
        None,
        keys,
        None,
        base.and_then(|s| s.line_comment.clone()),
        base.is_some_and(|s| s.tagged.get()),
    );
    let mut remaining = vars.max_value_bytes;
    charge(&value, &mut remaining)?;
    if style.as_ref().is_some_and(|s| s.bytes > remaining) {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(Candidate {
        source: None,
        value: Rc::new(value),
        style,
        scalar_text: None,
        parsed_children: false,
        root: false,
        ..left.clone()
    })
}
