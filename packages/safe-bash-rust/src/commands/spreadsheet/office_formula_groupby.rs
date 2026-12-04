//! Formula grouping shares pivot keys, LAMBDA calls and dynamic spill handling.
//! Two-axis layout and relative totals adapt Univer's logical/grouping.ts;
//! see GROUPING-NOTICE.md. Totals aggregate source records, never group results.
use super::super::pivot::Key;
use super::{Calculation, Coord, Expr, Value, lookup, pivot};
use std::collections::BTreeMap;

struct Group {
    first: usize,
    level: usize,
    parent: usize,
    records: Vec<usize>,
    children: BTreeMap<Key, usize>,
    values: Vec<Value>,
}

fn omitted(arg: Option<&Expr>) -> bool {
    arg.is_none_or(|arg| matches!(arg, Expr::Value(Value::Blank | Value::Omitted)))
}

impl Calculation<'_> {
    pub(super) fn groupby(
        &mut self,
        args: &[Expr],
        pos: Coord,
        depth: usize,
        is_pivot: bool,
    ) -> Option<Value> {
        let offset = usize::from(is_pivot);
        if !(3 + offset..=if is_pivot { 11 } else { 8 }).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let mut inputs = Vec::new();
        for (i, arg) in args[..3 + offset].iter().enumerate() {
            if is_pivot && i < 2 && omitted(Some(arg)) {
                inputs.push(Vec::new());
                continue;
            }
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
        let columns = if is_pivot { inputs.pop()? } else { Vec::new() };
        let mut fields = [inputs.pop()?, columns];
        let height = values.len();
        for field in &mut fields {
            if field.is_empty() {
                self.work = self
                    .work
                    .checked_sub(height.checked_mul(std::mem::size_of::<Vec<Value>>())?)?;
                field.resize_with(height, Vec::new);
            }
        }
        let widths = [fields[0].first()?.len(), fields[1].first()?.len()];
        let keys = widths[0];
        let measures = values.first()?.len();
        if height == 0
            || !is_pivot && keys == 0
            || measures == 0
            || fields.iter().zip(widths).any(|(field, width)| {
                field.len() != height || field.iter().any(|r| r.len() != width)
            })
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
        if (!vertical || is_pivot) && count > 1 && measures > 1 && count != measures {
            return Some(Value::Error("#VALUE!"));
        }
        let results = if vertical && !is_pivot {
            measures.checked_mul(count)?
        } else {
            measures.max(count)
        };
        self.work = self.work.checked_sub(results.checked_mul(16)?)?;
        let calls = (0..results)
            .map(|i| {
                if vertical && !is_pivot {
                    (i / count, i % count)
                } else {
                    (
                        if measures == 1 { 0 } else { i },
                        if count == 1 { 0 } else { i },
                    )
                }
            })
            .collect::<Vec<_>>();
        let mut options = [
            None,
            Some(i64::from(keys > 0)),
            Some(0_i64),
            Some(i64::from(widths[1] > 0)),
        ];
        for (slot, argument) in [
            3 + offset,
            4 + offset,
            if is_pivot { 10 } else { 7 },
            if is_pivot { 7 } else { usize::MAX },
        ]
        .into_iter()
        .enumerate()
        {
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
        let totals = [options[1]?, options[3]?];
        let relative = if is_pivot { options[2]? } else { 2 };
        let table = if is_pivot { 0 } else { options[2]? };
        if headers.is_some_and(|h| !(0..=3).contains(&h))
            || !(0..=1).contains(&table)
            || !(0..=4).contains(&relative)
            || totals
                .iter()
                .zip(widths)
                .any(|(n, width)| width > 0 && n.unsigned_abs() > width as u64)
            || table == 1 && totals[0].abs() > 1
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
        let show_headers = matches!(headers, Some(2 | 3))
            || is_pivot && headers.is_none() && skip == 1 && (count > 1 || measures > 1);
        let mut sorts = [Vec::new(), Vec::new()];
        for (axis, argument) in [5 + offset, if is_pivot { 8 } else { usize::MAX }]
            .into_iter()
            .enumerate()
        {
            let keys = widths[axis];
            let sort = &mut sorts[axis];
            if !omitted(args.get(argument)) {
                let value = self.eval(&args[argument], pos, depth + 1, true)?;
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
                    if n == 0.
                        || n.abs() > (keys + if is_pivot { results } else { measures }) as f64
                    {
                        return Some(Value::Error("#VALUE!"));
                    }
                    self.work = self.work.checked_sub(8)?;
                    sort.push(n as i64);
                }
                if sort.len() > 1 && sort.iter().any(|n| n.unsigned_abs() as usize > keys) {
                    return Some(Value::Error("#VALUE!"));
                }
            }
            if is_pivot && widths[1 - axis] > 0 && totals[1 - axis] == 0 {
                sort.retain(|n| n.unsigned_abs() as usize <= keys);
            }
        }
        let filter_index = if is_pivot { 9 } else { 6 };
        let filter = if !omitted(args.get(filter_index)) {
            let value = self.eval(&args[filter_index], pos, depth + 1, true)?;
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
        let mut axes = Vec::with_capacity(2);
        for axis in 0..2 {
            let fields = &fields[axis];
            let keys = widths[axis];
            let total = totals[axis];
            let sort = &sorts[axis];
            self.work = self.work.checked_sub(std::mem::size_of::<Group>())?;
            let mut groups = vec![Group {
                first: skip,
                level: 0,
                parent: 0,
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
                            parent,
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
            let value_sort = sort
                .first()
                .copied()
                .filter(|n| n.unsigned_abs() as usize > keys);
            if (!is_pivot && axis == 0) || value_sort.is_some() {
                // PERCENTOF's denominator is the source sum. Compute it once rather
                // than copying the whole input for every distinct group.
                let mut denominators = Vec::new();
                if labels.iter().any(|name| name == "PERCENTOF") {
                    for column in 0..measures {
                        let array =
                            self.groupby_column(&values, &groups[0].records, column, depth)?;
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
            }
            self.work = self
                .work
                .checked_sub(groups.len().checked_mul(std::mem::size_of::<Vec<Key>>())?)?;
            let mut sorting = Vec::with_capacity(groups.len());
            for group in &groups {
                let mut row = Vec::new();
                if let Some(column) = value_sort {
                    let offset = (column.unsigned_abs() as usize - keys - 1)
                        * if vertical && !is_pivot { count } else { 1 };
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
            if keys == 0 {
                order.push(0);
            } else if table == 1 {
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
            axes.push((groups, order));
        }
        let (row_groups, row_order) = &axes[0];
        let (col_groups, col_order) = &axes[1];
        let columns_per_group = if vertical {
            if is_pivot { 1 } else { measures }
        } else {
            results
        };
        let rows_per_group = if vertical {
            if is_pivot { results } else { count }
        } else {
            1
        };
        let leading = keys.checked_add(usize::from(vertical))?;
        let width = leading.checked_add(col_order.len().checked_mul(columns_per_group)?)?;
        let extra = widths[1]
            + usize::from(show_headers) * (1 + usize::from(widths[1] > 0))
            + usize::from(!vertical && count > 1);
        let height = row_order
            .len()
            .checked_mul(rows_per_group)?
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
        let empty = Value::Text(String::new());
        let mut output = Vec::with_capacity(height);
        if show_headers && widths[1] > 0 {
            let mut row = vec![empty.clone(); leading];
            let names = self.groupby_headers(&fields[1], "Column Field", skip)?;
            row.extend(names.into_iter().take(width - leading));
            row.resize(width, empty.clone());
            output.push(row);
        }
        self.work = self.work.checked_sub(
            col_order.len().checked_mul(
                widths[1]
                    .checked_mul(std::mem::size_of::<Value>())?
                    .checked_add(std::mem::size_of::<Vec<Value>>())?,
            )?,
        )?;
        let mut column_keys = Vec::with_capacity(col_order.len());
        for &id in col_order {
            column_keys.push(self.groupby_labels(&col_groups[id], &fields[1], totals[1])?);
        }
        for level in 0..widths[1] {
            let mut row = vec![empty.clone(); leading];
            for key in &column_keys {
                for _ in 0..columns_per_group {
                    self.charge_value(&key[level])?;
                    row.push(key[level].clone());
                }
            }
            output.push(row);
        }
        let label = |f: usize| {
            if is_pivot && labels[f] == "PERCENTOF" {
                "%"
            } else {
                labels[f].as_str()
            }
        };
        if !vertical && count > 1 {
            let mut row = vec![empty.clone(); leading];
            for _ in col_order {
                for &(_, f) in &calls {
                    self.work = self.work.checked_sub(label(f).len())?;
                    row.push(Value::Text(label(f).into()));
                }
            }
            output.push(row);
        }
        if show_headers {
            let mut row = self.groupby_headers(&fields[0], "Row Field", skip)?;
            if vertical {
                row.push(empty.clone());
            }
            let names = self.groupby_headers(&values, "Value", skip)?;
            for _ in col_order {
                for c in 0..columns_per_group {
                    let column = if vertical && !is_pivot { c } else { calls[c].0 };
                    self.charge_value(&names[column])?;
                    row.push(names[column].clone());
                }
            }
            output.push(row);
        }
        let mut denominators = BTreeMap::new();
        for &r in row_order {
            if is_pivot {
                self.work = self.work.checked_sub(
                    col_order.len().checked_mul(
                        results
                            .checked_mul(std::mem::size_of::<Value>())?
                            .checked_add(std::mem::size_of::<Vec<Value>>())?,
                    )?,
                )?;
            }
            let mut cells = Vec::with_capacity(col_order.len());
            for &c in col_order {
                if !is_pivot {
                    break;
                }
                self.work = self.work.checked_sub(
                    (row_groups[r].records.len() + col_groups[c].records.len()).checked_mul(16)?,
                )?;
                let selected = intersection(&row_groups[r].records, &col_groups[c].records);
                let mut row = Vec::with_capacity(results);
                for &(column, f) in &calls {
                    if selected.is_empty() || widths[1] > 0 && c == 0 && measures > 1 && count == 1
                    {
                        row.push(empty.clone());
                        continue;
                    }
                    let subset = self.groupby_column(&values, &selected, column, depth)?;
                    let mut arguments = vec![(subset, None)];
                    if arities[f] == 2 {
                        let (dr, dc) = match relative {
                            0 => (0, c),
                            1 => (r, 0),
                            2 => (0, 0),
                            3 => (r, col_groups[c].parent),
                            _ => (row_groups[r].parent, c),
                        };
                        let key = (dr, dc, column);
                        let denominator = if labels[f] == "PERCENTOF"
                            && denominators.contains_key(&key)
                        {
                            let value = denominators.get(&key)?;
                            self.charge_value(value)?;
                            value.clone()
                        } else {
                            self.work = self.work.checked_sub(
                                (row_groups[dr].records.len() + col_groups[dc].records.len())
                                    .checked_mul(16)?,
                            )?;
                            let selected =
                                intersection(&row_groups[dr].records, &col_groups[dc].records);
                            let array = self.groupby_column(&values, &selected, column, depth)?;
                            if labels[f] == "PERCENTOF" {
                                let value = self.aggregate_excel(
                                    "SUM",
                                    &[Expr::Value(array)],
                                    pos,
                                    depth + 1,
                                )?;
                                self.work = self.work.checked_sub(128)?;
                                self.charge_value(&value)?;
                                denominators.insert(key, value.clone());
                                value
                            } else {
                                array
                            }
                        };
                        arguments.push((denominator, None));
                    }
                    let value = self.invoke_values(functions[f], arguments, pos, depth + 1)?;
                    row.push(self.lambda_element(value, pos, depth + 1)?);
                }
                cells.push(row);
            }
            for f in 0..rows_per_group {
                let mut row = self.groupby_labels(&row_groups[r], &fields[0], totals[0])?;
                if vertical {
                    self.work = self.work.checked_sub(label(calls[f].1).len())?;
                    row.push(Value::Text(label(calls[f].1).into()));
                }
                for c in 0..col_order.len() {
                    for i in 0..columns_per_group {
                        let index = if vertical {
                            if is_pivot { f } else { i * count + f }
                        } else {
                            i
                        };
                        let value = if is_pivot {
                            &cells[c][index]
                        } else {
                            &row_groups[r].values[index]
                        };
                        self.charge_value(value)?;
                        row.push(value.clone());
                    }
                }
                output.push(row);
            }
        }
        self.result_format = None;
        Some(Value::Matrix(output, Default::default()))
    }

    fn groupby_labels(
        &mut self,
        group: &Group,
        fields: &[Vec<Value>],
        total: i64,
    ) -> Option<Vec<Value>> {
        let mut row = Vec::with_capacity(fields.first()?.len());
        for column in 0..fields.first()?.len() {
            row.push(if group.level == 0 && column == 0 {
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
        Some(row)
    }
    fn groupby_headers(
        &mut self,
        fields: &[Vec<Value>],
        prefix: &str,
        skip: usize,
    ) -> Option<Vec<Value>> {
        let mut row = Vec::with_capacity(fields.first()?.len());
        for (i, value) in fields.first()?.iter().enumerate() {
            row.push(if skip == 1 {
                self.charge_value(value)?;
                value.clone()
            } else {
                self.work = self.work.checked_sub(prefix.len() + 32)?;
                Value::Text(format!("{prefix} {}", i + 1))
            });
        }
        Some(row)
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

fn intersection(a: &[usize], b: &[usize]) -> Vec<usize> {
    let mut out = Vec::with_capacity(a.len().min(b.len()));
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                out.push(a[i]);
                i += 1;
                j += 1;
            }
        }
    }
    out
}
