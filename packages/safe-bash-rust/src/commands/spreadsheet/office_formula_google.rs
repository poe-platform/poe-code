// Google exports unsupported Excel functions as IFERROR(DUMMYFUNCTION(source),
// cached_value), and array children as the literal "COMPUTED_VALUE" marker.
// Recognize their AST, not text replacements inside quoted formula strings.
use super::{Expr, Value};
use crate::commands::spreadsheet::model::{Sheet, Workbook};

fn wrapped(expression: &Expr) -> Option<(&str, &Expr)> {
    let Expr::Call(name, args) = expression else {
        return None;
    };
    if name != "IFERROR" || args.len() != 2 {
        return None;
    }
    let Expr::Call(name, call) = &args[0] else {
        return None;
    };
    if !name.eq_ignore_ascii_case("__xludf.DUMMYFUNCTION") || call.len() != 1 {
        return None;
    }
    let Expr::Value(Value::Text(source) | Value::UninternedText(source)) = &call[0] else {
        return None;
    };
    Some((source, &args[1]))
}

fn literal(expression: &Expr) -> Option<Value> {
    match expression {
        Expr::Value(
            value @ (Value::Number(_)
            | Value::Bool(_)
            | Value::Text(_)
            | Value::UninternedText(_)
            | Value::LiteralError(_)),
        ) => Some(value.clone()),
        Expr::Unary(sign @ (b'+' | b'-'), value) => {
            let Expr::Value(Value::Number(value)) = value.as_ref() else {
                return None;
            };
            Some(Value::Number(if *sign == b'-' { -*value } else { *value }))
        }
        Expr::Call(name, args) if args.is_empty() && matches!(name.as_str(), "TRUE" | "FALSE") => {
            Some(Value::Bool(name == "TRUE"))
        }
        _ => None,
    }
}

pub(super) fn computed(expression: &Expr) -> Option<Value> {
    let (source, fallback) = wrapped(expression)?;
    (source == "\"COMPUTED_VALUE\"")
        .then(|| literal(fallback))
        .flatten()
}

fn source(source: &str, work: &mut usize) -> Option<Option<String>> {
    *work = work.checked_sub(source.len())?;
    if !source
        .as_bytes()
        .windows(21)
        .any(|s| s.eq_ignore_ascii_case(b"__xludf.DUMMYFUNCTION"))
    {
        return Some(None);
    }
    // A recognized wrapper needs only a few AST nodes, regardless of the
    // formula's length inside its string. More complex fallback expressions
    // remain ordinary formulas and are handled by the regular evaluator.
    let nodes = 16 * std::mem::size_of::<Expr>();
    let budget = source.len().checked_mul(3)?.checked_add(nodes)?;
    *work = work.checked_sub(budget)?;
    let parsed = super::parse(
        source,
        &[],
        &Workbook::default(),
        (0, 0, 0),
        None,
        false,
        None,
        nodes,
        true,
    )
    .unwrap_or(None);
    let Some(expression) = parsed else {
        return Some(None);
    };
    let Some((original, fallback)) = wrapped(&expression) else {
        return Some(None);
    };
    if original == "\"COMPUTED_VALUE\"" || original.is_empty() || literal(fallback).is_none() {
        return Some(None);
    }
    // Recovered text uses Sheets/editor spelling, including unqualified modern
    // functions and Boolean SORT directions. Normalize it before the strict
    // Excel parser materializes references and caches live results.
    Some(Some(
        super::super::formula_arguments::rewrite(
            original,
            super::super::formula_arguments::Syntax::Editor,
            &[],
            work,
        )?
        .into_owned(),
    ))
}

pub(in super::super) fn restore(
    sheets: &mut [Sheet<String>],
    book: &mut Workbook,
    work: &mut usize,
) -> Option<()> {
    for sheet in sheets {
        for cell in sheet.cells.values_mut() {
            let Some(formula) = cell.openformula.as_deref().or(cell.formula.as_deref()) else {
                continue;
            };
            if let Some(original) = source(formula, work)? {
                cell.formula = Some(original);
                cell.openformula = None;
                cell.formula_display = None;
                cell.value = None;
                cell.value_format = None;
                cell.legacy_formula = false;
            }
        }
        for group in &mut sheet.arrays {
            if let Some(original) = source(
                group.openformula.as_deref().unwrap_or(&group.expression),
                work,
            )? {
                group.expression = original;
                group.openformula = None;
                group.formula_display = None;
            }
        }
    }
    for name in &mut book.names {
        if let Some(original) = source(
            name.openformula.as_deref().unwrap_or(&name.expression),
            work,
        )? {
            name.expression = original;
            name.openformula = None;
        }
    }
    for table in &mut book.tables {
        for column in table.calculated_columns.values_mut() {
            if let Some(original) = source(&column.formula, work)? {
                column.formula = original;
            }
        }
    }
    Some(())
}
