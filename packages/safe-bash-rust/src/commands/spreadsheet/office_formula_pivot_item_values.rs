//! Calculated categories, hidden named dependencies and aggregate totals.
//! Contracts ported from Formulon e49de9e5, src/pivot/calculated.cpp and
//! tests/unit/pivot/pivot_calculated_test.cpp (Apache-2.0, LICENSE.Formulon).
use super::super::pivot_items::{self, Compiled};
use super::{Calculation, Groups, Key, PivotTable, Value, selected_key};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Item {
    pub axis: usize,
    pub position: usize,
    pub key: Key,
    pub compiled: Compiled,
    pub references: Vec<Option<Key>>,
}

pub(super) fn prepare(
    calc: &mut Calculation<'_>,
    pivot: &PivotTable,
    axes: &mut [&mut Groups; 2],
) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    for item in &pivot.calculated_items {
        let (axis, position) =
            [&pivot.rows, &pivot.columns]
                .iter()
                .enumerate()
                .find_map(|(axis, fields)| {
                    fields
                        .iter()
                        .position(|&f| f == item.field)
                        .map(|p| (axis, p))
                })?;
        let fields = if axis == 0 {
            &pivot.rows
        } else {
            &pivot.columns
        };
        let target = selected_key(&item.item, &mut calc.work)?;
        let label = match &item.item {
            super::super::super::Value::Text(s) => Value::Text(s.clone()),
            super::super::super::Value::Number(n) => Value::Number(*n),
            super::super::super::Value::Bool(b) => Value::Bool(*b),
            super::super::super::Value::Empty => Value::Text("(blank)".into()),
            super::super::super::Value::Error(_) => return None,
        };
        calc.charge_value(&label)?;
        let groups = &mut axes[axis];
        // Copy sibling descendant shapes, retaining all ancestor paths. Source
        // records stay indexed only on their real categories.
        let mut paths = Vec::new();
        for (key, (labels, _)) in groups.iter().filter(|(k, _)| k.len() == fields.len()) {
            calc.work = calc.work.checked_sub(key.len().checked_mul(160)?)?;
            for value in labels {
                calc.charge_value(value)?;
            }
            let mut key = key.clone();
            let mut labels = labels.clone();
            key[position] = target.clone();
            labels[position] = label.clone();
            paths.push((key, labels));
        }
        if paths.is_empty() && fields.len() == 1 {
            paths.push((vec![target.clone()], vec![label]));
        }
        for (key, labels) in paths {
            for length in 1..=key.len() {
                calc.work = calc
                    .work
                    .checked_sub(length.checked_mul(160)?.checked_add(128)?)?;
                for value in &labels[..length] {
                    calc.charge_value(value)?;
                }
                let id = groups.len();
                groups
                    .entry(key[..length].to_vec())
                    .or_insert_with(|| (labels[..length].to_vec(), id));
            }
        }
        items.push(Item {
            axis,
            position,
            key: target,
            compiled: pivot_items::compile(&item.formula, &mut calc.work).ok()?,
            references: Vec::new(),
        });
    }
    for item in &mut items {
        let mut names = BTreeMap::new();
        for (path, (labels, _)) in axes[item.axis].iter() {
            calc.work = calc.work.checked_sub(128)?;
            if let Some(key) = path.get(item.position) {
                let label = super::super::strings::string(&labels[item.position]);
                let name = super::super::super::collation::key(&label, false, &mut calc.work)?;
                names.entry(name).or_insert_with(|| key.clone());
            }
        }
        for name in &item.compiled.names {
            let name = super::super::super::collation::key(name, false, &mut calc.work)?;
            calc.work = calc.work.checked_sub(128)?;
            item.references.push(names.get(&name).cloned());
        }
    }
    Some(items)
}

pub(super) fn visible(
    calc: &mut Calculation<'_>,
    groups: &Groups,
    fields: &[usize],
    filters: &[(usize, BTreeSet<Key>)],
) -> Option<Groups> {
    let mut result = Groups::new();
    for (key, _) in groups.iter().filter(|(k, _)| k.len() == fields.len()) {
        calc.work = calc
            .work
            .checked_sub(filters.len().checked_mul(64)?.checked_add(64)?)?;
        if filters.iter().any(|(field, selected)| {
            fields
                .iter()
                .position(|f| f == field)
                .is_some_and(|i| !selected.contains(&key[i]))
        }) {
            continue;
        }
        for length in 0..=key.len() {
            if let Some((labels, id)) = groups.get(&key[..length]) {
                calc.work = calc
                    .work
                    .checked_sub(length.checked_mul(160)?.checked_add(128)?)?;
                for value in labels {
                    calc.charge_value(value)?;
                }
                result
                    .entry(key[..length].to_vec())
                    .or_insert_with(|| (labels.clone(), *id));
            }
        }
    }
    Some(result)
}
