//! Calculated-field names are separate from worksheet names and references.
//! LibreOffice abf91474804c ScCompiler::ParseDPFieldName and
//! ScDPDataMember::ReplaceTokenMeasuresWithValues (MPL-2.0, LICENSE.LibreOffice).
use super::{Expr, Parser, Value};
use crate::commands::spreadsheet::case_fold::sheet_key;
use std::collections::{BTreeMap, BTreeSet};

pub(in crate::commands::spreadsheet) struct Compiled {
    pub expression: Expr,
    pub fields: BTreeSet<usize>,
    pub tokens: Vec<(usize, usize, Option<usize>)>,
}

pub(super) struct Bindings<'a> {
    pub names: &'a BTreeMap<String, Option<usize>>,
    pub positions: Option<&'a BTreeMap<String, usize>>,
}

impl<'a, S: Iterator<Item = &'a str> + Clone> Parser<'a, S> {
    pub(super) fn pivot_position(&mut self) -> Option<Expr> {
        let end = self.source.find(']')? + 1;
        let token = &self.source[..end];
        super::pivot_items::position(token).ok()?;
        let binding = self.pivot_fields?.positions?.get(token).copied();
        if let Some(tokens) = &mut self.name_tokens {
            tokens.push((self.source.len(), end, binding));
        }
        self.source = &self.source[end..];
        Some(Expr::PivotField(binding))
    }

    pub(super) fn pivot_reference(&mut self, name: &str, length: usize) -> Expr {
        let decoded = name
            .strip_prefix('\'')
            .and_then(|s| s.strip_suffix('\''))
            .map(|s| s.replace("''", "'"));
        let name = decoded.as_deref().unwrap_or(name);
        let field = self
            .pivot_fields
            .and_then(|fields| fields.names.get(&sheet_key(name)));
        if let Some(tokens) = &mut self.name_tokens {
            tokens.push((self.source.len() + length, length, field.copied().flatten()));
        }
        field.map_or(Expr::Value(Value::Error("#NAME?")), |field| {
            Expr::PivotField(*field)
        })
    }
}

pub(in crate::commands::spreadsheet) fn compile(
    formula: &str,
    fields: &BTreeMap<String, Option<usize>>,
    positions: Option<&BTreeMap<String, usize>>,
    work: &mut usize,
) -> Result<Compiled, String> {
    *work = work
        .checked_sub(formula.len().saturating_mul(4).saturating_add(256))
        .ok_or("Pivot formula exceeds limit")?;
    let length = formula.len();
    let source = formula
        .trim_start()
        .strip_prefix('=')
        .unwrap_or(formula.trim_start());
    let nodes = (*work / std::mem::size_of::<Expr>()).min(8192);
    let bindings = Bindings { names: fields, positions };
    let mut parser = Parser {
        source,
        nodes,
        limited: false,
        error: None,
        raw_tail: false,
        editor: true,
        excel_literals: true,
        arrays: 0,
        uninterned_arrays: false,
        sheets: std::iter::empty(),
        names: &[],
        tables: &[],
        bindings: None,
        operators: Vec::new(),
        name_stack: Vec::new(),
        locals: Vec::new(),
        lambda_depth: 0,
        pivot_fields: Some(&bindings),
        local_tokens: None,
        flatten_edits: None,
        name_tokens: Some(Vec::new()),
        export_names: None,
        position: (0, 0, 0),
        scope: None,
        odf: false,
        xlsx: true,
        csv: false,
        r1c1: false,
        sizes: &[],
    };
    let expression = parser.expression(0, 0, false);
    parser.space();
    *work = work
        .checked_sub((nodes - parser.nodes).saturating_mul(std::mem::size_of::<Expr>()))
        .ok_or("Pivot formula exceeds limit")?;
    if parser.limited {
        return Err("Pivot formula exceeds limit".into());
    }
    if !parser.source.is_empty() || parser.error.is_some() {
        return Err("Invalid calculated field formula".into());
    }
    let expression = expression.ok_or("Enter a calculated field formula")?;
    let mut pending = vec![&expression];
    let mut referenced = BTreeSet::new();
    while let Some(node) = pending.pop() {
        *work = work.checked_sub(64).ok_or("Pivot formula exceeds limit")?;
        match node {
            Expr::PivotField(Some(field)) => {
                referenced.insert(*field);
            }
            Expr::Group(child) | Expr::Unary(_, child) => pending.push(child),
            Expr::Binary(":" | "!" | "~" | "~;", ..) => {
                return Err("Pivot formulas cannot use worksheet reference operators".into());
            }
            Expr::Binary(_, a, b) => {
                pending.push(a);
                pending.push(b);
            }
            Expr::Call(name, args) => {
                if matches!(
                    name.as_str(),
                    "INDIRECT" | "OFFSET" | "CELL" | "GETPIVOTDATA"
                ) {
                    return Err("Calculated fields cannot reference worksheet cells".into());
                }
                pending.extend(args);
            }
            Expr::Lambda(_, body) => pending.push(body),
            Expr::Invoke(callee, args) => {
                pending.push(callee);
                pending.extend(args);
            }
            Expr::Ref(_)
            | Expr::Range(..)
            | Expr::External(..)
            | Expr::Name(_)
            | Expr::MatrixCell(..)
            | Expr::Value(Value::Matrix(..)) => {
                return Err("Calculated fields cannot reference worksheet cells or arrays".into());
            }
            _ => {}
        }
    }
    let mut tokens = parser.name_tokens.unwrap_or_default();
    for (start, _, _) in &mut tokens {
        *start = length - *start;
    }
    tokens.sort_unstable();
    Ok(Compiled {
        expression,
        fields: referenced,
        tokens,
    })
}

