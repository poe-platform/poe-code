//! Recordless axis members follow Formulon e49de9e5 hierarchy_builder.cpp
//! and pivot_evaluator.cpp (Apache-2.0, LICENSE.Formulon). Manual membership
//! follows LibreOffice abf91474804c ScDPGroupCompare (MPL-2.0, LICENSE.LibreOffice).
use super::{Calculation, Groups, Items, Key, PivotTable, ResolvedGroup, Value};
use std::collections::{BTreeMap, BTreeSet};

impl Calculation<'_> {
    pub(super) fn pivot_empty_items(
        &mut self,
        pivot: &PivotTable,
        fields: &[usize],
        axis: &mut Groups,
        items: &Items,
        groupings: &BTreeMap<usize, ResolvedGroup>,
        selected: &[(usize, BTreeSet<Key>)],
        value_allowed: &BTreeMap<usize, BTreeSet<Key>>,
    ) -> Option<()> {
        let Some(layout) = &pivot.layout else {
            return Some(());
        };
        // Manual groups use source membership below. Calendar/range groups
        // still need their own domain intersection rules.
        let enabled = |field: usize| {
            let base = groupings.get(&field).map_or(field, |g| g.group.base);
            layout.fields.iter().any(|f| f.field == field && f.show_all)
                && !groupings
                    .values()
                    .any(|g| g.group.base == base && g.group.group_by != "discrete")
        };
        if !fields.iter().any(|&f| enabled(f)) {
            return Some(());
        }

        // Existing source paths sometimes omit interior nodes that do not need
        // aggregates. Materialize their shape without creating source records.
        self.work = self.work.checked_sub(axis.len().checked_mul(32)?)?;
        let mut prefixes = Vec::new();
        for (path, (labels, _)) in axis.iter() {
            for length in 1..path.len() {
                self.work = self.work.checked_sub(length.checked_mul(256)?)?;
                for label in &labels[..length] {
                    self.charge_value(label)?;
                }
                prefixes.push((path[..length].to_vec(), labels[..length].to_vec()));
            }
        }
        for (path, labels) in prefixes {
            let id = axis.len();
            axis.entry(path).or_insert((labels, id));
        }
        let mut parents = vec![(Vec::<Key>::new(), Vec::<Value>::new())];
        for (depth, &field) in fields.iter().enumerate() {
            let mut additions = Vec::new();
            if enabled(field) {
                for (key, (_, value)) in items.fields.get(&field).into_iter().flatten() {
                    self.work = self.work.checked_sub(128)?;
                    if selected
                        .iter()
                        .any(|(f, keys)| *f == field && !keys.contains(key))
                        || value_allowed
                            .get(&field)
                            .is_some_and(|keys| !keys.contains(key))
                    {
                        continue;
                    }
                    let mut included = true;
                    for filter in pivot.filters.iter().filter(|f| f.field == field) {
                        self.work = self.work.checked_sub(64)?;
                        if let Some(date) = &filter.date {
                            if !matches!(value, Value::Number(n) if date.matches(*n, self.book.date1904, self.now_ms))
                            {
                                included = false;
                                break;
                            }
                        }
                        if let Some(label) = &filter.label {
                            if !label
                                .matches(&super::super::strings::string(value), &mut self.work)?
                            {
                                included = false;
                                break;
                            }
                        }
                    }
                    if included {
                        additions.push((key, value));
                    }
                }
            }
            let mut next = Vec::new();
            for (prefix, labels) in parents {
                for (key, value) in &additions {
                    // ScDPGroupCompare (LibreOffice dptabres.cxx) checks every
                    // preceding field sharing this source, independent of order.
                    let group = groupings.get(&field);
                    let base = group.map_or(field, |g| g.group.base);
                    let mut compatible = true;
                    for (&parent, parent_key) in fields.iter().zip(&prefix) {
                        self.work = self.work.checked_sub(64)?;
                        let parent_group = groupings.get(&parent);
                        if parent_group.map_or(parent, |g| g.group.base) != base {
                            continue;
                        }
                        compatible = match (group, parent_group) {
                            (Some(g), Some(p)) => {
                                g.shares_members(key, p, parent_key, &mut self.work)?
                            }
                            (Some(g), None) => g.contains_source_key(key, parent_key),
                            (None, Some(p)) => p.contains_source_key(parent_key, key),
                            (None, None) => *key == parent_key,
                        };
                        if !compatible {
                            break;
                        }
                    }
                    if !compatible {
                        continue;
                    }
                    self.work = self.work.checked_sub((depth + 1).checked_mul(256)?)?;
                    for label in labels.iter().chain(std::iter::once(*value)) {
                        self.charge_value(label)?;
                    }
                    let mut path = prefix.clone();
                    path.push((*key).clone());
                    let mut labels = labels.clone();
                    labels.push(if matches!(value, Value::Empty | Value::Blank) {
                        Value::Text("(blank)".into())
                    } else {
                        (*value).clone()
                    });
                    let id = axis.len();
                    axis.entry(path).or_insert((labels, id));
                }
                // A parent with no children remains a shallow leaf. Filling it
                // with fabricated blank children would change labels and totals.
                for (path, (labels, _)) in axis
                    .range(prefix.clone()..)
                    .take_while(|(p, _)| p.starts_with(&prefix))
                {
                    self.work = self.work.checked_sub(64)?;
                    if path.len() == depth + 1 {
                        self.work = self.work.checked_sub(path.len().checked_mul(256)?)?;
                        for label in labels {
                            self.charge_value(label)?;
                        }
                        next.push((path.clone(), labels.clone()));
                    }
                }
            }
            parents = next;
        }
        Some(())
    }
}
