use super::super::{jq_sort_input_error, sort_jval, yq_style::Style};
use super::{Candidate, JVal, JqFault, JqScope, charge, collect};
use std::{collections::BTreeMap, rc::Rc};

pub(super) fn apply(
    input: &Candidate,
    name: &str,
    argument: &str,
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
) -> Result<Candidate, JqFault> {
    let JVal::Array(items) = &*input.value else {
        return Err(jq_sort_input_error(&input.value, name, argument, vars));
    };
    let mut remaining = vars.max_value_bytes;
    let mut keyed = Vec::new();
    for (index, value) in items.iter().enumerate() {
        charge(value, &mut remaining)?;
        let member = input.selected(value.clone(), &index.to_string(), None);
        remaining = remaining
            .checked_sub(member.style.as_ref().map_or(0, |style| style.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        let key = JVal::Array(
            collect(argument, std::slice::from_ref(&member), vars, bindings)?
                .0
                .into_iter()
                .map(|candidate| (*candidate.value).clone())
                .collect(),
        );
        let before = remaining;
        charge(&key, &mut remaining)?;
        // Bound comparison work as well as key evaluation, including long keys.
        let work = (before - remaining).saturating_mul(items.len().ilog2() as usize + 1);
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(work)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        keyed.push((key, member));
    }
    // Stable ordering retains the original node when equal keys are deduplicated.
    keyed.sort_by(|left, right| sort_jval(&left.0, &right.0));
    if name == "group_by" {
        let groups = keyed
            .chunk_by(|left, right| left.0 == right.0)
            .map(|group| {
                sequence(
                    input,
                    group.iter().map(|(_, member)| member),
                    false,
                    &mut remaining,
                )
            })
            .collect::<Result<Vec<_>, _>>()?;
        sequence(input, groups.iter(), false, &mut remaining)
    } else {
        if name == "unique_by" {
            keyed.dedup_by(|left, right| left.0 == right.0);
        }
        sequence(
            input,
            keyed.iter().map(|(_, member)| member),
            true,
            &mut remaining,
        )
    }
}

fn sequence<'a>(
    input: &Candidate,
    members: impl Iterator<Item = &'a Candidate>,
    retain_style: bool,
    remaining: &mut usize,
) -> Result<Candidate, JqFault> {
    let mut style = if retain_style {
        input.style.as_deref().cloned().unwrap_or_default()
    } else {
        Style::default()
    };
    let child_bytes = |key: &String, child: &Rc<Style>| {
        key.len() + 2 * size_of::<(String, Rc<Style>)>() + child.bytes
    };
    for (key, child) in std::mem::take(&mut style.children) {
        style.bytes -= child_bytes(&key, &child);
    }
    style.bytes = style.bytes.max(size_of::<Style>());
    *remaining = remaining
        .checked_sub(size_of::<Candidate>() + style.bytes)
        .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    let mut values = Vec::new();
    for member in members {
        charge(&member.value, remaining)?;
        if let Some(child) = &member.style {
            let key = values.len().to_string();
            let bytes = child_bytes(&key, child);
            *remaining = remaining
                .checked_sub(bytes)
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
            style.bytes = style.bytes.saturating_add(bytes);
            style.children.insert(key, child.clone());
        }
        values.push((*member.value).clone());
    }
    Ok(Candidate {
        source: None,
        value: Rc::new(JVal::Array(values)),
        path: input.replacement_path(),
        key_node: None,
        parsed_children: false,
        style: Some(Rc::new(style)),
        scalar_text: None,
        missing: false,
        root: false,
        ..input.clone()
    })
}
