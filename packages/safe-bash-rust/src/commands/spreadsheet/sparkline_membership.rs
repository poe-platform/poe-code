// SPDX-License-Identifier: MPL-2.0
//! Group/ungroup/removal semantics follow LibreOffice; see sparkline-NOTICE.md.
use super::SparklineGroup;
use std::collections::{BTreeMap, BTreeSet};

/// Change group membership at existing (row, column) destinations without
/// changing formulas or cell values. `None` removes a member. An existing group
/// retains its settings; a new group inherits settings from its first matching
/// member in the original group order.
/// Give each selected member a distinct new ID to ungroup them. All validation
/// and allocation is bounded, and the original groups are never modified.
pub fn regroup_sparklines(
    groups: &[SparklineGroup],
    assignments: &[(usize, usize, Option<String>)],
    limit: usize,
) -> Result<Vec<SparklineGroup>, String> {
    let mut work = limit;
    pay(
        &mut work,
        assignments
            .len()
            .saturating_mul(256)
            .saturating_add(groups.len().saturating_mul(256)),
    )?;
    let mut identities = BTreeMap::new();
    let mut destinations = BTreeSet::new();
    for (index, group) in groups.iter().enumerate() {
        let size = group_size(group);
        pay(
            &mut work,
            size.saturating_add(group.sparklines.len().saturating_mul(128)),
        )?;
        for line in &group.sparklines {
            pay(&mut work, line.formula.len().saturating_mul(4))?;
        }
        if !group.valid() {
            return Err("Invalid sparkline group".into());
        }
        let id = group
            .uid
            .as_deref()
            .ok_or("Assign identities before regrouping sparklines")?;
        if identities.insert(id, index).is_some() {
            return Err("Duplicate sparkline group identity".into());
        }
        for line in &group.sparklines {
            if !destinations.insert((line.row, line.column)) {
                return Err("Duplicate sparkline destination".into());
            }
        }
    }
    let mut changes = BTreeMap::new();
    for (row, column, target) in assignments {
        if !destinations.contains(&(*row, *column)) {
            return Err("The selected sparkline no longer exists".into());
        }
        if let Some(id) = target {
            pay(&mut work, id.len().saturating_mul(4))?;
            if id.is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
                return Err("Invalid sparkline group identity".into());
            }
        }
        if changes.insert((*row, *column), target.as_deref()).is_some() {
            return Err("A sparkline can have only one destination group".into());
        }
    }
    let mut next: Vec<_> = groups
        .iter()
        .map(|group| SparklineGroup {
            uid: group.uid.clone(),
            attributes: group.attributes.clone(),
            colors: group.colors.clone(),
            formula: group.formula.clone(),
            sparklines: Vec::new(),
        })
        .collect();
    // Append new groups in the original member order, retaining existing group
    // ordering and members that were not selected. Do not clone an entire group
    // for every ungrouped member.
    for (source, group) in groups.iter().enumerate() {
        for line in &group.sparklines {
            let target = match changes.get(&(line.row, line.column)) {
                None => source,
                Some(None) => continue,
                Some(Some(id)) => {
                    if let Some(&index) = identities.get(id) {
                        index
                    } else {
                        pay(
                            &mut work,
                            group_size(group)
                                .saturating_add(id.len().saturating_mul(4))
                                .saturating_add(256),
                        )?;
                        let index = next.len();
                        next.push(SparklineGroup {
                            uid: Some((*id).into()),
                            attributes: group.attributes.clone(),
                            colors: group.colors.clone(),
                            formula: group.formula.clone(),
                            sparklines: Vec::new(),
                        });
                        identities.insert(id, index);
                        index
                    }
                }
            };
            next[target].sparklines.push(line.clone());
        }
    }
    next.retain(|g| !g.sparklines.is_empty());
    Ok(next)
}
fn group_size(group: &SparklineGroup) -> usize {
    group
        .attributes
        .iter()
        .map(|(k, v)| k.len().saturating_add(v.len()))
        .chain(
            group
                .colors
                .iter()
                .map(|(k, v)| k.len().saturating_add(v.as_ref().map_or(0, String::len))),
        )
        .chain([
            group.uid.as_ref().map_or(0, String::len),
            group.formula.as_ref().map_or(0, String::len),
        ])
        .fold(0usize, usize::saturating_add)
        .saturating_mul(4)
}
fn pay(work: &mut usize, cost: usize) -> Result<(), String> {
    *work = work
        .checked_sub(cost)
        .ok_or("Sparkline grouping exceeds its limit")?;
    Ok(())
}
