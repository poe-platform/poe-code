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
    pub scope: Vec<(usize, usize, BTreeSet<Key>)>,
}

pub(super) fn prepare(
    calc: &mut Calculation<'_>,
    pivot: &PivotTable,
    axes: &mut [&mut Groups; 2],
    groupings: &BTreeMap<usize, super::ResolvedGroup>,
    source: (usize, usize),
    records: &BTreeMap<usize, usize>,
    depth: usize,
) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    if pivot.calculated_items.is_empty() {
        return Some(items);
    }
    // A valid named category can have no records after report filtering. Keep
    // its identity so it evaluates to zero rather than a missing-name error.
    let mut source_names = BTreeMap::new();
    for item in &pivot.calculated_items {
        if source_names.contains_key(&item.field) {
            continue;
        }
        let mut names = BTreeMap::new();
        for &row in records.keys() {
            calc.work = calc.work.checked_sub(128)?;
            let value = calc.cell((source.0, row, source.1 + item.field), depth + 1)?;
            let key = super::key(&value, &mut calc.work)?;
            let label = super::super::strings::string(&value);
            let name = super::super::super::collation::key(&label, false, &mut calc.work)?;
            names.entry(name).or_insert(key);
        }
        source_names.insert(item.field, names);
    }
    // Excel draws the empty combinations of nested axis fields when calculated
    // items are present, even when showAll is false. Generate them iteratively
    // with charged allocations; do not attach any synthetic source records.
    for (axis, fields) in [&pivot.rows, &pivot.columns].into_iter().enumerate() {
        if fields.len() < 2 {
            continue;
        }
        calc.work = calc.work.checked_sub(fields.len().checked_mul(128)?)?;
        let groups = &mut axes[axis];
        let mut levels = vec![BTreeMap::new(); fields.len()];
        for (path, (labels, _)) in groups.iter().filter(|(p, _)| p.len() == fields.len()) {
            for ((level, key), label) in levels.iter_mut().zip(path).zip(labels) {
                calc.work = calc.work.checked_sub(128)?;
                calc.charge_value(label)?;
                level.entry(key.clone()).or_insert_with(|| label.clone());
            }
        }
        // Grouped levels keep the source hierarchy. Expanding every group
        // label independently would put A under B's manual group, or months
        // under unrelated year/quarter prefixes. Independent fields still
        // get the empty intersections required by calculated items.
        let bases: Vec<_> = fields.iter().map(|f| groupings.get(f).map_or(*f, |g| g.group.base)).collect();
        let mut relations = Vec::new();
        for depth in 0..fields.len() {
            calc.work = calc.work.checked_sub(depth.checked_mul(64)?.checked_add(128)?)?;
            let previous: Vec<_> = (0..depth).filter(|&i| bases[i] == bases[depth]).collect();
            let mut allowed = BTreeMap::<Vec<Key>, BTreeSet<Key>>::new();
            if !previous.is_empty() {
                for path in groups.keys().filter(|p| p.len() == fields.len()) {
                    calc.work = calc.work.checked_sub((previous.len() + 1).checked_mul(160)?)?;
                    allowed.entry(previous.iter().map(|&i| path[i].clone()).collect())
                        .or_default().insert(path[depth].clone());
                }
            }
            relations.push((previous, allowed));
        }
        let mut paths = vec![(Vec::<Key>::new(), Vec::<Value>::new())];
        for (level, (previous, allowed)) in levels.into_iter().zip(relations) {
            let mut next = Vec::new();
            for (prefix, labels) in paths {
                calc.work = calc.work.checked_sub(previous.len().checked_mul(160)?)?;
                let related: Vec<_> = previous.iter().map(|&i| prefix[i].clone()).collect();
                for (key, label) in &level {
                    calc.work = calc.work.checked_sub(64)?;
                    if !previous.is_empty() && !allowed.get(&related).is_some_and(|keys| keys.contains(key)) { continue; }
                    calc.work = calc
                        .work
                        .checked_sub((prefix.len() + 1).checked_mul(256)?)?;
                    for label in labels.iter().chain(std::iter::once(label)) {
                        calc.charge_value(label)?;
                    }
                    let mut path = prefix.clone();
                    path.push(key.clone());
                    let mut labels = labels.clone();
                    labels.push(label.clone());
                    let id = groups.len();
                    groups
                        .entry(path.clone())
                        .or_insert_with(|| (labels.clone(), id));
                    next.push((path, labels));
                }
            }
            paths = next;
        }
    }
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
            super::super::super::Value::Error(_) | super::super::super::Value::Image(_) => return None,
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
        let mut scope = Vec::new();
        for (field, values) in &item.scope {
            calc.work = calc.work.checked_sub(128)?;
            let field = (*field)?;
            let (axis, position) = [&pivot.rows, &pivot.columns].iter().enumerate()
                .find_map(|(axis, fields)| fields.iter().position(|f| *f == field).map(|p| (axis, p)))?;
            let keys = values.iter().map(|v| match groupings.get(&field) {
                Some(group) => group.selected_key(v, &mut calc.work),
                None => selected_key(v, &mut calc.work),
            }).collect::<Option<BTreeSet<_>>>()?;
            scope.push((axis, position, keys));
        }
        items.push(Item {
            axis,
            position,
            key: target,
            compiled: pivot_items::compile(&item.formula, &mut calc.work).ok()?,
            references: Vec::new(),
            scope,
        });
    }
    for item in &mut items {
        let field = if item.axis == 0 {
            pivot.rows[item.position]
        } else {
            pivot.columns[item.position]
        };
        let source_names = source_names.get(&field)?;
        let mut names = BTreeMap::new();
        for (path, (labels, _)) in axes[item.axis].iter() {
            calc.work = calc.work.checked_sub(128)?;
            if let Some(key) = path.get(item.position) {
                let label = super::super::strings::string(&labels[item.position]);
                let name = super::super::super::collation::key(&label, false, &mut calc.work)?;
                names.entry(name).or_insert_with(|| key.clone());
            }
        }
        for reference in &item.compiled.references {
            let pivot_items::Reference::Name(name) = reference else {
                item.references.push(None);
                continue;
            };
            let name = super::super::super::collation::key(name, false, &mut calc.work)?;
            calc.work = calc.work.checked_sub(128)?;
            item.references.push(
                source_names
                    .get(&name)
                    .or_else(|| names.get(&name))
                    .cloned(),
            );
        }
    }
    Some(items)
}

pub(super) fn visible(
    calc: &mut Calculation<'_>,
    groups: &Groups,
    fields: &[usize],
    filters: &[(usize, BTreeSet<Key>)],
    conditions: &[crate::commands::spreadsheet::PivotFilter],
) -> Option<Groups> {
    let mut result = Groups::new();
    for (key, (labels, _)) in groups.iter().filter(|(k, _)| k.len() == fields.len()) {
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
        let mut included = true;
        for condition in conditions {
            calc.work = calc.work.checked_sub(64)?;
            let Some(index) = fields.iter().position(|f| *f == condition.field) else { continue; };
            if let Some(date) = &condition.date {
                if !matches!(labels[index], Value::Number(n) if date.matches(n,calc.book.date1904,calc.now_ms)) {
                    included = false;
                    break;
                }
            }
            if let Some(label) = &condition.label {
                if !label.matches(&super::super::strings::string(&labels[index]),&mut calc.work)? {
                    included = false;
                    break;
                }
            }
        }
        if !included { continue; }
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