impl super::Calculation<'_> {
    // Resolve hidden SUM dependencies before evaluating each formula. The same
    // per-cell cache serves all visible calculated measures and relative totals.
    pub(super) fn pivot_calculated_value(
        &mut self,
        expressions: &BTreeMap<usize, Compiled>,
        groups: &BTreeMap<usize, super::super::pivot_grouping::ResolvedGroup>,
        values: &mut BTreeMap<usize, Value>,
        rows: &[usize],
        source: (usize, usize, usize),
        field: usize,
        pos: super::Coord,
        depth: usize,
    ) -> Option<Value> {
        let mut pending = vec![(field, false)];
        let mut active = BTreeSet::new();
        while let Some((field, ready)) = pending.pop() {
            self.work = self.work.checked_sub(128)?;
            if values.contains_key(&field) {
                continue;
            }
            let value = if let Some(compiled) = expressions.get(&field) {
                if !ready {
                    if !active.insert(field) {
                        values.insert(field, Value::Error("#REF!"));
                        continue;
                    }
                    self.work = self
                        .work
                        .checked_sub(compiled.fields.len().checked_mul(32)?)?;
                    pending.push((field, true));
                    pending.extend(compiled.fields.iter().rev().map(|&field| (field, false)));
                    continue;
                }
                let previous = std::mem::replace(&mut self.pivot_values, std::mem::take(values));
                let locals = std::mem::take(&mut self.locals);
                let array = std::mem::replace(&mut self.array, false);
                let value = self.eval(&compiled.expression, pos, depth + 1, false);
                self.array = array;
                self.locals = locals;
                *values = std::mem::replace(&mut self.pivot_values, previous);
                active.remove(&field);
                match value? {
                    value @ (Value::Number(_) | Value::Error(_) | Value::LiteralError(_)) => value,
                    Value::Bool(b) => Value::Number(f64::from(b)),
                    Value::Blank | Value::Empty => Value::Number(0.),
                    _ => Value::Error("#VALUE!"),
                }
            } else if field < 16_384 && field <= source.2 - source.1 {
                self.pivot_aggregate(
                    rows,
                    (source.0, source.1 + field),
                    "SUM",
                    pos,
                    depth,
                    &Value::Number(0.),
                )?
            } else if groups.contains_key(&field) {
                Value::Number(0.)
            } else {
                Value::Error("#REF!")
            };
            self.charge_value(&value)?;
            values.insert(field, value);
        }
        let value = values.get(&field)?;
        self.charge_value(value)?;
        Some(value.clone())
    }
}
