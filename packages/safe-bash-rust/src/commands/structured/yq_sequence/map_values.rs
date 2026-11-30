use super::{Candidate, JVal, JqFault, JqScope, charge, collect};
use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

pub(super) fn apply(
    input: &Candidate,
    argument: &str,
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
) -> Result<(), JqFault> {
    let base = input.alias_target()?.current();
    if matches!(&*base.value, JVal::Null) {
        base.replace(
            Candidate {
                source: None,
                value: Rc::new(JVal::Array(Vec::new())),
                style: None,
                scalar_text: None,
                ..base.clone()
            },
            true,
            false,
            vars,
        )?;
    }
    let members = members(&base, vars, bindings, 0)?;
    let mut replacements = Vec::with_capacity(members.len());
    let mut remaining = vars.max_value_bytes;
    // Evaluate all children before replacing any, so parent sees the original
    // collection. Evaluate the whole RHS even though only its first result wins.
    for member in &members {
        let replacement = collect(argument, std::slice::from_ref(member), vars, bindings)?
            .0
            .into_iter()
            .next();
        if let Some(replacement) = &replacement {
            charge(&replacement.value, &mut remaining)?;
            remaining = remaining
                .checked_sub(replacement.style.as_ref().map_or(0, |style| style.bytes))
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        }
        replacements.push(replacement);
    }
    let mut removed = BTreeSet::new();
    for (member, replacement) in members.iter().zip(replacements).rev() {
        if let Some(replacement) = replacement {
            member.replace(replacement.current(), true, false, vars)?;
        } else if input
            .style
            .as_ref()
            .is_none_or(|style| style.alias.is_none())
            && let Some((parent, JVal::Number(index, _))) = member
                .source
                .as_ref()
                .and_then(|source| source.borrow().parent.clone())
            && input
                .source
                .as_ref()
                .is_some_and(|source| Rc::ptr_eq(source, &parent))
        {
            removed.insert(index as usize);
        }
    }
    if removed.is_empty() {
        return Ok(());
    }
    let mut result = input.current();
    let mut children = BTreeMap::new();
    let mut keys = Vec::new();
    let length = match &*result.value {
        JVal::Array(items) => items.len(),
        JVal::Object(entries) => entries.len(),
        _ => 0,
    };
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(length.saturating_mul(removed.len().ilog2() as usize + 1))
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    // Retain exact positions in one pass: del(key) would also remove earlier
    // duplicates, and repeated vector removal would make filtering quadratic.
    let value = match &*result.value {
        JVal::Array(items) => {
            let mut retained = Vec::new();
            for (index, item) in items.iter().enumerate() {
                if removed.contains(&index) {
                    continue;
                }
                if let Some(child) = result
                    .style
                    .as_ref()
                    .and_then(|style| style.children.get(&index.to_string()))
                {
                    children.insert(retained.len().to_string(), child.clone());
                }
                retained.push(item.clone());
            }
            JVal::Array(retained)
        }
        JVal::Object(entries) => {
            let mut retained = Vec::new();
            for (index, (name, value)) in entries.iter().enumerate() {
                if removed.contains(&index) {
                    continue;
                }
                if let Some(style) = &result.style {
                    if let Some(key) = style.keys.get(index) {
                        keys.push(key.clone());
                    }
                    if let Some(child) = style.entry_style(name, index) {
                        children.insert(name.clone(), child.clone());
                    }
                }
                retained.push((name.clone(), value.clone()));
            }
            JVal::Object(retained)
        }
        _ => return Ok(()),
    };
    if let Some(style) = &result.style {
        let mut filtered = super::super::yq_style::Style::new(
            style.quote.get(),
            style.key_quote.get(),
            style.alias.clone(),
            style.anchor.clone(),
            style.flow.get(),
            children,
            style.float.clone(),
            style.null.clone(),
            style.string_tagged.get(),
            style.block.get(),
            style.custom_tag.clone(),
            style.typed.clone(),
            keys,
            style.scalar_text.clone(),
            style.line_comment.clone(),
            style.tagged.get(),
        )
        .unwrap_or_default();
        let header = Rc::make_mut(&mut filtered);
        header.document_header = style.document_header.clone();
        header.head_comment = style.head_comment.clone();
        header.bytes = header
            .bytes
            .saturating_add(header.document_header.len())
            .saturating_add(header.head_comment.len());
        result.style = Some(filtered);
    }
    result.value = Rc::new(value);
    result.commit(vars)
}

// Resolve inherited keys through the existing property lookup so merge precedence
// and mutations both refer to the original anchor, not an expanded copy.
fn members(
    input: &Candidate,
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
    depth: usize,
) -> Result<Vec<Candidate>, JqFault> {
    if depth > 256 {
        return Err(JqFault::Limit("maxDepth"));
    }
    vars.check_stack()?;
    let input = input.alias_target()?.current();
    let selected = collect(".[]", std::slice::from_ref(&input), vars, bindings)?.0;
    let mut names = Vec::new();
    let mut seen = BTreeSet::new();
    let mut merged = false;
    for child in &selected {
        let name = child.path.last().and_then(|key| {
            if let JVal::Str(name) = key {
                Some(name)
            } else {
                None
            }
        });
        let is_merge = name.is_some_and(|name| name == "<<")
            && child
                .key
                .as_ref()
                .and_then(|key| key.style.as_ref())
                .is_none_or(|style| {
                    style.custom_tag.as_deref() == Some("!!merge")
                        || (style.quote.get().is_none()
                            && style.custom_tag.is_none()
                            && !style.string_tagged.get())
                });
        if is_merge {
            merged = true;
            let source = child.alias_target()?.current();
            let sources = if matches!(&*source.value, JVal::Array(_)) {
                collect(".[]", std::slice::from_ref(&source), vars, bindings)?.0
            } else {
                vec![source]
            };
            for source in sources {
                for member in members(&source, vars, bindings, depth + 1)? {
                    if let Some(JVal::Str(name)) = member.path.last()
                        && seen.insert(name.clone())
                    {
                        names.push(name.clone());
                    }
                }
            }
        } else if let Some(name) = name
            && seen.insert(name.clone())
        {
            names.push(name.clone());
        }
    }
    if !merged {
        return Ok(selected);
    }
    let mut output = Vec::new();
    for name in names {
        if let Some(child) = input.property(&name, vars, 0)? {
            output.push(child);
        }
    }
    Ok(output)
}
