use super::super::yq_style::{Key, Style};
use super::{Candidate, JVal, JqFault, JqScope, aliases, charge, contains, integer};
use std::{collections::BTreeMap, rc::Rc};

pub(super) fn pick(
    input: &Candidate,
    keys: &Candidate,
    vars: &JqScope<'_>,
) -> Result<Candidate, JqFault> {
    if input
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        return Err("cannot pick indices from type  (alias)".into());
    }
    if !matches!(&*input.value, JVal::Array(_) | JVal::Object(_)) {
        return Err(format!(
            "cannot pick indices from type {} ()",
            input.assignment_tag()
        )
        .into());
    }
    let JVal::Array(requested) = &*keys.value else {
        return Err("pick expects an array of keys".into());
    };
    let mut entries = Vec::new();
    let mut items = Vec::new();
    let mut picked_keys = Vec::new();
    let mut children = BTreeMap::new();
    let mut remaining = vars.max_value_bytes;
    for (slot, requested) in requested.iter().enumerate() {
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(1)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        let (name, value, style, key) = match &*input.value {
            JVal::Object(source) => {
                let mut found = None;
                for (index, (name, value)) in source.iter().enumerate() {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1 + name.len())
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    let key = input.style.as_ref().and_then(|style| style.keys.get(index));
                    let fallback = JVal::Str(name.clone());
                    let matches = contains::matches(
                        contains::Node {
                            value: &keys.value,
                            style: keys.style.as_deref(),
                            spelling: None,
                        }
                        .child(&slot.to_string(), requested),
                        contains::Node {
                            value: &input.value,
                            style: input.style.as_deref(),
                            spelling: None,
                        }
                        .key(index, &fallback),
                        true,
                        vars,
                        0,
                    )?;
                    if matches {
                        let style = input
                            .style
                            .as_ref()
                            .and_then(|style| style.entry_style(name, index))
                            .cloned();
                        found = Some((name.clone(), value, style, key.cloned()));
                        break;
                    }
                }
                let Some(found) = found else { continue };
                found
            }
            JVal::Array(source) => {
                let key = keys.selected(requested.clone(), &slot.to_string(), None);
                let text = key
                    .scalar_spelling()
                    .map(str::to_owned)
                    .unwrap_or_else(|| requested.to_raw_string(true, false));
                let JVal::Number(index, _) =
                    integer(&text).map_err(|_| format!("cannot index array with {text}"))?
                else {
                    unreachable!()
                };
                if index < 0.0 || index >= source.len() as f64 {
                    continue;
                }
                let style = input
                    .style
                    .as_ref()
                    .and_then(|style| style.children.get(&(index as usize).to_string()))
                    .cloned();
                (
                    items.len().to_string(),
                    &source[index as usize],
                    style,
                    None,
                )
            }
            _ => unreachable!(),
        };
        charge(value, &mut remaining)?;
        let mut selected = Candidate {
            value: Rc::new(value.clone()),
            style,
            ..input.clone()
        };
        // Detached picks must keep aliases tied to the original document.
        aliases::retain_source(
            &Candidate {
                source: None,
                ..input.clone()
            },
            &mut selected,
        );
        let style = selected.style;
        let key = key.unwrap_or_else(|| Key {
            value: JVal::Str(name.clone()),
            style: None,
            value_style: Some(style.clone()),
        });
        charge(&key.value, &mut remaining)?;
        remaining = remaining
            .checked_sub(
                name.len()
                    + size_of::<Key>()
                    + 2 * size_of::<(String, Rc<Style>)>()
                    + key.style.as_ref().map_or(0, |style| style.bytes)
                    + 2 * style.as_ref().map_or(0, |style| style.bytes),
            )
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        if let Some(style) = &style {
            children.insert(name.clone(), style.clone());
        }
        if matches!(&*input.value, JVal::Object(_)) {
            let mut key = key;
            key.value_style = Some(style);
            picked_keys.push(key);
            entries.push((name, Rc::unwrap_or_clone(selected.value)));
        } else {
            items.push(Rc::unwrap_or_clone(selected.value));
        }
    }
    let source = input.style.as_deref();
    let mut style = Style::new(
        None,
        None,
        None,
        source.and_then(|style| style.anchor.clone()),
        source.is_some_and(|style| style.flow.get()),
        children,
        None,
        None,
        false,
        None,
        source.and_then(|style| style.custom_tag.clone()),
        None,
        picked_keys,
        None,
        source.and_then(|style| style.line_comment.clone()),
        source.is_some_and(|style| style.tagged.get()),
    );
    if let Some(source) = source
        && (!source.head_comment.is_empty() || !source.document_header.is_empty())
    {
        let style = Rc::make_mut(style.get_or_insert_with(|| {
            Rc::new(Style {
                bytes: size_of::<Style>(),
                ..Default::default()
            })
        }));
        style.head_comment = source.head_comment.clone();
        style.document_header = source.document_header.clone();
        style.bytes = style
            .bytes
            .saturating_add(source.head_comment.len())
            .saturating_add(source.document_header.len());
    }
    let value = if matches!(&*input.value, JVal::Object(_)) {
        JVal::Object(entries)
    } else {
        JVal::Array(items)
    };
    let mut remaining = vars.max_value_bytes;
    charge(&value, &mut remaining)?;
    if style.as_ref().is_some_and(|style| style.bytes > remaining) {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(Candidate {
        source: None,
        value: Rc::new(value),
        style,
        path: input.replacement_path(),
        key_node: None,
        parsed_children: false,
        scalar_text: None,
        ..input.clone()
    })
}
