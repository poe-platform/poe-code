use crate::{
    Budget,
    context::RenderContext,
    expression::RuntimeValue as R,
    value::{Value, text},
};
use std::collections::BTreeMap;

#[derive(Clone, Debug)]
pub(crate) struct Pending {
    pub scope: String,
    pub name: String,
    pub args: Vec<R>,
    pub mark: bool,
}
#[derive(Clone, Debug)]
pub(crate) struct Trigger {
    inputs: BTreeMap<String, R>,
    pub(crate) revisions: BTreeMap<String, u64>,
}

fn matching(pattern: &R, value: &R, budget: &mut Budget, depth: usize) -> Result<bool, String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Data mutation nesting limit exceeded".into());
    }
    if pattern == value {
        return Ok(true);
    }
    Ok(match (pattern, value) {
        (R::Number(a), R::Number(b)) => a.is_nan() && b.is_nan(),
        (R::Array(a), R::Array(b)) => {
            let a = a.borrow();
            let b = b.borrow();
            if a.values.len() != b.values.len() {
                return Ok(false);
            }
            for (a, b) in a.values.iter().zip(b.values.iter()) {
                if !matching(a, b, budget, depth + 1)? {
                    return Ok(false);
                }
            }
            true
        }
        (R::Object(a), R::Object(_)) => {
            let fields = a.borrow().clone();
            for (key, v) in fields {
                if !matching(
                    &v,
                    &value
                        .get(&String::from_utf16_lossy(&key))
                        .unwrap_or(R::Undefined),
                    budget,
                    depth + 1,
                )? {
                    return Ok(false);
                }
            }
            true
        }
        _ => false,
    })
}

pub(crate) fn apply(
    rows: &mut Vec<R>,
    args: &[R],
    mark: bool,
    pulse: &mut crate::data::Pulse,
    budget: &mut Budget,
) -> Result<bool, String> {
    let arg = |index| args.get(index).unwrap_or(&R::Null);
    let (insert, remove, toggle, modify, values) = (arg(0), arg(1), arg(2), arg(3), arg(4));
    if mark && (insert.truthy() || toggle.truthy()) {
        return Err("Cannot insert or toggle scene items".into());
    }
    let mut changed = false;
    if remove.truthy() {
        let targets = remove.as_array();
        let tuple = rows.iter().any(|row| row == remove);
        let mut retained = Vec::with_capacity(rows.len());
        for row in rows.drain(..) {
            budget.charge(1)?;
            let remove = if *remove == R::Bool(true) {
                true
            } else if let Some(targets) = &targets {
                targets.contains(&row)
            } else if tuple {
                row == *remove
            } else {
                matching(remove, &row, budget, 0)?
            };
            if remove {
                changed = true;
                pulse.clean = true;
            } else {
                retained.push(row);
            }
        }
        *rows = retained;
    }
    if insert.truthy() {
        let inserted = insert
            .as_array()
            .map_or_else(|| vec![insert.clone()], |v| v.to_vec());
        budget.items(rows.len().saturating_add(inserted.len()))?;
        budget.charge(inserted.len())?;
        for value in inserted {
            let value = if let Some(graph) = budget.graph.clone() {
                graph.borrow_mut().ingest(value, budget)?
            } else if matches!(value, R::Object(_) | R::Array(_)) {
                value
            } else {
                R::object([("data".into(), value)])
            };
            rows.push(value);
            changed = true;
        }
    }
    if toggle.truthy() {
        let mut found = false;
        for row in rows.iter() {
            if matching(toggle, row, budget, 0)? {
                found = true;
                break;
            }
        }
        if found {
            pulse.clean = true;
            let mut kept = Vec::with_capacity(rows.len());
            for row in rows.drain(..) {
                if !matching(toggle, &row, budget, 0)? {
                    kept.push(row);
                }
            }
            *rows = kept;
        } else {
            budget.items(rows.len() + 1)?;
            let value = if let Some(graph) = budget.graph.clone() {
                graph.borrow_mut().ingest(toggle.clone(), budget)?
            } else {
                toggle.clone()
            };
            rows.push(value);
        }
        changed = true;
    }
    if modify.truthy() && !matches!(values, R::Null | R::Undefined) {
        let targets = modify
            .as_array()
            .map_or_else(|| vec![modify.clone()], |v| v.to_vec());
        let R::Object(fields) = values else {
            return Err("modify values must be an object".into());
        };
        let fields = fields.borrow().clone();
        for (key, value) in &fields {
            let key = String::from_utf16_lossy(key);
            if matches!(key.as_str(), "__proto__" | "constructor" | "prototype")
                || (mark && matches!(key.as_str(), "datum" | "mark" | "group" | "id" | "scope"))
            {
                return Err("Invalid modify property".into());
            }
            for row in rows.iter_mut() {
                budget.charge(1)?;
                if targets.contains(row) {
                    if row.get(&key).as_ref() != Some(value) {
                        row.set_field(&key, value.clone(), budget)?;
                    }
                    pulse.fields.insert(key.clone());
                    if let Some(graph) = &budget.graph
                        && let Some(id) = graph.borrow().tuple_id(row)
                    {
                        pulse.modified.insert(id);
                    }
                    changed = true;
                }
            }
        }
    }
    Ok(changed)
}

