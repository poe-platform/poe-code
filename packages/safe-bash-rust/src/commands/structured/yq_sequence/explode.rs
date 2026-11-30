use super::super::yq_style::{Key, Style};
use super::{Candidate, JVal, JqFault, JqScope, charge};
use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

// Values and key presentation must move together when merge entries disappear.
pub(super) fn expand(
    input: &Candidate,
    vars: &JqScope<'_>,
    remaining: &mut usize,
    depth: usize,
) -> Result<Candidate, JqFault> {
    vars.check_stack()?;
    if depth > 256 {
        return Err(JqFault::Limit("maxDepth"));
    }
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    if input
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        let expanded = expand(&input.alias_target()?, vars, remaining, depth + 1)?;
        return Ok(Candidate {
            value: expanded.value,
            style: expanded.style,
            ..input.clone()
        });
    }
    let mut children = BTreeMap::new();
    let mut keys = Vec::new();
    let child = |name: &str, value: &JVal, remaining: &mut usize| {
        expand(
            &Candidate {
                value: Rc::new(value.clone()),
                style: input
                    .style
                    .as_ref()
                    .and_then(|s| s.children.get(name).cloned()),
                ..input.clone()
            },
            vars,
            remaining,
            depth + 1,
        )
    };
    let value = match &*input.value {
        JVal::Array(items) => {
            let mut values = Vec::new();
            for (index, value) in items.iter().enumerate() {
                let name = index.to_string();
                let expanded = child(&name, value, remaining)?;
                values.push((*expanded.value).clone());
                if let Some(style) = expanded.style {
                    children.insert(name, style);
                }
            }
            JVal::Array(values)
        }
        JVal::Object(items) => {
            let mut entries = Vec::new();
            for (index, (name, value)) in items.iter().enumerate() {
                let key = input
                    .style
                    .as_ref()
                    .and_then(|s| s.keys.get(index))
                    .cloned()
                    .unwrap_or_else(|| Key {
                                value_style: None,
                        value: JVal::Str(name.clone()),
                        style: None,
                    });
                let key = expand(
                    &Candidate {
                        value: Rc::new(key.value),
                        style: key.style,
                        ..input.clone()
                    },
                    vars,
                    remaining,
                    depth + 1,
                )?;
                let merge = name == "<<"
                    && key.style.as_ref().is_none_or(|s| {
                        s.custom_tag.as_deref() == Some("!!merge")
                            || (s.quote.get().is_none()
                                && s.custom_tag.is_none()
                                && !s.string_tagged.get())
                    });
                entries.push((
                    name.clone(),
                    Key {
                                value_style: None,
                        value: (*key.value).clone(),
                        style: key.style,
                    },
                    child(name, value, remaining)?,
                    merge,
                ));
            }
            let spec = vars.yq.unwrap().merge_spec;
            let has_merge = entries.iter().any(|entry| entry.3);
            let mut blocked: BTreeSet<String> = entries
                .iter()
                .filter(|entry| !entry.3)
                .map(|entry| entry.0.clone())
                .collect();
            let mut values: Vec<(String, JVal)> = Vec::new();
            let mut positions = BTreeMap::new();
            let mut add = |name: &str, key: Key, node: &Candidate| {
                let position = if !spec
                    && has_merge
                    && let Some(&position) = positions.get(name)
                {
                    position
                } else {
                    let position = values.len();
                    positions.insert(name.to_owned(), position);
                    values.push((name.to_owned(), JVal::Null));
                    keys.push(key.clone());
                    position
                };
                values[position].1 = (*node.value).clone();
                keys[position] = key;
                if let Some(style) = &node.style {
                    children.insert(name.to_owned(), style.clone());
                } else {
                    children.remove(name);
                }
            };
            for (name, key, node, merge) in &entries {
                if !merge {
                    add(name, key.clone(), node);
                    continue;
                }
                if !spec {
                    vars.yq.unwrap().merge_warning.set(true);
                }
                let mut sources = if let JVal::Array(items) = &*node.value {
                    items
                        .iter()
                        .enumerate()
                        .map(|(i, value)| {
                            (
                                value,
                                node.style
                                    .as_ref()
                                    .and_then(|s| s.children.get(&i.to_string())),
                            )
                        })
                        .collect::<Vec<_>>()
                } else {
                    vec![(&*node.value, node.style.as_ref())]
                };
                if !spec {
                    sources.reverse();
                }
                for (value, style) in sources {
                    let JVal::Object(items) = value else {
                        return Err("merge requires a map or sequence of maps".into());
                    };
                    for (index, (name, value)) in items.iter().enumerate() {
                        if spec && blocked.contains(name) {
                            continue;
                        }
                        let key = style
                            .and_then(|s| s.keys.get(index))
                            .cloned()
                            .unwrap_or_else(|| Key {
                                value_style: None,
                                value: JVal::Str(name.clone()),
                                style: None,
                            });
                        add(
                            name,
                            key,
                            &Candidate {
                                value: Rc::new(value.clone()),
                                style: style.and_then(|s| s.children.get(name)).cloned(),
                                source: None,
                                ..node.clone()
                            },
                        );
                    }
                    if spec {
                        blocked.extend(items.iter().map(|(name, _)| name.clone()));
                    }
                }
            }
            JVal::Object(values)
        }
        value => value.clone(),
    };
    let source = input.style.as_deref();
    let mut style = Style::new(
        source.and_then(|s| s.quote.get()),
        source.and_then(|s| s.key_quote.get()),
        None,
        None,
        source.is_some_and(|s| s.flow.get()),
        children,
        source.and_then(|s| s.float.clone()),
        source.and_then(|s| s.null.clone()),
        source.is_some_and(|s| s.string_tagged.get()),
        source.and_then(|s| s.block.get()),
        source.and_then(|s| s.custom_tag.clone()),
        source.and_then(|s| s.typed.clone()),
        keys,
        source.and_then(|s| s.scalar_text.clone()),
        source.and_then(|s| s.line_comment.clone()),
        source.is_some_and(|s| s.tagged.get()),
    );
    if let Some(source) = source
        && (!source.document_header.is_empty() || source.empty_document)
    {
        let style = Rc::make_mut(style.get_or_insert_with(Rc::default));
        style.document_header = source.document_header.clone();
        style.empty_document = source.empty_document;
        style.bytes = style.bytes.saturating_add(source.document_header.len());
    }
    charge(&value, remaining)?;
    *remaining = remaining
        .checked_sub(style.as_ref().map_or(0, |s| s.bytes))
        .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    Ok(Candidate {
        value: Rc::new(value),
        style,
        ..input.clone()
    })
}
