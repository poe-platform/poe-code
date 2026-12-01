//! Google Sheets SPARKLINE: evaluate data and options without drawing or I/O.
//! https://support.google.com/docs/answer/3093289
use super::{Calculation, Coord, Expr, Value};
use std::{collections::BTreeMap, sync::Arc};
#[path = "formula_sparkline_render.rs"]
mod render;

/// A calculated in-cell chart. This is derived data, never authored worksheet
/// metadata. References, conditionals and array results share its allocation.
#[derive(Clone, Debug, PartialEq)]
pub struct FormulaSparkline {
    pub kind: SparklineKind,
    /// Explicit X/Y pairs for line charts; consecutive X positions otherwise.
    pub points: Vec<[f64; 2]>,
    /// Canonical option names and values. Colors are resolved to RGB hex.
    pub options: BTreeMap<String, SparklineOption>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SparklineKind {
    Line,
    Column,
    WinLoss,
    Bar,
}
#[derive(Clone, Debug, PartialEq)]
pub enum SparklineOption {
    Number(f64),
    Bool(bool),
    Text(String),
}

impl super::super::Spreadsheet {
    /// Graphical formula result at an authored or spilled cell, after calculation.
    pub fn formula_sparkline(
        &self,
        sheet: usize,
        row: usize,
        column: usize,
    ) -> Option<&FormulaSparkline> {
        self.spills
            .sparklines
            .get(&(sheet, row, column))
            .map(Arc::as_ref)
    }
}

impl Calculation<'_> {
    pub(super) fn sparkline(&mut self, args: &[Expr], pos: Coord, depth: usize) -> Option<Value> {
        if !(1..=2).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let data = self.eval(&args[0], pos, depth + 1, true)?;
        let data = self.matrix(data, depth + 1)?;
        let options = if let Some(arg) = args.get(1) {
            let value = self.eval(arg, pos, depth + 1, true)?;
            self.matrix(value, depth + 1)?
        } else {
            Vec::new()
        };
        let result = parse(&data, &options, &mut self.work)?;
        Some(match result {
            Ok(chart) => Value::Sparkline(Arc::new(chart)),
            Err(error) => Value::Error(error),
        })
    }
}
fn color(value: &str) -> Option<String> {
    let name = value.trim().to_ascii_lowercase();
    let [r, g, b, _] = if name.starts_with('#') && matches!(name.len(), 4 | 7) {
        terminal_png_rust::color::parse_color(&name).ok()?
    } else {
        terminal_png_rust::color::css_named_color(&name)?
    };
    Some(format!("#{r:02X}{g:02X}{b:02X}"))
}
fn parse(
    data: &[Vec<Value>],
    options: &[Vec<Value>],
    work: &mut usize,
) -> Option<Result<FormulaSparkline, &'static str>> {
    let count = data
        .iter()
        .map(Vec::len)
        .try_fold(0usize, usize::checked_add)?;
    *work = work.checked_sub(
        count
            .checked_mul(32)?
            .checked_add(options.len().checked_mul(256)?)?,
    )?;
    // Preserve input errors, including errors in option cells, without treating
    // them as nonnumeric values or allowing an unknown option to hide them.
    for row in data.iter().chain(options) {
        for value in row {
            if let Value::Error(error) | Value::LiteralError(error) = value {
                return Some(Err(error));
            }
        }
    }
    let mut settings = BTreeMap::new();
    for row in options {
        let [key, value] = row.as_slice() else {
            return Some(Err("#VALUE!"));
        };
        // Joined Sheets ranges materialize unused option cells as zeroes.
        // Only skip an empty pair; named options still validate zero values.
        let empty = |v: &Value| {
            matches!(
                v,
                Value::Blank | Value::Empty | Value::Omitted | Value::Number(0.)
            ) || matches!(v,Value::Text(s)|Value::UninternedText(s) if s.is_empty())
        };
        if empty(key) && empty(value) {
            continue;
        }
        let (Value::Text(key) | Value::UninternedText(key)) = key else {
            return Some(Err("#VALUE!"));
        };
        *work = work.checked_sub(key.len())?;
        let key = key.to_ascii_lowercase();
        let value = match key.as_str() {
            "color" | "color1" | "color2" | "lowcolor" | "highcolor" | "firstcolor"
            | "lastcolor" | "negcolor" | "axiscolor" => {
                let (Value::Text(s) | Value::UninternedText(s)) = value else {
                    return Some(Err("#VALUE!"));
                };
                *work = work.checked_sub(s.len())?;
                let Some(color) = color(s) else {
                    return Some(Err("#VALUE!"));
                };
                SparklineOption::Text(color)
            }
            "charttype" | "empty" | "nan" => {
                let (Value::Text(s) | Value::UninternedText(s)) = value else {
                    return Some(Err("#VALUE!"));
                };
                *work = work.checked_sub(s.len())?;
                let s = s.to_ascii_lowercase();
                let valid = match key.as_str() {
                    "charttype" => matches!(s.as_str(), "line" | "bar" | "column" | "winloss"),
                    "empty" => matches!(s.as_str(), "zero" | "ignore"),
                    _ => matches!(s.as_str(), "convert" | "ignore"),
                };
                if !valid {
                    return Some(Err("#VALUE!"));
                }
                SparklineOption::Text(s)
            }
            "rtl" | "axis" => {
                let value = match value {
                    Value::Bool(b) => *b,
                    Value::Number(n) if n.is_finite() => *n != 0.,
                    Value::Text(s) | Value::UninternedText(s) if s.eq_ignore_ascii_case("true") => {
                        true
                    }
                    Value::Text(s) | Value::UninternedText(s)
                        if s.eq_ignore_ascii_case("false") =>
                    {
                        false
                    }
                    _ => return Some(Err("#VALUE!")),
                };
                SparklineOption::Bool(value)
            }
            "xmin" | "xmax" | "ymin" | "ymax" | "max" | "linewidth" => {
                let Some(n) = value.numeric().filter(|n| n.is_finite()) else {
                    return Some(Err("#VALUE!"));
                };
                if matches!(key.as_str(), "max" | "linewidth") && n <= 0. {
                    return Some(Err("#VALUE!"));
                }
                SparklineOption::Number(n)
            }
            // Sheets permits option tables shared across chart types.
            _ => continue,
        };
        settings.insert(key, value);
    }
    let text = |key: &str| match settings.get(key) {
        Some(SparklineOption::Text(s)) => s.as_str(),
        _ => "",
    };
    let kind = match text("charttype") {
        "bar" => SparklineKind::Bar,
        "column" => SparklineKind::Column,
        "winloss" => SparklineKind::WinLoss,
        _ => SparklineKind::Line,
    };
    for (low, high) in [("xmin", "xmax"), ("ymin", "ymax")] {
        if let (Some(SparklineOption::Number(a)), Some(SparklineOption::Number(b))) =
            (settings.get(low), settings.get(high))
            && a > b
        {
            return Some(Err("#VALUE!"));
        }
    }
    let number = |value: &Value| -> Option<f64> {
        match value {
            Value::Number(n) if n.is_finite() => Some(*n),
            Value::Blank | Value::Empty | Value::Omitted => {
                if text("empty") == "ignore" {
                    None
                } else {
                    Some(0.)
                }
            }
            _ => {
                if text("nan") == "convert" {
                    Some(0.)
                } else {
                    None
                }
            }
        }
    };
    let width = data.first().map_or(0, Vec::len);
    let xy = kind == SparklineKind::Line && data.len() > 1 && width == 2;
    if data.len() > 1 && width > 1 && !xy {
        return Some(Err("#N/A"));
    }
    // Empty-cell substitution fills gaps in an existing series. A completely
    // empty source has no series, while authored numeric zeroes remain data.
    if data
        .iter()
        .flatten()
        .all(|value| matches!(value, Value::Blank | Value::Empty | Value::Omitted))
    {
        return Some(Err("#N/A"));
    }
    let mut points = Vec::new();
    if xy {
        for row in data {
            let [x, y] = row.as_slice() else {
                return Some(Err("#VALUE!"));
            };
            if let (Some(x), Some(y)) = (number(x), number(y)) {
                points.push([x, y]);
            }
        }
    } else {
        for value in data.iter().flatten() {
            if let Some(y) = number(value) {
                points.push([points.len() as f64, y]);
            }
        }
    }
    if points.is_empty() || kind == SparklineKind::Line && points.len() < 2 {
        return Some(Err("#N/A"));
    }
    Some(Ok(FormulaSparkline {
        kind,
        points,
        options: settings,
    }))
}