pub(crate) fn triggers(
    definition: &Value,
    id: &str,
    rows: &mut Vec<R>,
    context: &RenderContext,
    mark: bool,
    pulse: &mut crate::data::Pulse,
    budget: &mut Budget,
) -> Result<bool, String> {
    let Some(Value::Array(handlers)) = definition.get("on") else {
        return Ok(false);
    };
    let mut changed = false;
    for (index, handler) in handlers.iter().enumerate() {
        let trigger = handler
            .get("trigger")
            .ok_or("Data handler requires trigger")?;
        let mut inputs = BTreeMap::new();
        let mut revisions = BTreeMap::new();
        for key in ["trigger", "insert", "remove", "toggle", "modify", "values"] {
            if let Some(source) = handler.get(key) {
                let expression = context.compiled(&text(source), budget)?;
                for name in expression.dependencies() {
                    inputs.insert(
                        name.clone(),
                        context.signals.get(name).cloned().unwrap_or(R::Undefined),
                    );
                }
                for name in expression.dataset_dependencies() {
                    revisions.insert(
                        name.clone(),
                        context.revisions.get(name).copied().unwrap_or(0),
                    );
                }
                if expression
                    .functions()
                    .iter()
                    .any(|f| matches!(f.as_str(), "event" | "item" | "x" | "y" | "xy"))
                {
                    inputs.insert("event".into(), context.event.clone());
                }
            }
        }
        let key = format!("{}:{id}:{index}", context.scope);
        let unchanged = context
            .triggers
            .borrow()
            .get(&key)
            .is_some_and(|old| old.inputs == inputs && old.revisions == revisions);
        if unchanged {
            continue;
        }
        if context
            .evaluate(&text(trigger), &R::Undefined, budget)?
            .truthy()
        {
            let args = ["insert", "remove", "toggle", "modify", "values"]
                .iter()
                .map(|key| {
                    handler
                        .get(key)
                        .map(|source| context.evaluate(&text(source), &R::Undefined, budget))
                        .unwrap_or(Ok(R::Null))
                })
                .collect::<Result<Vec<_>, _>>()?;
            let modified = apply(rows, &args, mark, pulse, budget)?;
            if modified
                && !mark
                && let Some(name) = id.strip_prefix("data:")
                && let Some(revision) = revisions.get_mut(name)
            {
                *revision = revision.saturating_add(1);
            }
            changed |= modified;
        }
        context
            .triggers
            .borrow_mut()
            .insert(key, Trigger { inputs, revisions });
    }
    Ok(changed)
}

pub(crate) fn flush(context: &mut RenderContext, budget: &mut Budget) -> Result<bool, String> {
    let pending = std::mem::take(&mut *context.mutations.borrow_mut());
    let mut changed = false;
    for change in pending {
        if change.scope != context.scope {
            context.mutations.borrow_mut().push(change);
            continue;
        }
        let key = format!("{}:{}", change.scope, change.name);
        let mut rows = context
            .sources
            .borrow()
            .get(&key)
            .cloned()
            .or_else(|| context.datasets.get(&change.name).cloned())
            .ok_or_else(|| format!("Unknown dataset: {}", change.name))?;
        let mut pulse = crate::data::Pulse::default();
        if apply(&mut rows, &change.args, change.mark, &mut pulse, budget)? {
            if change.mark {
                context.datasets.insert(change.name.clone(), rows);
            } else {
                context.sources.borrow_mut().insert(key.clone(), rows);
            }
            crate::prepare::data_changed(context, &change.name, pulse);
            if change.mark {
                let revision = context.revisions.entry(change.name).or_default();
                *revision = revision.saturating_add(1);
            }
            changed = true;
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn modify_without_values_leaves_scene_items_unchanged() {
        let row = R::object([("text".into(), R::string("original"))]);
        let mut rows = vec![row.clone()];
        let mut budget = Budget::new(1000, 100);
        for values in [R::Null, R::Undefined] {
            assert!(
                !apply(
                    &mut rows,
                    &[R::Null, R::Null, R::Null, row.clone(), values],
                    true,
                    &mut Default::default(),
                    &mut budget
                )
                .unwrap()
            );
            assert_eq!(rows[0].field("text").text(), "original");
        }
    }
}
