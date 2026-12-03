use super::{Calculation, Coord, Expr, Value, parse};
use crate::commands::spreadsheet::{coordinate, model::Workbook, xml_attribute as attr};
use crate::commands::structured::{xlsx_idx_to_col_ref, xml};
use std::fmt::Write;

pub(in crate::commands::spreadsheet) fn import(node: &xml::Element) -> Option<String> {
    let flag = |name| matches!(attr(node, name), Some("1" | "true"));
    let input = |name, deleted| {
        if flag(deleted) {
            return Some("#REF!".to_owned());
        }
        let (r, c) = coordinate(attr(node, name)?)?;
        Some(format!("{}{}", xlsx_idx_to_col_ref(c), r + 1))
    };
    let first = input("r1", "del1")?;
    let (row, column) = if flag("dt2D") {
        (first, input("r2", "del2")?)
    } else if flag("dtr") {
        (first, String::new())
    } else {
        (String::new(), first)
    };
    Some(format!("TABLE({row},{column})"))
}

pub(in crate::commands::spreadsheet) fn export(
    source: &str,
    position: Coord,
    book: &Workbook,
    sheets: &[String],
    work: &mut usize,
) -> Option<Option<String>> {
    *work = work.checked_sub(source.len().checked_mul(32)?.checked_add(256)?)?;
    let Some(expression) = parse(
        source,
        sheets,
        book,
        (position.0, position.1 as i64, position.2 as i64),
        Some(position.0),
        false,
        None,
        *work,
        true,
        false,
    )
    .ok()
    .flatten() else {
        return Some(None);
    };
    let mut expression = &expression;
    while let Expr::Group(child) = expression {
        expression = child;
    }
    let Expr::Call(name, args) = expression else {
        return Some(None);
    };
    if !matches!(name.as_str(), "TABLE" | "MULTIPLE.OPERATIONS") {
        return Some(None);
    }
    if args.len() != 2 || position.1 == 0 || position.2 == 0 {
        return None;
    }
    let mut calc = Calculation::new(book, sheets, vec![(1_048_576, 16_384); sheets.len()], *work);
    let mut inputs = Vec::new();
    for arg in args {
        let value = calc.eval(arg, position, 0, true)?;
        inputs.push(match value {
            Value::Omitted | Value::Blank | Value::Empty => None,
            // XLSX data-table input attributes contain local cell addresses.
            // Dropping a foreign worksheet would change the scenario input.
            Value::Single((sheet, r, c)) if sheet == position.0 => {
                Some((format!("{}{}", xlsx_idx_to_col_ref(c), r + 1), false))
            }
            Value::InvalidReference | Value::Error("#REF!") | Value::LiteralError("#REF!") => {
                Some((String::new(), true))
            }
            _ => return None,
        });
    }
    *work = calc.work;
    let first = inputs[0].as_ref().or(inputs[1].as_ref())?;
    let second = inputs[0].as_ref().and(inputs[1].as_ref());
    let mut attributes = format!(
        "t=\"dataTable\" dt2D=\"{}\" dtr=\"{}\"",
        u8::from(second.is_some()),
        u8::from(inputs[0].is_some() && second.is_none())
    );
    for (index, input) in [Some(first), second].into_iter().enumerate() {
        if let Some((address, deleted)) = input {
            if *deleted {
                write!(attributes, " del{}=\"1\"", index + 1).ok()?;
            } else {
                write!(attributes, " r{}=\"{address}\"", index + 1).ok()?;
            }
        }
    }
    Some(Some(attributes))
}

impl Calculation<'_> {
    pub(super) fn data_table(&mut self, args: &[Expr], pos: Coord, depth: usize) -> Option<Value> {
        let Some(&(height, width)) = self.array_sizes.get(&pos) else {
            return Some(Value::Error("#REF!"));
        };
        if args.len() != 2 || pos.1 == 0 || pos.2 == 0 || !self.table_inputs.is_empty() {
            return Some(Value::Error("#REF!"));
        }
        let mut inputs = [None; 2];
        for (slot, arg) in inputs.iter_mut().zip(args) {
            match self.eval(arg, pos, depth + 1, true)? {
                Value::Single(input) if input.0 == pos.0 => *slot = Some(input),
                Value::Omitted | Value::Blank | Value::Empty => {}
                _ => return Some(Value::Error("#REF!")),
            }
        }
        if inputs == [None; 2] {
            return Some(Value::Error("#REF!"));
        }
        self.work = self.work.checked_sub(
            height
                .checked_mul(width)?
                .checked_mul(std::mem::size_of::<Value>() + 32)?,
        )?;
        let mut rows = Vec::with_capacity(height);
        for r in pos.1..pos.1 + height {
            let mut row = Vec::with_capacity(width);
            for c in pos.2..pos.2 + width {
                self.tick(depth)?;
                let mut replacements = Vec::new();
                if let Some(input) = inputs[0] {
                    replacements.push((input, self.cell((pos.0, pos.1 - 1, c), depth + 1)?));
                }
                if let Some(input) = inputs[1] {
                    replacements.push((input, self.cell((pos.0, r, pos.2 - 1), depth + 1)?));
                }
                let result = (
                    pos.0,
                    if inputs[1].is_some() { pos.1 - 1 } else { r },
                    if inputs[0].is_some() { pos.2 - 1 } else { c },
                );
                // Scenario results have their own cache. Never publish substituted
                // inputs or intermediate formula values into the ordinary workbook.
                let matrices = std::mem::take(&mut self.matrices);
                let results = std::mem::take(&mut self.results);
                self.table_inputs = replacements;
                let value = self.cell(result, depth + 1);
                self.table_inputs.clear();
                self.matrices = matrices;
                self.results = results;
                row.push(value?);
            }
            rows.push(row);
        }
        Some(Value::Matrix(rows, Default::default()))
    }

    pub(super) fn scenario_cell(&mut self, coord: Coord, depth: usize) -> Option<Value> {
        if let Some((_, value)) = self
            .table_inputs
            .iter()
            .rev()
            .find(|(input, _)| *input == coord)
        {
            let value = value.clone();
            self.charge_value(&value)?;
            return Some(value);
        }
        if let Some(value) = self.results.get(&coord) {
            let value = value.clone();
            self.charge_value(&value)?;
            return Some(value);
        }
        if !self.visiting.insert(coord) {
            return Some(Value::Error("#CIRC!"));
        }
        let value = if let Some(expression) = self.expressions.remove(&coord) {
            let array = std::mem::replace(
                &mut self.array,
                self.dynamic.is_some() && !self.legacy_formulas.contains(&coord),
            );
            let origin = self.name_origin.take();
            let names = std::mem::take(&mut self.visiting_names);
            let locals = std::mem::take(&mut self.locals);
            let value = self.eval(&expression, coord, depth + 1, true);
            self.name_origin = origin;
            self.visiting_names = names;
            self.locals = locals;
            self.array = array;
            self.expressions.insert(coord, expression);
            value.and_then(|value| self.scalar(value, coord, depth + 1))
        } else {
            let value = self.values.get(&coord).cloned().unwrap_or(Value::Blank);
            self.charge_value(&value)?;
            Some(value)
        };
        self.visiting.remove(&coord);
        if let Some(value) = &value {
            self.charge_value(value)?;
            self.work = self.work.checked_sub(128)?;
            self.results.insert(coord, value.clone());
        }
        value
    }
}
