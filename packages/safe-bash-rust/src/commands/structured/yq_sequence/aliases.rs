use super::{Candidate, JVal, JqFault, JqScope, Source, charge};
use crate::commands::structured::yq_style::Style;
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

impl Candidate {
    // Alias paths are captured at parse time, so repeated anchor names resolve
    // to the definition preceding this alias in this source document.
    pub(super) fn alias_target(&self) -> Result<Self, JqFault> {
        let Some((_, path)) = self.style.as_ref().and_then(|style| style.alias.as_ref()) else {
            return Ok(self.clone());
        };
        let Some(mut source) = self.source.clone() else {
            return Ok(self.clone());
        };
        loop {
            let parent = source.borrow().parent.clone();
            let Some((parent, _)) = parent else { break };
            source = parent;
        }
        let mut root = source.borrow().candidate.clone();
        root.source = Some(source);
        root.at_path(path)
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
    if let Some((_, path)) = &style.alias {
        let target = refresh(&root.at_path(path)?, root, vars, depth + 1)?;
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
            sync(&child, candidate.at_path(&[key])?)?;
        }
        Ok(())
    }
    fn has_alias(style: &Style) -> bool {
        style.alias.is_some() || style.children.values().any(|child| has_alias(child))
    }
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
