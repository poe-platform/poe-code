//! Relative pivot aggregates. LibreOffice abf91474804c dptabres.cxx
//! (MPL-2.0, LICENSE.LibreOffice) supplies item/total/running-total contracts.
//! Cache original aggregates separately: visiting a comparison item must never
//! observe a value already converted into a percentage or running total.
//! Calculated-item filter contracts: Formulon e49de9e5, value_filter_pass.cpp
//! and filter_engine.cpp (Apache-2.0, LICENSE.Formulon).
use super::super::pivot_items::Reference;
use super::{Calculation, Coord, Groups, Key, Value};
use crate::commands::spreadsheet::pivot::{PivotItem, PivotTable, selected_key};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Bound,
};

type Cell = (Option<usize>, Option<usize>);
type CacheKey = (Cell, usize, String);

pub(super) struct Values<'a> {
    pub order: &'a super::Order,
    pub groups: &'a BTreeMap<Cell, Vec<usize>>,
    pub axes: [&'a Groups; 2],
    pub all_axes: [&'a Groups; 2],
    pub item_formulas: &'a [super::item_values::Item],
    pub active_items: BTreeSet<CacheKey>,
    pub items: &'a super::Items,
    pub keys: [Vec<&'a [Key]>; 2],
    pub source: (usize, usize, usize),
    pub pos: Coord,
    pub depth: usize,
    pub empty: Value,
    pub pivot: &'a PivotTable,
    pub collapsed: &'a BTreeMap<usize, BTreeSet<Key>>,
    pub groupings: &'a BTreeMap<usize,super::ResolvedGroup>,
    pub expressions: &'a BTreeMap<usize, super::super::pivot_fields::Compiled>,
    pub formula_values: BTreeMap<Cell, BTreeMap<usize,Value>>,
    pub original: BTreeMap<CacheKey, Value>,
    pub relative: BTreeMap<CacheKey, Value>,
}

fn numeric(value: Value) -> Result<f64, Value> {
    match value {
        Value::Number(n) => Ok(n),
        Value::Blank | Value::Empty | Value::Text(_) => Ok(0.),
        error => Err(error),
    }
}
fn number(value: f64) -> Value {
    if value.is_finite() {
        Value::Number(value)
    } else {
        Value::Error("#NUM!")
    }
}
fn divide(value: Value, denominator: Value) -> Value {
    match (numeric(value), numeric(denominator)) {
        (Err(error), _) | (_, Err(error)) => error,
        (_, Ok(0.)) => Value::Error("#DIV/0!"),
        (Ok(a), Ok(b)) => number(a / b),
    }
}
fn blank(value: &Value) -> bool {
    matches!(value, Value::Blank | Value::Empty) || matches!(value, Value::Text(s) if s.is_empty())
}

pub(super) fn filter_values<T>(condition: &crate::commands::spreadsheet::PivotValueFilter, ranked: &mut Vec<(f64,T)>, work: &mut usize) -> Option<()> {
    *work = work.checked_sub(ranked.len().checked_mul(32)?)?;
    let Some((kind, top)) = condition.top() else {
        ranked.retain(|(value, _)| condition.matches(*value));
        return Some(());
    };
    *work = work.checked_sub(
        ranked
            .len()
            .checked_mul(ranked.len().checked_ilog2().unwrap_or(0) as usize + 1)?,
    )?;
    // LibreOffice abf91474804c, dptabres.cxx DoAutoShow/lcl_IsEqual
    // (MPL-2.0): sort by the original aggregate, extend the cutoff
    // for approximate ties, then retain the original display order.
    ranked.sort_unstable_by(
        |(a, _), (b, _)| {
            if top { b.total_cmp(a) } else { a.total_cmp(b) }
        },
    );
    let mut included = if kind == "count" {
        (condition.value as usize).min(ranked.len())
    } else {
        // Pivot percentages accumulate amounts, not item counts.
        // Scale before summing so finite large items cannot overflow
        // the total used solely to choose the cutoff.
        let scale = ranked.iter().map(|(n, _)| n.abs()).fold(0., f64::max);
        let scale = if scale == 0. { 1. } else { scale };
        let target = if kind == "percent" {
            let mut total = super::super::summation::Sum::default();
            for (n, _) in ranked.iter() {
                total.add(*n / scale);
            }
            total.total() * (condition.value / 100.)
        } else {
            condition.value / scale
        };
        let mut total = super::super::summation::Sum::default();
        let mut count = 0;
        for (n, _) in ranked.iter() {
            total.add(*n / scale);
            count += 1;
            let sum = total.total();
            if sum >= target || super::super::approximately_equal(sum, target) {
                break;
            }
        }
        count
    };
    if included > 0 {
        let cutoff = ranked[included - 1].0;
        while included < ranked.len()
            && super::super::approximately_equal(cutoff, ranked[included].0)
        {
            included += 1;
        }
    }
    ranked.truncate(included);
    Some(())
}


impl Values<'_> {
    /// Formulon e49de9e5 hierarchy_builder.h and pivot_evaluator.cpp
    /// (Apache-2.0): sort siblings by aggregates, then by their typed labels.
    pub fn sorted(&mut self, calc: &mut Calculation<'_>) -> Option<super::Order> {
        let mut order = [BTreeMap::new(), BTreeMap::new()];
        let Some(layout) = &self.pivot.layout else { return Some(order); };
        for field in &layout.fields {
            calc.work = calc.work.checked_sub(128)?;
            let Some(sort) = &field.value_sort else { continue; };
            let Some((axis, depth)) = [&self.pivot.rows, &self.pivot.columns].iter().enumerate()
                .find_map(|(axis, fields)| fields.iter().position(|&f| f == field.field).map(|depth| (axis, depth))) else { continue; };
            let measure = self.pivot.values.get(sort.measure?)?;
            let name = crate::commands::spreadsheet::pivot::aggregate(&measure.aggregate)?;
            calc.work = calc.work.checked_sub(self.axes[axis].len().checked_mul(64)?)?;
            let ids: Vec<_> = self.axes[axis].iter().filter(|(path, _)| path.len() == depth + 1)
                .map(|(_, (_, id))| *id).collect();
            let mut scope=Vec::new();
            for (field,item) in &sort.scope {
                calc.work=calc.work.checked_sub(128)?;
                let field=(*field)?;
                scope.push(match self.groupings.get(&field) {
                    Some(group)=>group.selected_key(item,&mut calc.work)?,
                    None=>crate::commands::spreadsheet::pivot::selected_key(item,&mut calc.work)?,
                });
            }
            // Missing or filtered-out scope items never fall back to totals.
            let opposite=if scope.is_empty() {Some(None)} else {self.axes[1-axis].get(&scope).map(|(_,id)|Some(*id))};
            let mut scores = Vec::new();
            for id in ids {
                let score=if let Some(opposite)=opposite {
                    let cell = if axis == 0 { (Some(id), opposite) } else { (opposite, Some(id)) };
                    self.aggregate(calc, cell, measure.field, name)?
                } else {Value::Empty};
                // LibreOffice dptabres.cxx lcl_IsLess: absent data ranks as zero.
                let score=if blank(&score) {Value::Number(0.)} else {score};
                let score = super::key(&score, &mut calc.work)?;
                let path = self.keys[axis][id];
                calc.work = calc.work.checked_sub(path.len().checked_mul(160)?.checked_add(128)?)?;
                scores.push((path, score));
            }
            calc.work = calc.work.checked_sub(scores.len().checked_mul(1 + scores.len().max(1).ilog2() as usize)?
                .checked_mul((depth + 1).saturating_mul(64) + 32)?)?;
            scores.sort_by(|(a, x), (b, y)| a[..depth].cmp(&b[..depth]).then_with(|| {
                let cmp = x.cmp(y).then_with(|| a[depth].cmp(&b[depth]));
                if sort.descending { cmp.reverse() } else { cmp }
            }));
            for (rank, (path, _)) in scores.into_iter().enumerate() { order[axis].insert(path.to_vec(), rank); }
        }
        Some(order)
    }

    pub fn filtered(
        &mut self,
        calc: &mut Calculation<'_>,
        axis: usize,
        depth: usize,
        condition: &crate::commands::spreadsheet::PivotValueFilter,
    ) -> Option<Groups> {
        let fields = [&self.pivot.rows, &self.pivot.columns];
        let measure = self.pivot.values.get(condition.measure?)?;
        let aggregate = crate::commands::spreadsheet::pivot::aggregate(&measure.aggregate)?;
        calc.work = calc.work.checked_sub(self.axes[axis].len().checked_mul(64)?)?;
        let ids: Vec<_> = self.axes[axis].iter().filter(|(path, _)| path.len() == depth + 1)
            .map(|(_, (_, id))| *id).collect();
        let mut siblings = BTreeMap::<&[Key], Vec<(f64,usize)>>::new();
        for id in ids {
            calc.work = calc.work.checked_sub(128)?;
            let path = self.keys[axis][id];
            let cell = if axis == 0 { (Some(id),None) } else { (None,Some(id)) };
            // Scores are original displayed aggregates, before Show Values As.
            // A calculated field folds hidden SUM inputs and then recomputes its
            // expression, so a group of ratios is never summed for ranking.
            let value = self.aggregate(calc,cell,measure.field,aggregate)?;
            let value = if blank(&value) { Value::Number(0.) } else { value };
            if let Value::Number(value) = value {
                siblings.entry(&path[..depth]).or_default().push((value,id));
            }
        }
        let mut kept = BTreeSet::new();
        for mut ranked in siblings.into_values() {
            filter_values(condition,&mut ranked,&mut calc.work)?;
            calc.work = calc.work.checked_sub(ranked.len().checked_mul(64)?)?;
            kept.extend(ranked.into_iter().map(|(_,id)| id));
        }
        let mut result = Groups::new();
        for (path, (_, id)) in self.axes[axis].iter().filter(|(path, _)| path.len() == fields[axis].len()) {
            calc.work = calc.work.checked_sub(128)?;
            let prefix = self.all_axes[axis].get(&path[..depth+1])?.1;
            if !kept.contains(&prefix) { continue; }
            for length in 0..=path.len() {
                let key = &self.keys[axis][*id][..length];
                if let Some((labels,id)) = self.axes[axis].get(key) {
                    calc.work = calc.work.checked_sub(length.checked_mul(160)?.checked_add(128)?)?;
                    for value in labels { calc.charge_value(value)?; }
                    result.entry(key.to_vec()).or_insert_with(|| (labels.clone(),*id));
                }
            }
        }
        Some(result)
    }

    fn aggregate(
        &mut self,
        calc: &mut Calculation<'_>,
        cell: Cell,
        field: usize,
        name: &str,
    ) -> Option<Value> {
        calc.work = calc.work.checked_sub(96 + name.len())?;
        let key = (cell, field, name.to_owned());
        if let Some(value) = self.original.get(&key) {
            calc.charge_value(value)?;
            return Some(value.clone());
        }
        if !self.item_formulas.is_empty() {
            if self.active_items.len() >= 128 || !self.active_items.insert(key.clone()) {
                return Some(Value::Error("#REF!"));
            }
            let result = self.item_value(calc, cell, field, name);
            self.active_items.remove(&key);
            let result = result?;
            calc.charge_value(&result)?;
            self.original.insert(key, result.clone());
            return Some(result);
        }
        let rows = self.groups.get(&cell).map_or(&[][..], Vec::as_slice);
        let result = if self.expressions.contains_key(&field) {
            calc.pivot_calculated_value(self.expressions,self.groupings,self.formula_values.entry(cell).or_default(),rows,self.source,field,self.pos,self.depth)?
        } else { calc.pivot_aggregate(
            rows,
            (
                self.source.0,
                self.source.1 + self.groupings.get(&field).map_or(field,|g|g.group.base),
            ),
            name,
            self.pos,
            self.depth,
            Some(&self.empty),
        )? };
        calc.charge_value(&result)?;
        self.original.insert(key, result.clone());
        Some(result)
    }

    fn item_value(&mut self, calc: &mut Calculation<'_>, cell: Cell, field: usize, name: &str) -> Option<Value> {
        if self.expressions.contains_key(&field) {
            // Formulon CalculatedFieldOnACalculatedItemRowSumsTheItemCells:
            // hidden SUM inputs include item formulas; totals then recompute
            // the field expression instead of folding displayed ratios.
            let mut pending = vec![field];
            let mut visited = BTreeSet::new();
            let mut inputs = BTreeMap::new();
            let mut non_blank = false;
            while let Some(dependency) = pending.pop() {
                calc.work = calc.work.checked_sub(128)?;
                if !visited.insert(dependency) { continue; }
                if let Some(compiled) = self.expressions.get(&dependency) {
                    calc.work = calc.work.checked_sub(compiled.fields.len().checked_mul(32)?)?;
                    pending.extend(compiled.fields.iter().copied());
                } else if dependency < 16_384 && dependency <= self.source.2 - self.source.1 {
                    let value = self.aggregate(calc, cell, dependency, "SUM")?;
                    let empty = blank(&value);
                    non_blank |= !empty;
                    inputs.insert(dependency, if empty { Value::Number(0.) } else { value });
                }
            }
            let empty = !inputs.is_empty() && !non_blank;
            let values = self.formula_values.entry(cell).or_default();
            values.extend(inputs);
            let rows = self.groups.get(&cell).map_or(&[][..], Vec::as_slice);
            let value = calc.pivot_calculated_value(self.expressions, self.groupings, values,
                rows, self.source, field, self.pos, self.depth)?;
            return Some(if empty { self.empty.clone() } else { value });
        }
        let paths = [cell.0.map(|id| self.keys[0][id]), cell.1.map(|id| self.keys[1][id])];
        let lengths = [self.pivot.rows.len(), self.pivot.columns.len()];
        if (0..2).all(|axis| paths[axis].is_some_and(|p| p.len() == lengths[axis])) {
            for item in self.item_formulas {
                calc.work = calc.work.checked_sub(item.scope.len().checked_add(1)?.checked_mul(64)?)?;
            }
            if let Some(item) = self.item_formulas.iter().rev()
                .find(|item| paths[item.axis].and_then(|p| p.get(item.position)) == Some(&item.key)
                    && item.scope.iter().all(|(axis, position, keys)| paths[*axis].and_then(|p| p.get(*position))
                        .is_some_and(|key| keys.is_empty() || keys.contains(key))))
            {
                let current = paths[item.axis]?;
                let mut siblings = Vec::new();
                if item.compiled.references.iter().any(|r| !matches!(r, Reference::Name(_))) {
                    // One entry per sibling at this field's depth, in displayed
                    // key order. Descendants and subtotal rows do not count.
                    for (path, _) in self.axes[item.axis].range::<[Key], _>(
                        (Bound::Included(&current[..item.position]), Bound::Unbounded))
                    {
                        calc.work = calc.work.checked_sub(64 + path.len().checked_mul(32)?)?;
                        if !path.starts_with(&current[..item.position]) { break; }
                        if path.len() == item.position + 1 { siblings.push(path); }
                    }
                    let field = [&self.pivot.rows, &self.pivot.columns][item.axis][item.position];
                    calc.work = calc.work.checked_sub(siblings.len().checked_mul(64 + siblings.len().max(1).ilog2() as usize * 32)?)?;
                    siblings.sort_by(|a, b| super::value_order(a, b, item.axis, self.order).unwrap_or_else(|| super::compare_items(&a[item.position], &b[item.position], field, self.pivot, self.items)));
                }
                let position = siblings.iter().position(|path| path[item.position] == item.key);
                let mut inputs = BTreeMap::new();
                for (index, reference) in item.references.iter().enumerate() {
                    calc.work = calc.work.checked_sub(128 + lengths[item.axis].checked_mul(128)?)?;
                    let reference = match item.compiled.references[index] {
                        Reference::Name(_) => reference.as_ref(),
                        Reference::At(n) => usize::try_from(i64::from(n) - 1).ok()
                            .and_then(|i| siblings.get(i).map(|p| &p[item.position])),
                        Reference::Offset(n) => position.and_then(|i| usize::try_from(i as i64 + i64::from(n)).ok())
                            .and_then(|i| siblings.get(i).map(|p| &p[item.position])),
                    };
                    let value = if let Some(reference) = reference {
                        let mut path = paths[item.axis]?.to_vec();
                        path[item.position] = reference.clone();
                        if let Some((_, id)) = self.all_axes[item.axis].get(&path) {
                            let at = if item.axis == 0 { (Some(*id), cell.1) } else { (cell.0, Some(*id)) };
                            let value = self.aggregate(calc, at, field, name)?;
                            if blank(&value) { Value::Number(0.) } else { value }
                        } else { Value::Number(0.) }
                    } else { Value::Error("#REF!") };
                    inputs.insert(index, value);
                }
                return calc.pivot_item_formula(&item.compiled, inputs, self.pos, self.depth);
            }
            let rows = self.groups.get(&cell).map_or(&[][..], Vec::as_slice);
            let field = self.groupings.get(&field).map_or(field, |group| group.group.base);
            return calc.pivot_aggregate(rows, (self.source.0, self.source.1 + field),
                name, self.pos, self.depth, Some(&self.empty));
        }
        // Totals fold visible leaf values, including calculated categories.
        // COUNT totals add the counts rather than counting the displayed cells.
        let mut ids = [Vec::new(), Vec::new()];
        for axis in 0..2 {
            for (path, (_, id)) in self.axes[axis] {
                calc.work = calc.work.checked_sub(path.len().checked_mul(64)?.checked_add(64)?)?;
                if path.len() == lengths[axis] && paths[axis].is_none_or(|p| path.starts_with(p)) {
                    ids[axis].push(*id);
                }
            }
        }
        let mut sum = super::super::summation::Sum::default();
        let mut folded: Option<f64> = None;
        for &row in &ids[0] {
            for &column in &ids[1] {
                calc.work = calc.work.checked_sub(64)?;
                let value = self.aggregate(calc, (Some(row), Some(column)), field, name)?;
                match value {
                    Value::Number(n) => {
                        sum.add(n);
                        folded = Some(match (name, folded) {
                            ("MIN", Some(previous)) => previous.min(n),
                            ("MAX", Some(previous)) => previous.max(n),
                            ("PRODUCT", Some(previous)) => previous * n,
                            _ => n,
                        });
                    }
                    Value::Error(_) | Value::LiteralError(_) => return Some(value),
                    _ => {}
                }
            }
        }
        Some(match name {
            "SUM" | "COUNT" | "COUNTA" => number(sum.total()),
            "MIN" | "MAX" | "PRODUCT" => folded.map_or_else(|| self.empty.clone(), number),
            _ => Value::Error("#VALUE!"),
        })
    }

    pub fn get(
        &mut self,
        calc: &mut Calculation<'_>,
        cell: Cell,
        measure: usize,
        name: &str,
    ) -> Option<Value> {
        let field = self.pivot.values[measure].field;
        let value = self.aggregate(calc, cell, field, name)?;
        let Some(show) = &self.pivot.values[measure].calculation else {
            return Some(value);
        };
        calc.work = calc.work.checked_sub(128 + name.len())?;
        let cache_key = (cell, measure, name.to_owned());
        if let Some(value) = self.relative.get(&cache_key) {
            calc.charge_value(value)?;
            return Some(value.clone());
        }
        let kind = show.kind.as_str();
        if matches!(kind, "totalPercent" | "rowPercent" | "colPercent" | "index") {
            if blank(&value) {
                return Some(value);
            }
            let denominator = match kind {
                "rowPercent" => (cell.0, None),
                "colPercent" => (None, cell.1),
                _ => (None, None),
            };
            let total = self.aggregate(calc, denominator, field, name)?;
            if kind == "index" {
                let row = self.aggregate(calc, (cell.0, None), field, name)?;
                let column = self.aggregate(calc, (None, cell.1), field, name)?;
                return Some(
                    match (
                        numeric(value),
                        numeric(total),
                        numeric(row),
                        numeric(column),
                    ) {
                        (Err(e), _, _, _)
                        | (_, Err(e), _, _)
                        | (_, _, Err(e), _)
                        | (_, _, _, Err(e)) => e,
                        (_, _, Ok(0.), _) | (_, _, _, Ok(0.)) => Value::Error("#DIV/0!"),
                        (Ok(v), Ok(t), Ok(r), Ok(c)) => {
                            let numerator = v * t;
                            let denominator = r * c;
                            let result = if numerator.is_finite()
                                && denominator.is_finite()
                                && denominator != 0.
                                && (numerator != 0. || v == 0. || t == 0.)
                            {
                                numerator / denominator
                            } else {
                                let result = (v / r) * (t / c);
                                if result.is_finite() && result != 0. {
                                    result
                                } else {
                                    (v / c) * (t / r)
                                }
                            };
                            number(result)
                        }
                    },
                );
            }
            return Some(divide(value, total));
        }
        let fields = [&self.pivot.rows, &self.pivot.columns];
        let (axis, base) = match kind {
            "percentOfParentRow" => (0, None),
            "percentOfParentCol" => (1, None),
            _ => {
                let Some(field) = show.base_field else {
                    return Some(Value::Error("#REF!"));
                };
                let Some((axis, index)) = fields
                    .iter()
                    .enumerate()
                    .find_map(|(a, f)| f.iter().position(|&f| f == field).map(|i| (a, i)))
                else {
                    return Some(Value::Error("#REF!"));
                };
                (axis, Some(index))
            }
        };
        let id = if axis == 0 { cell.0 } else { cell.1 };
        let current = id.map_or(&[][..], |id| self.keys[axis][id]);
        let at = |id| {
            if axis == 0 {
                (id, cell.1)
            } else {
                (cell.0, id)
            }
        };
        if matches!(
            kind,
            "percentOfParentRow" | "percentOfParentCol" | "percentOfParent"
        ) {
            if blank(&value) {
                return Some(value);
            }
            let length = base
                .unwrap_or_else(|| current.len().saturating_sub(1))
                .min(current.len());
            let parent = if length == 0 {
                None
            } else {
                Some(self.axes[axis].get(&current[..length])?.1)
            };
            let denominator = self.aggregate(calc, at(parent), field, name)?;
            return Some(divide(value, denominator));
        }
        let base = base?;
        let relative = matches!(kind, "difference" | "percent" | "percentDiff")
            && matches!(show.base_item, Some(PivotItem::Previous | PivotItem::Next));
        let running = matches!(kind, "runTotal" | "percentOfRunningTotal");
        let collapsed = |key: &[Key], index: usize| {
            index + 1 < fields[axis].len()
                && key.get(index).is_some_and(|item| {
                    self.collapsed
                        .get(&fields[axis][index])
                        .is_some_and(|items| items.contains(item))
                })
        };
        // LibreOffice dptabres.cxx retains a following Values dimension even
        // when intervening grouping dimensions are hidden.
        let no_details = |key: &[Key], index: usize| {
            collapsed(key, index)
                && !self
                    .pivot
                    .data_axis()
                    .is_some_and(|a| a.rows == (axis == 0) && a.position > index)
        };
        calc.work = calc.work.checked_sub(current.len().checked_mul(32)?)?;
        if relative && !current.is_empty() && no_details(current, current.len() - 1)
            || running && no_details(current, base)
        {
            return Some(Value::Error("#VALUE!"));
        }
        if current.len() <= base {
            return Some(self.empty.clone());
        }
        // Same ancestors and descendants, ordered by the displayed base field.
        // Compute the whole sibling series once for running totals and ranking.
        let mut siblings = Vec::new();
        for (key, (_, id)) in
            self.axes[axis].range::<[Key], _>((Bound::Included(&current[..base]), Bound::Unbounded))
        {
            if !key.starts_with(&current[..base]) {
                break;
            }
            calc.work = calc.work.checked_sub(64 + key.len().checked_mul(32)?)?;
            // Hidden child groups cannot be previous/next, named comparison,
            // running-total or ranking items. Keep original aggregates for totals.
            if key
                .iter()
                .enumerate()
                .any(|(index, _)| index + 1 < key.len() && collapsed(key, index))
                || relative && !key.is_empty() && no_details(key, key.len() - 1)
                || running && no_details(key, base)
            {
                continue;
            }
            if key.len() == current.len()
                && key[..base] == current[..base]
                && key[base + 1..] == current[base + 1..]
            {
                siblings.push((key, *id));
            }
        }
        calc.work = calc.work.checked_sub(siblings.len().checked_mul(64 + siblings.len().max(1).ilog2() as usize * 32)?)?;
        siblings.sort_by(|(a, _), (b, _)| super::value_order(a, b, axis, self.order).unwrap_or_else(|| super::compare_items(&a[base], &b[base], fields[axis][base], self.pivot, self.items)));
        let mut values = Vec::with_capacity(siblings.len());
        for (_, id) in &siblings {
            values.push(self.aggregate(calc, at(Some(*id)), field, name)?);
        }
        if matches!(kind, "difference" | "percent" | "percentDiff") {
            let named = if let Some(PivotItem::Value(value)) = &show.base_item {
                let key = match self.groupings.get(&fields[axis][base]) {Some(g)=>g.selected_key(value,&mut calc.work),None=>selected_key(value,&mut calc.work)}?;
                siblings.iter().position(|(k, _)| k[base] == key)
            } else {
                None
            };
            for (index, ((_, id), value)) in siblings.iter().zip(&values).enumerate() {
                calc.work = calc.work.checked_sub(160 + name.len())?;
                let other = match show.base_item.as_ref()? {
                    PivotItem::Value(_) => named,
                    PivotItem::Previous => index.checked_sub(1),
                    PivotItem::Next => index.checked_add(1).filter(|&i| i < values.len()),
                };
                let result = if let Some(other) = other {
                    if other == index && kind != "percent" {
                        self.empty.clone()
                    } else if kind == "percent" {
                        divide(value.clone(), values[other].clone())
                    } else {
                        match (numeric(value.clone()), numeric(values[other].clone())) {
                            (Err(e), _) | (_, Err(e)) => e,
                            (Ok(a), Ok(b)) => {
                                let difference = number(a - b);
                                if kind == "difference" {
                                    difference
                                } else {
                                    divide(difference, values[other].clone())
                                }
                            }
                        }
                    }
                } else if matches!(show.base_item, Some(PivotItem::Value(_))) {
                    Value::Error("#N/A")
                } else {
                    self.empty.clone()
                };
                calc.charge_value(&result)?;
                self.relative
                    .insert((at(Some(*id)), measure, name.into()), result);
            }
            return self.relative.get(&cache_key).cloned();
        }
        if matches!(kind, "rankAscending" | "rankDescending") {
            calc.work = calc.work.checked_sub(
                values
                    .len()
                    .checked_mul(128 + values.len().max(1).ilog2() as usize * 16)?,
            )?;
            let mut ordered: Vec<_> = values
                .iter()
                .filter_map(|v| {
                    if let Value::Number(n) = v {
                        Some(*n)
                    } else {
                        None
                    }
                })
                .collect();
            ordered.sort_by(f64::total_cmp);
            for ((_, id), value) in siblings.iter().zip(values) {
                let result = match value {
                    Value::Number(n) => Value::Number(
                        1. + if kind == "rankAscending" {
                            ordered.partition_point(|v| *v < n) as f64
                        } else {
                            (ordered.len() - ordered.partition_point(|v| *v <= n)) as f64
                        },
                    ),
                    value => value,
                };
                self.relative
                    .insert((at(Some(*id)), measure, name.into()), result);
            }
        } else {
            let mut total = Value::Number(0.);
            let mut running = Vec::with_capacity(values.len());
            for value in values {
                total = match (numeric(total), numeric(value)) {
                    (Err(e), _) | (_, Err(e)) => e,
                    (Ok(a), Ok(b)) => number(a + b),
                };
                calc.work = calc.work.checked_sub(128 + name.len())?;
                calc.charge_value(&total)?;
                running.push(total.clone());
            }
            for ((_, id), value) in siblings.iter().zip(running) {
                let result = if kind == "percentOfRunningTotal" {
                    divide(value, total.clone())
                } else {
                    value
                };
                self.relative
                    .insert((at(Some(*id)), measure, name.into()), result);
            }
        }
        self.relative.get(&cache_key).cloned()
    }
}
