//! Formula grouping shares pivot keys, LAMBDA calls and dynamic spill handling.
//! Layout checked against saved Excel GROUPBY examples; options follow Microsoft's
//! GROUPBY specification. Totals aggregate source records, never group results.
use super::super::pivot::Key;
use super::{Calculation, Coord, Expr, Value, lookup, pivot};
use std::collections::BTreeMap;

struct Group {
    first: usize,
    level: usize,
    records: Vec<usize>,
    children: BTreeMap<Key, usize>,
    values: Vec<Value>,
}

fn omitted(arg: Option<&Expr>) -> bool {
    arg.is_none_or(|arg| matches!(arg, Expr::Value(Value::Blank | Value::Omitted)))
}

impl Calculation<'_> {
    pub(super) fn groupby(&mut self, args: &[Expr], pos: Coord, depth: usize) -> Option<Value> {
        if !(3..=8).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let mut inputs = Vec::new();
        for arg in &args[..3] {
            let value = self.eval(arg, pos, depth + 1, true)?;
            match value {
                Value::Error(e) | Value::LiteralError(e) => return Some(Value::Error(e)),
                Value::InvalidReference | Value::InvalidRange(..) => {
                    return Some(Value::Error("#REF!"));
                }
                Value::Set(_) => return Some(Value::Error("#VALUE!")),
                Value::Range(a, b) if a.0 != b.0 => return Some(Value::Error("#VALUE!")),
                _ => {}
            }
            inputs.push(self.matrix(value, depth + 1)?);
        }
        let callbacks = inputs.pop()?;
        let values = inputs.pop()?;
        let fields = inputs.pop()?;
        let height = fields.len();
        let keys = fields.first()?.len();
        let measures = values.first()?.len();
        if height == 0
            || keys == 0
            || measures == 0
            || values.len() != height
            || fields.iter().any(|r| r.len() != keys)
            || values.iter().any(|r| r.len() != measures)
            || callbacks.is_empty()
            || callbacks[0].is_empty()
            || callbacks.len() > 1 && callbacks[0].len() > 1
        {
            return Some(Value::Error("#VALUE!"));
        }
        let vertical = callbacks.len() > 1;
        let mut functions = Vec::new();
        let mut labels = Vec::new();
        let mut arities = Vec::new();
        for value in callbacks.into_iter().flatten() {
            let index = match value {
                Value::Lambda(index) => index,
                Value::Error(e) | Value::LiteralError(e) => return Some(Value::Error(e)),
                _ => return Some(Value::Error("#VALUE!")),
            };
            let function = self.lambdas.get(index)?;
            let count = if function.accepts(1, true) {
                1
            } else if function.accepts(2, true) {
                2
            } else {
                return Some(Value::Error("#VALUE!"));
            };
            self.work = self
                .work
                .checked_sub(64 + function.aggregation_name().len())?;
            labels.push(function.aggregation_name().to_owned());
            functions.push(index);
            arities.push(count);
        }
        let count = functions.len();
        // Horizontal functions align with value columns; either side can be
        // a single column. A vertical vector runs every function per measure.
        if !vertical && count > 1 && measures > 1 && count != measures {
            return Some(Value::Error("#VALUE!"));
        }
        let results = if vertical {
            measures.checked_mul(count)?
        } else {
            measures.max(count)
        };
        self.work = self.work.checked_sub(results.checked_mul(16)?)?;
        let calls = (0..results)
            .map(|i| {
                if vertical {
                    (i / count, i % count)
                } else {
                    (
                        if measures == 1 { 0 } else { i },
                        if count == 1 { 0 } else { i },
                    )
                }
            })
            .collect::<Vec<_>>();
        let mut options = [None, Some(1_i64), Some(0_i64)];
        for (slot, argument) in [3, 4, 7].into_iter().enumerate() {
            if omitted(args.get(argument)) {
                continue;
            }
            let value = self.eval(&args[argument], pos, depth + 1, true)?;
            let value = self.scalar(value, pos, depth + 1)?;
            if let Value::Error(e) | Value::LiteralError(e) = value {
                return Some(Value::Error(e));
            }
            let Some(n) = value
                .numeric()
                .filter(|n| n.is_finite() && n.abs() <= i32::MAX as f64)
            else {
                return Some(Value::Error("#VALUE!"));
            };
            options[slot] = Some(n.trunc() as i64);
        }
        let headers = options[0];
        let total = options[1]?;
        let table = options[2]?;
        if headers.is_some_and(|h| !(0..=3).contains(&h))
            || !(0..=1).contains(&table)
            || total.unsigned_abs() > keys as u64
            || table == 1 && total.abs() > 1
        {
            return Some(Value::Error("#VALUE!"));
        }
        let skip = usize::from(match headers {
            Some(1 | 3) => true,
            None => {
                height > 1
                    && matches!(values[0][0], Value::Text(_) | Value::UninternedText(_))
                    && matches!(values[1][0], Value::Number(_))
            }
            _ => false,
        });
        let show_headers = matches!(headers, Some(2 | 3));
        let mut sort = Vec::new();
        if !omitted(args.get(5)) {
            let value = self.eval(&args[5], pos, depth + 1, true)?;
            let rows = self.matrix(value, depth + 1)?;
            if rows.is_empty() || rows[0].is_empty() || rows.len() > 1 && rows[0].len() > 1 {
                return Some(Value::Error("#VALUE!"));
            }
            for value in rows.into_iter().flatten() {
                if let Value::Error(e) | Value::LiteralError(e) = value {
                    return Some(Value::Error(e));
                }
                let Some(n) = value.numeric().filter(|n| n.is_finite()).map(f64::trunc) else {
                    return Some(Value::Error("#VALUE!"));
                };
                if n == 0. || n.abs() > (keys + measures) as f64 {
                    return Some(Value::Error("#VALUE!"));
                }
                self.work = self.work.checked_sub(8)?;
                sort.push(n as i64);
            }
            if sort.len() > 1 && sort.iter().any(|n| n.unsigned_abs() as usize > keys) {
                return Some(Value::Error("#VALUE!"));
            }
        }
        let filter = if !omitted(args.get(6)) {
            let value = self.eval(&args[6], pos, depth + 1, true)?;
            if let Value::Error(e) | Value::LiteralError(e) = value {
                return Some(Value::Error(e));
            }
            let rows = self.matrix(value, depth + 1)?;
            if rows.len() != height || rows.iter().any(|r| r.len() != 1) {
                return Some(Value::Error("#VALUE!"));
            }
            Some(rows)
        } else {
            None
        };
        self.work = self.work.checked_sub(std::mem::size_of::<Group>())?;
        let mut groups = vec![Group {
            first: skip,
            level: 0,
            records: Vec::new(),
            children: BTreeMap::new(),
            values: Vec::new(),
        }];
        for row in skip..height {
            self.tick(depth)?;
            if let Some(filter) = &filter {
                if let Value::Error(e) | Value::LiteralError(e) = filter[row][0] {
                    return Some(Value::Error(e));
                }
                let Some(include) = lookup::boolean(&filter[row][0]) else {
                    return Some(Value::Error("#VALUE!"));
                };
                if !include {
                    continue;
                }
            }
            self.work = self
                .work
                .checked_sub((keys + 1).checked_mul(std::mem::size_of::<usize>())?)?;
            groups[0].records.push(row);
            let mut parent = 0;
            for (column, value) in fields[row].iter().enumerate() {
                let key = pivot::key(value, &mut self.work)?;
                let next = if let Some(&next) = groups[parent].children.get(&key) {
                    next
                } else {
                    self.work = self.work.checked_sub(std::mem::size_of::<Group>() + 96)?;
                    let next = groups.len();
                    groups.push(Group {
                        first: row,
                        level: column + 1,
                        records: Vec::new(),
                        children: BTreeMap::new(),
                        values: Vec::new(),
                    });
                    groups[parent].children.insert(key, next);
                    next
                };
                groups[next].records.push(row);
                parent = next;
            }
        }
        if groups[0].records.is_empty() {
            return Some(Value::Error("#CALC!"));
        }
        // PERCENTOF's denominator is the source sum. Compute it once rather
        // than copying the whole input for every distinct group.
        let mut denominators = Vec::new();
        if labels.iter().any(|name| name == "PERCENTOF") {
            for column in 0..measures {
                let array = self.groupby_column(&values, &groups[0].records, column, depth)?;
                denominators.push(self.aggregate_excel(
                    "SUM",
                    &[Expr::Value(array)],
                    pos,
                    depth + 1,
                )?);
            }
        }
        self.work = self
            .work
            .checked_sub(groups[0].records.len().checked_mul(8)?)?;
        let selected = groups[0].records.clone();
        for group in &mut groups {
            self.work = self
                .work
                .checked_sub(results.checked_mul(std::mem::size_of::<Value>())?)?;
            for &(column, f) in &calls {
                let index = functions[f];
                let subset = self.groupby_column(&values, &group.records, column, depth)?;
                let mut arguments = vec![(subset, None)];
                if arities[f] == 2 {
                    let all = if labels[f] == "PERCENTOF" {
                        self.charge_value(&denominators[column])?;
                        denominators[column].clone()
                    } else {
                        // The root's row list is immutable; filter and header
                        // decisions apply to both subset and full data.
                        self.groupby_column(&values, &selected, column, depth)?
                    };
                    arguments.push((all, None));
                }
                let value = self.invoke_values(index, arguments, pos, depth + 1)?;
                group
                    .values
                    .push(self.lambda_element(value, pos, depth + 1)?);
            }
        }
        let value_sort = sort
            .first()
            .copied()
            .filter(|n| n.unsigned_abs() as usize > keys);
        self.work = self
            .work
            .checked_sub(groups.len().checked_mul(std::mem::size_of::<Vec<Key>>())?)?;
        let mut sorting = Vec::with_capacity(groups.len());
        for group in &groups {
            let mut row = Vec::new();
            if let Some(column) = value_sort {
                let offset =
                    (column.unsigned_abs() as usize - keys - 1) * if vertical { count } else { 1 };
                row.push(pivot::key(&group.values[offset], &mut self.work)?);
            }
            for value in &fields[group.first] {
                row.push(pivot::key(value, &mut self.work)?);
            }
            sorting.push(row);
        }
        let compare = |a: usize, b: usize, level: Option<usize>| {
            if let Some(column) = value_sort {
                let order = sorting[a][0].cmp(&sorting[b][0]);
                let order = if column < 0 { order.reverse() } else { order };
                if !order.is_eq() {
                    return order;
                }
            }
            let offset = usize::from(value_sort.is_some());
            if let Some(level) = level {
                let order = sorting[a][offset + level].cmp(&sorting[b][offset + level]);
                if sort.iter().any(|&n| n == -(level as i64 + 1)) {
                    order.reverse()
                } else {
                    order
                }
            } else {
                for &column in sort.iter().filter(|n| n.unsigned_abs() as usize <= keys) {
                    let column_index = offset + column.unsigned_abs() as usize - 1;
                    let order = sorting[a][column_index].cmp(&sorting[b][column_index]);
                    let order = if column < 0 { order.reverse() } else { order };
                    if !order.is_eq() {
                        return order;
                    }
                }
                sorting[a][offset..].cmp(&sorting[b][offset..])
            }
        };
        self.work = self.work.checked_sub(
            groups
                .len()
                .checked_mul(64 + 16 * (groups.len().ilog2() as usize + 1))?,
        )?;
        let mut order = Vec::new();
        if table == 1 {
            order.extend((1..groups.len()).filter(|&i| groups[i].level == keys));
            order.sort_by(|&a, &b| compare(a, b, None));
            if total < 0 {
                order.insert(0, 0);
            } else if total > 0 {
                order.push(0);
            }
        } else {
            // Explicit enter/leave events keep arbitrary grouping depths off
            // the native/WASM call stack and put totals on the requested side.
            let mut pending = vec![(0, false)];
            while let Some((id, leaving)) = pending.pop() {
                self.tick(depth)?;
                let group = &groups[id];
                let leaf = group.level == keys;
                let summary = total != 0 && group.level < total.unsigned_abs() as usize;
                if leaving {
                    if summary && total > 0 {
                        order.push(id);
                    }
                    continue;
                }
                if leaf || summary && total < 0 {
                    order.push(id);
                }
                if leaf {
                    continue;
                }
                pending.push((id, true));
                let mut children = group.children.values().copied().collect::<Vec<_>>();
                children.sort_by(|&a, &b| compare(a, b, Some(group.level)));
                pending.extend(children.into_iter().rev().map(|i| (i, false)));
            }
        }
        let width = keys.checked_add(if vertical { 1 + measures } else { results })?;
        let extra = usize::from(show_headers) + usize::from(!vertical && count > 1);
        let height = order
            .len()
            .checked_mul(if vertical { count } else { 1 })?
            .checked_add(extra)?;
        if width > 16384 || height > 1048576 {
            return Some(Value::Error("#VALUE!"));
        }
        self.work = self.work.checked_sub(
            height.checked_mul(
                width
                    .checked_mul(std::mem::size_of::<Value>())?
                    .checked_add(std::mem::size_of::<Vec<Value>>())?,
            )?,
        )?;
        let mut output = Vec::with_capacity(height);
        if !vertical && count > 1 {
            let mut row = vec![Value::Text(String::new()); keys];
            for &(_, f) in &calls {
                let label = &labels[f];
                self.work = self.work.checked_sub(label.len())?;
                row.push(Value::Text(label.clone()));
            }
            output.push(row);
        }
        if show_headers {
            let mut row = Vec::with_capacity(width);
            for c in 0..keys {
                let value = if skip == 1 {
                    self.charge_value(&fields[0][c])?;
                    fields[0][c].clone()
                } else {
                    Value::Text(format!("Row Field {}", c + 1))
                };
                row.push(value);
            }
            if vertical {
                row.push(Value::Text(String::new()));
            }
            for i in 0..if vertical { measures } else { results } {
                let c = if vertical { i } else { calls[i].0 };
                let value = if skip == 1 {
                    self.charge_value(&values[0][c])?;
                    values[0][c].clone()
                } else {
                    Value::Text(format!("Value {}", c + 1))
                };
                row.push(value);
            }
            output.push(row);
        }
        for id in order {
            let group = &groups[id];
            for f in 0..if vertical { count } else { 1 } {
                let mut row = Vec::with_capacity(width);
                for column in 0..keys {
                    row.push(if id == 0 && column == 0 {
                        Value::Text(
                            if total.abs() > 1 {
                                "Grand Total"
                            } else {
                                "Total"
                            }
                            .into(),
                        )
                    } else if column < group.level {
                        self.charge_value(&fields[group.first][column])?;
                        fields[group.first][column].clone()
                    } else {
                        Value::Text(String::new())
                    });
                }
                if vertical {
                    self.work = self.work.checked_sub(labels[f].len())?;
                    row.push(Value::Text(labels[f].clone()));
                }
                for c in 0..if vertical { measures } else { results } {
                    let index = if vertical { c * count + f } else { c };
                    let value = &group.values[index];
                    self.charge_value(value)?;
                    row.push(value.clone());
                }
                output.push(row);
            }
        }
        self.result_format = None;
        Some(Value::Matrix(output, Default::default()))
    }

    fn groupby_column(
        &mut self,
        values: &[Vec<Value>],
        records: &[usize],
        column: usize,
        depth: usize,
    ) -> Option<Value> {
        self.work = self.work.checked_sub(
            records
                .len()
                .checked_mul(std::mem::size_of::<Value>() + std::mem::size_of::<Vec<Value>>())?,
        )?;
        let mut output = Vec::with_capacity(records.len());
        for &row in records {
            self.tick(depth)?;
            self.charge_value(&values[row][column])?;
            output.push(vec![values[row][column].clone()]);
        }
        Some(Value::Matrix(output, Default::default()))
    }
}
