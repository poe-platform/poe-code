use super::{Candidate, JVal, JqFault, JqScope, Source, charge};
use crate::commands::structured::yq_style::Style;
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

impl Candidate {
    pub(super) fn source_root(&self) -> Option<Rc<RefCell<Source>>> {
        let mut source = self.source.clone()?;
        loop {
            let parent = source.borrow().parent.clone();
            let Some((parent, _)) = parent else { break };
            source = parent;
        }
        Some(source)
    }

    // Paths distinguish repeated anchor names; a copied document's aliases
    // still refer to its original source, not matching paths in the destination.
    pub(super) fn alias_target(&self) -> Result<Self, JqFault> {
        let Some(alias) = self.style.as_ref().and_then(|style| style.alias.as_ref()) else {
            return Ok(self.clone());
        };
        let Some(source) = alias.source.clone().or_else(|| self.source_root()) else {
            return Ok(self.clone());
        };
        let mut root = source.borrow().candidate.clone();
        root.source = Some(source);
        root.at_path(&alias.path)
    }
}

fn has_alias(style: &Style) -> bool {
    style.alias.is_some() || style.children.values().any(|child| has_alias(child))
}

// Bind only across source documents. Binding a document to itself would create
// an Rc cycle and would also change ordinary in-document anchor edits.
pub(super) fn retain_source(target: &Candidate, replacement: &mut Candidate) {
    fn bind(style: &mut Rc<Style>, source: &Rc<RefCell<Source>>) {
        let style = Rc::make_mut(style);
        if let Some(alias) = &mut style.alias {
            if alias.source.is_none() {
                alias.source = Some(source.clone());
            }
        } else {
            for child in style.children.values_mut() {
                bind(child, source);
            }
        }
    }
    let Some(source) = replacement.source_root() else {
        return;
    };
    if target
        .source_root()
        .is_some_and(|target| Rc::ptr_eq(&target, &source))
    {
        return;
    }
    if let Some(style) = &mut replacement.style
        && has_alias(style)
    {
        bind(style, &source);
    }
}

