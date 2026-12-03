// Array shape operations adapted from IronCalc lookup_and_reference/
// {drop_take,tocol_torow,hstack_vstack,choosecols_chooserows}.rs.
// MIT, LICENSE.IronCalc, f93662006b8fb1c401dc870bbda26c5d60ac6037.
// FLATTEN/ARRAY_CONSTRAIN adapted from Univer array/{flatten,array-constrain},
// 4767b3b309467c283bbd52b725536ca73861e0fc. Copyright 2023-present DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer.
use super::{Calculation, Coord, Expr, Value, lookup};
use std::collections::BTreeMap;

impl Calculation<'_> {
    pub(super) fn shape_function(
        &mut self,
        name: &str,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        let stack = matches!(name, "HSTACK" | "VSTACK");
        let flatten = matches!(name, "TOCOL" | "TOROW");
        let constrain = name == "ARRAY_CONSTRAIN";
        let slice = matches!(name, "TAKE" | "DROP") || constrain;
        let sheets_flatten = name == "FLATTEN";
        if args.len()
            < if stack || flatten || sheets_flatten {
                1
            } else {
                2
            }
            || (flatten || slice) && args.len() > 3
            || constrain && args.len() != 3
            || sheets_flatten && args.len() > 255
        {
            return Some(Value::Error("#ERROR!"));
        }
        if sheets_flatten {
            let mut output = Vec::new();
            let mut formats = BTreeMap::new();
            for arg in args {
                let value = self.eval(arg, pos, depth + 1, true)?;
                let (rows, source_formats) = match value {
                    Value::Matrix(rows, formats) => (rows, formats),
                    value => (self.matrix(value, depth + 1)?, BTreeMap::new()),
                };
                let width = rows.first().map_or(0, Vec::len);
                let count = rows.len().checked_mul(width)?;
                self.work = self.work.checked_sub(
                    count
                        .checked_mul(
                            std::mem::size_of::<Value>() + std::mem::size_of::<Vec<Value>>(),
                        )?
                        .checked_add(source_formats.len().checked_mul(96)?)?,
                )?;
                for ((r, c), format) in source_formats {
                    formats.insert(
                        (
                            output
                                .len()
                                .checked_add(r.checked_mul(width)?)?
                                .checked_add(c)?,
                            0,
                        ),
                        format,
                    );
                }
                for value in rows.into_iter().flatten() {
                    self.tick(depth)?;
                    output.push(vec![value]);
                }
            }
            return Some(Value::Matrix(output, formats));
        }
        if stack {
            let mut arrays = Vec::new();
            let mut formats = BTreeMap::new();
            let (mut height, mut width) = (0usize, 0usize);
            for arg in args {
                let value = self.eval(arg, pos, depth + 1, true)?;
                if let Value::Error(e) | Value::LiteralError(e) = value {
                    return Some(Value::Error(e));
                }
                let (rows, source_formats) = match value {
                    Value::Matrix(rows, formats) => (rows, formats),
                    value => (self.matrix(value, depth + 1)?, BTreeMap::new()),
                };
                let h = rows.len();
                let w = rows.first().map_or(0, Vec::len);
                let (top, left) = if name == "HSTACK" {
                    (0, width)
                } else {
                    (height, 0)
                };
                for ((row, column), format) in source_formats {
                    self.work = self.work.checked_sub(96)?;
                    formats.insert((top.checked_add(row)?, left.checked_add(column)?), format);
                }
                if name == "HSTACK" {
                    height = height.max(h);
                    width = width.checked_add(w)?;
                } else {
                    height = height.checked_add(h)?;
                    width = width.max(w);
                }
                self.work = self
                    .work
                    .checked_sub(std::mem::size_of::<Vec<Vec<Value>>>())?;
                arrays.push(rows);
            }
            self.work = self.work.checked_sub(
                height
                    .checked_mul(width)?
                    .checked_mul(std::mem::size_of::<Value>())?
                    .checked_add(height.checked_mul(std::mem::size_of::<Vec<Value>>())?)?,
            )?;
            let mut output = Vec::with_capacity(height);
            if name == "HSTACK" {
                output.resize_with(height, || Vec::with_capacity(width));
                for rows in arrays {
                    let columns = rows.first().map_or(0, Vec::len);
                    let mut rows = rows.into_iter();
                    for row in &mut output {
                        self.tick(depth)?;
                        if let Some(mut values) = rows.next() {
                            row.append(&mut values);
                        } else {
                            row.extend(std::iter::repeat_n(Value::Error("#N/A"), columns));
                        }
                    }
                }
            } else {
                for mut row in arrays.into_iter().flatten() {
                    self.tick(depth)?;
                    row.resize(width, Value::Error("#N/A"));
                    output.push(row);
                }
            }
            return Some(Value::Matrix(output, formats));
        }
        let mut source = self.eval(&args[0], pos, depth + 1, true)?.into_range();
        let source_format = self.result_format.take();
        match &source {
            Value::Error(e) | Value::LiteralError(e) => return Some(Value::Error(e)),
            Value::InvalidReference | Value::InvalidRange(..) => {
                return Some(Value::Error("#REF!"));
            }
            Value::Set(_) => return Some(Value::Error("#VALUE!")),
            Value::Range(a, b) if a.0 != b.0 => return Some(Value::Error("#VALUE!")),
            _ => {}
        }
        let (height, width) = lookup::dimensions(&source);
        if height == 0 || width == 0 {
            return Some(Value::Error("#CALC!"));
        }
        let mut source_formats = match &mut source {
            Value::Matrix(_, formats) => std::mem::take(formats),
            _ => BTreeMap::new(),
        };
        if slice {
            let mut ranges = [0..height, 0..width];
            let mut counts = [0.; 2];
            let mut dimensions = [Value::Blank, Value::Blank];
            if constrain {
                // Univer validates both size shapes/errors before converting
                // numeric text. Reject ranges before reading their cells.
                for (slot, arg) in dimensions.iter_mut().zip(&args[1..]) {
                    let value = self.eval(arg, pos, depth + 1, true)?;
                    if lookup::dimensions(&value) != (1, 1)
                        || matches!(&value, Value::Range(a, b) if a.0 != b.0)
                    {
                        return Some(Value::Error("#VALUE!"));
                    }
                    let value = self.scalar(value, pos, depth + 1)?;
                    if let Value::Error(e) | Value::LiteralError(e) = value {
                        return Some(Value::Error(e));
                    }
                    *slot = value;
                }
            }
            for (axis, arg) in args[1..].iter().enumerate() {
                let mut value = if constrain {
                    std::mem::replace(&mut dimensions[axis], Value::Blank)
                } else {
                    let value = self.eval(arg, pos, depth + 1, true)?;
                    self.scalar(value, pos, depth + 1)?
                };
                if constrain && matches!(&value, Value::Text(_) | Value::UninternedText(_)) {
                    value = super::number_text::calculate(
                        "VALUE",
                        &[&value],
                        self.book.date1904,
                        false,
                        false,
                        &mut self.work,
                    )?;
                }
                if let Value::Error(e) | Value::LiteralError(e) = value {
                    return Some(Value::Error(e));
                }
                let Some(n) = value.numeric().filter(|n| n.is_finite()) else {
                    return Some(Value::Error("#VALUE!"));
                };
                let n = if constrain { n.floor() } else { n.trunc() };
                counts[axis] = n;
                let size = if axis == 0 { height } else { width };
                let count = (n.abs() as usize).min(size);
                ranges[axis] = match (name, n >= 0.) {
                    ("TAKE", true) => 0..count,
                    ("TAKE", false) => size - count..size,
                    ("ARRAY_CONSTRAIN", _) => 0..count,
                    (_, true) => count..size,
                    (_, false) => 0..size - count,
                };
            }
            if constrain {
                if counts.iter().any(|n| *n < 0.) {
                    return Some(Value::Error("#NUM!"));
                }
                if counts.contains(&0.) {
                    return Some(Value::Error("#REF!"));
                }
            }
            let [rr, cc] = ranges;
            if rr.is_empty() || cc.is_empty() {
                return Some(Value::Error("#CALC!"));
            }
            if let Value::Range(a, b) = source {
                let r = a.1.min(b.1);
                let c = a.2.min(b.2);
                if constrain && rr.len() == 1 && cc.len() == 1 {
                    let coord = (a.0, r + rr.start, c + cc.start);
                    let value = self.scalar(Value::Single(coord), pos, depth + 1)?;
                    if self.result_format.is_none() {
                        self.result_format =
                            self.spill_formats
                                .get(&coord)
                                .map(|(pattern, kind)| super::Format {
                                    pattern: super::FormatPattern::Shared(pattern.clone()),
                                    kind: *kind,
                                });
                    }
                    return Some(value);
                }
                return Some(Value::Matrix(
                    self.matrix(
                        Value::Range(
                            (a.0, r + rr.start, c + cc.start),
                            (a.0, r + rr.end - 1, c + cc.end - 1),
                        ),
                        depth + 1,
                    )?,
                    Default::default(),
                ));
            }
            self.work = self.work.checked_sub(
                rr.len()
                    .checked_mul(cc.len())?
                    .checked_mul(std::mem::size_of::<Value>())?,
            )?;
            let mut data = self.matrix(source, depth + 1)?;
            if constrain && rr.len() == 1 && cc.len() == 1 {
                self.result_format = source_formats
                    .remove(&(rr.start, cc.start))
                    .map(|(pattern, kind)| super::Format {
                        pattern: super::FormatPattern::Shared(pattern),
                        kind,
                    })
                    .or(source_format);
                return Some(std::mem::replace(
                    &mut data[rr.start][cc.start],
                    Value::Blank,
                ));
            }
            self.work = self
                .work
                .checked_sub(source_formats.len().checked_mul(96)?)?;
            let formats = source_formats
                .into_iter()
                .filter_map(|((r, c), format)| {
                    (rr.contains(&r) && cc.contains(&c))
                        .then(|| ((r - rr.start, c - cc.start), format))
                })
                .collect();
            let output = data
                .into_iter()
                .skip(rr.start)
                .take(rr.len())
                .map(|row| row.into_iter().skip(cc.start).take(cc.len()).collect())
                .collect();
            return Some(Value::Matrix(output, formats));
        }
        if flatten {
            let (mut ignore, mut by_column) = (0u8, false);
            for (i, arg) in args.iter().enumerate().skip(1) {
                let value = self.eval(arg, pos, depth + 1, true)?;
                let value = self.scalar(value, pos, depth + 1)?;
                if let Value::Error(e) | Value::LiteralError(e) = value {
                    return Some(Value::Error(e));
                }
                if i == 1 {
                    let Some(n) = value
                        .numeric()
                        .filter(|n| n.is_finite())
                        .map(f64::trunc)
                        .filter(|n| (0. ..=3.).contains(n))
                    else {
                        return Some(Value::Error("#VALUE!"));
                    };
                    ignore = n as u8;
                } else {
                    let Some(b) = lookup::boolean(&value) else {
                        return Some(Value::Error("#VALUE!"));
                    };
                    by_column = b;
                }
            }
            let mut flat = Vec::new();
            if ignore & 1 != 0
                && let Value::Range(a, b) = source
            {
                self.read_spill_range(a, b)?;
                let start = (a.0, a.1.min(b.1), a.2.min(b.2));
                let end = (a.0, a.1.max(b.1), a.2.max(b.2));
                let mut positions = std::collections::BTreeSet::new();
                for &coord in self
                    .values
                    .range(start..=end)
                    .map(|(p, _)| p)
                    .chain(self.expressions.range(start..=end).map(|(p, _)| p))
                {
                    self.work = self.work.checked_sub(64)?;
                    if (start.2..=end.2).contains(&coord.2) {
                        positions.insert(coord);
                    }
                }
                let mut positions: Vec<_> = positions.into_iter().collect();
                if by_column {
                    self.work = self.work.checked_sub(
                        positions
                            .len()
                            .checked_mul(positions.len().max(1).ilog2() as usize + 1)?,
                    )?;
                    positions.sort_unstable_by_key(|p| (p.2, p.1));
                }
                for coord in positions {
                    if !self.expressions.contains_key(&coord)
                        && matches!(self.values.get(&coord), Some(Value::Empty | Value::Blank))
                    {
                        continue;
                    }
                    self.work = self.work.checked_sub(std::mem::size_of::<Value>())?;
                    flat.push(self.cell(coord, depth + 1)?);
                }
            } else {
                let mut data = self.matrix(source, depth + 1)?;
                if by_column {
                    data = self.transpose(data, depth + 1)?;
                }
                self.work = self.work.checked_sub(
                    height
                        .checked_mul(width)?
                        .checked_mul(std::mem::size_of::<Value>())?,
                )?;
                flat.extend(data.into_iter().flatten());
            }
            self.work = self
                .work
                .checked_sub(source_formats.len().checked_mul(96)?)?;
            let mut formats = BTreeMap::new();
            let (mut index, mut retained) = (0, 0);
            flat.retain(|value| {
                let keep = !(ignore & 1 != 0 && matches!(value, Value::Blank | Value::Empty)
                    || ignore & 2 != 0
                        && matches!(value, Value::Error(_) | Value::LiteralError(_)));
                if keep {
                    let position = if by_column {
                        (index % height, index / height)
                    } else {
                        (index / width, index % width)
                    };
                    if let Some(format) = source_formats.remove(&position) {
                        formats.insert(
                            if name == "TOROW" {
                                (0, retained)
                            } else {
                                (retained, 0)
                            },
                            format,
                        );
                    }
                    retained += 1;
                }
                index += 1;
                keep
            });
            if flat.is_empty() {
                return Some(Value::Error("#CALC!"));
            }
            return Some(Value::Matrix(
                if name == "TOROW" {
                    vec![flat]
                } else {
                    self.work = self
                        .work
                        .checked_sub(flat.len().checked_mul(std::mem::size_of::<Vec<Value>>())?)?;
                    flat.into_iter().map(|value| vec![value]).collect()
                },
                formats,
            ));
        }
        // CHOOSECOLS/CHOOSEROWS accept repeated and negative indexes. Borrow only
        // selected cells from reference arguments instead of reading the whole range.
        let columns = name == "CHOOSECOLS";
        let size = if columns { width } else { height };
        let mut indices = Vec::new();
        for arg in &args[1..] {
            let value = self.eval(arg, pos, depth + 1, true)?;
            for value in self.matrix(value, depth + 1)?.into_iter().flatten() {
                self.tick(depth)?;
                if let Value::Error(e) | Value::LiteralError(e) = value {
                    return Some(Value::Error(e));
                }
                let Some(n) = value.numeric().filter(|n| n.is_finite()).map(f64::trunc) else {
                    return Some(Value::Error("#VALUE!"));
                };
                if n == 0. || n.abs() > size as f64 {
                    return Some(Value::Error("#VALUE!"));
                }
                self.work = self.work.checked_sub(std::mem::size_of::<usize>())?;
                indices.push(if n > 0. {
                    n as usize - 1
                } else {
                    size - (-n) as usize
                });
            }
        }
        let rows = if columns { height } else { indices.len() };
        let cols = if columns { indices.len() } else { width };
        self.work = self.work.checked_sub(
            rows.checked_mul(cols)?
                .checked_mul(std::mem::size_of::<Value>())?
                .checked_add(rows.checked_mul(std::mem::size_of::<Vec<Value>>())?)?,
        )?;
        let (reference, data) = if let Value::Range(a, b) = source {
            (Some((a.0, a.1.min(b.1), a.2.min(b.2))), Vec::new())
        } else {
            (None, self.matrix(source, depth + 1)?)
        };
        let mut output = Vec::with_capacity(rows);
        let mut formats = BTreeMap::new();
        for r in 0..rows {
            let mut row = Vec::with_capacity(cols);
            for c in 0..cols {
                let output_position = (r, c);
                let (r, c) = if columns {
                    (r, indices[c])
                } else {
                    (indices[r], c)
                };
                let value = if let Some((sheet, top, left)) = reference {
                    self.cell((sheet, top + r, left + c), depth + 1)?
                } else {
                    self.tick(depth)?;
                    self.charge_value(&data[r][c])?;
                    data[r][c].clone()
                };
                if let Some(format) = source_formats.get(&(r, c)) {
                    self.work = self.work.checked_sub(96)?;
                    formats.insert(output_position, format.clone());
                }
                row.push(value);
            }
            output.push(row);
        }
        Some(Value::Matrix(output, formats))
    }
}