// Refresh the expanded values used by JSON and expression evaluation without
// replacing the YAML alias nodes. Work and expanded storage remain bounded.
fn refresh(
    candidate: &Candidate,
    root: &Candidate,
    vars: &JqScope<'_>,
    depth: usize,
) -> Result<Candidate, JqFault> {
    if depth > 256 {
        return Err(JqFault::Limit("maxDepth"));
    }
    let Some(style) = &candidate.style else {
        return Ok(candidate.clone());
    };
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let mut result = candidate.clone();
    let mut children = BTreeMap::new();
    if let Some(alias) = &style.alias {
        let source = alias.source.as_ref().map(|source| {
            let mut root = source.borrow().candidate.clone();
            root.source = Some(source.clone());
            root
        });
        let root = source.as_ref().unwrap_or(root);
        let target = refresh(&root.at_path(&alias.path)?, root, vars, depth + 1)?;
        let mut remaining = vars.max_value_bytes;
        charge(&target.value, &mut remaining)?;
        result.style = Style::assigned(Some(style), target.style.as_deref(), &target.value, true);
        result.value = target.value;
        result.scalar_text = target.scalar_text;
        if result
            .style
            .as_ref()
            .is_some_and(|style| style.bytes > remaining)
        {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        return Ok(result);
    } else {
        let mut remaining = vars.max_value_bytes;
        charge(&candidate.value, &mut remaining)?;
        for (key, child_style) in &style.children {
            let key_value = if matches!(&*candidate.value, JVal::Array(_)) {
                JVal::Number(key.parse::<usize>().unwrap_or_default() as f64, None)
            } else {
                JVal::Str(key.clone())
            };
            let child = Candidate {
                value: Rc::new(
                    super::super::jq_index::index_value(&candidate.value, &key_value)?.clone(),
                ),
                style: Some(child_style.clone()),
                source: None,
                ..candidate.clone()
            };
            let refreshed = refresh(&child, root, vars, depth + 1)?;
            let mut previous = vars.max_value_bytes;
            charge(&child.value, &mut previous)?;
            remaining += vars.max_value_bytes - previous;
            charge(&refreshed.value, &mut remaining)?;
            super::super::set_jq_jval_path(
                Rc::make_mut(&mut result.value),
                &[key_value],
                (*refreshed.value).clone(),
            )?;
            if let Some(style) = refreshed.style {
                children.insert(key.clone(), style);
            }
        }
    }
    let mut refreshed_style = (**style).clone();
    refreshed_style.bytes -= style
        .children
        .values()
        .map(|child| child.bytes)
        .sum::<usize>();
    refreshed_style.bytes = children
        .values()
        .fold(refreshed_style.bytes, |bytes, child| {
            bytes.saturating_add(child.bytes)
        });
    refreshed_style.children = children;
    result.style = Some(Rc::new(refreshed_style));
    let mut remaining = vars.max_value_bytes;
    charge(&result.value, &mut remaining)?;
    if result
        .style
        .as_ref()
        .is_some_and(|style| style.bytes > remaining)
    {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(result)
}

pub(super) fn refresh_sources(
    root: &Rc<RefCell<Source>>,
    vars: &JqScope<'_>,
) -> Result<(), JqFault> {
    let candidate = root.borrow().candidate.clone();
    if !candidate
        .style
        .as_ref()
        .is_some_and(|style| has_alias(style))
    {
        return Ok(());
    }
    sync(root, refresh(&candidate, &candidate, vars, 0)?)
}

fn sync(source: &Rc<RefCell<Source>>, candidate: Candidate) -> Result<(), JqFault> {
    let children = {
        let mut node = source.borrow_mut();
        node.candidate = candidate.clone();
        node.children
            .values()
            .filter_map(std::rc::Weak::upgrade)
            .collect::<Vec<_>>()
    };
    for child in children {
        let key = child.borrow().parent.as_ref().unwrap().1.clone();
        let mut selected = candidate.at_path(&[key])?;
        if child.borrow().candidate.key_node == Some(true) {
            selected = selected.mapping_key(selected.path.last().unwrap());
        }
        sync(&child, selected)?;
    }
    Ok(())
}

// Alias links must survive key renames, including duplicate destination names.
// Use the entry positions already understood by source paths before names change.
pub(super) fn index_paths(root: &Rc<RefCell<Source>>, vars: &JqScope<'_>) -> Result<(), JqFault> {
    fn index(
        style: &mut Rc<Style>,
        root: &Candidate,
        vars: &JqScope<'_>,
        depth: usize,
    ) -> Result<(), JqFault> {
        if depth > 256 {
            return Err(JqFault::Limit("maxDepth"));
        }
        vars.check_stack()?;
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(1)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        let style = Rc::make_mut(style);
        if let Some(alias) = &mut style.alias {
            if alias.source.is_some() {
                return Ok(());
            }
            let mut node = root.clone();
            for segment in &mut alias.path {
                if let (JVal::Object(entries), JVal::Str(name)) = (&*node.value, &*segment)
                    && let Some(position) = entries.iter().rposition(|(key, _)| key == name)
                {
                    style.bytes = style.bytes.saturating_sub(name.len());
                    *segment = JVal::Number(position as f64, None);
                }
                node = node.at_path(std::slice::from_ref(segment))?;
            }
            return Ok(());
        }
        for child in style.children.values_mut().chain(
            style
                .keys
                .iter_mut()
                .filter_map(|key| key.value_style.as_mut().and_then(Option::as_mut)),
        ) {
            let before = child.bytes;
            index(child, root, vars, depth + 1)?;
            style.bytes = style
                .bytes
                .saturating_sub(before)
                .saturating_add(child.bytes);
        }
        Ok(())
    }
    let candidate = root.borrow().candidate.clone();
    if !candidate
        .style
        .as_ref()
        .is_some_and(|style| has_alias(style))
    {
        return Ok(());
    }
    let mut indexed = candidate.clone();
    index(indexed.style.as_mut().unwrap(), &candidate, vars, 0)?;
    sync(root, indexed)
}
