use super::{Expr, Parser, Workbook};
use std::borrow::Cow;

// Share declaration analysis across all formula-bearing parts of an export.
// Caller-dependent and higher-order names still require a workbook-wide calling
// convention. Known value-returning lambdas can retain their public arity and
// definition; only references to them need the local callable factory adapter.
pub(in crate::commands::spreadsheet) struct Names<'a> {
    book: &'a Workbook,
    sheets: &'a [String],
    independent: Vec<bool>,
    callable: Vec<bool>,
}

impl<'a> Names<'a> {
    pub(in crate::commands::spreadsheet) fn new(
        book: &'a Workbook,
        sheets: &'a [String],
        work: &mut usize,
    ) -> Option<Self> {
        *work = work.checked_sub(book.names.len().checked_mul(64)?)?;
        let mut dependencies = Vec::with_capacity(book.names.len());
        let mut callable = Vec::with_capacity(book.names.len());
        let mut aliases = Vec::with_capacity(book.names.len());
        for (index, name) in book.names.iter().enumerate() {
            let source = name.compiled.as_ref().map(|c| c.expression.as_str())
                .or(name.openformula.as_deref()).unwrap_or(&name.expression);
            *work = work.checked_sub(source.len().checked_mul(book.names.len().checked_add(2)?)?)?;
            let expression = super::parse(source, sheets, book, name.position, name.sheet,
                false, Some(index), *work, true, false).ok()?;
            let mut root = expression.as_ref();
            while let Some(Expr::Group(child)) = root { root = Some(child); }
            let alias = if let Some(Expr::Name(index)) = root { Some(*index) } else { None };
            aliases.push(alias);
            let body = if let Some(Expr::Lambda(_, body)) = root { Some(body.as_ref()) } else { root };
            let function = matches!(root, Some(Expr::Lambda(..)));
            callable.push(function);
            let mut pending: Vec<_> = body.into_iter().map(|expr| (expr, false, true)).collect();
            let mut names = expression.as_ref().map(|_| Vec::new());
            while let Some((expr, array, result)) = pending.pop() {
                *work = work.checked_sub(std::mem::size_of::<Expr>() + 32)?;
                match expr {
                    Expr::Value(_) | Expr::Ref(_) | Expr::Range(..) | Expr::External(..) => {}
                    Expr::Name(index) => names.as_mut()?.push(*index),
                    // An unconstrained parameter can itself be a callable.
                    Expr::Local(_) if function && !result => {}
                    Expr::Group(child) => pending.push((child, array, result)),
                    Expr::Unary(op, child) => pending.push((child, array, result && !matches!(op, b'-' | b'%'))),
                    Expr::Binary(_, a, b) => pending.extend([(a.as_ref(), array, false), (b.as_ref(), array, false)]),
                    Expr::Call(name, args) if name == "ARRAYFORMULA" && args.len() == 1 =>
                        pending.push((&args[0], true, result)),
                    Expr::Call(name, args) if array && match name.as_str() {
                        "UMINUS" | "UPLUS" | "UNARY_PERCENT" => args.len() == 1,
                        "ADD" | "MINUS" | "DIVIDE" | "MULTIPLY" | "POW"
                        | "EQ" | "NE" | "GT" | "GTE" | "LT" | "LTE" => args.len() == 2,
                        "ISBETWEEN" => (3..=5).contains(&args.len()),
                        _ => false,
                    } => pending.extend(args.iter().map(|arg| (arg, array, result && name == "UPLUS"))),
                    // Aggregates return values, never callable parameters. Their
                    // inputs still need analysis: SUM(ADD(x,1)) inherits mode.
                    // ARRAYTOTEXT's optional format can broadcast a reference.
                    Expr::Call(name, args) if {
                        let name = name.strip_suffix(".XLSX").unwrap_or(name);
                        super::super::function_names::eta(name) == Some(name)
                            && (name != "ARRAYTOTEXT" || args.len() == 1)
                    } => pending.extend(args.iter().map(|arg| (arg, array, false))),
                    _ => { names = None; break; }
                }
            }
            dependencies.push(names);
        }
        let mut independent = vec![false; book.names.len()];
        loop {
            let mut changed = false;
            for (index, dependencies) in dependencies.iter().enumerate() {
                *work = work.checked_sub(1 + dependencies.as_ref().map_or(0, Vec::len))?;
                if !independent[index] && dependencies.as_ref().is_some_and(|names|
                    names.iter().all(|&i| independent.get(i) == Some(&true)
                        && (aliases[index].is_some() || !callable[i])))
                {
                    independent[index] = true;
                    if let Some(alias) = aliases[index] { callable[index] = callable[alias]; }
                    changed = true;
                }
            }
            if !changed { break; }
        }
        Some(Self { book, sheets, independent, callable })
    }
}

// Lower Sheets-only array and operator functions through the shared parser.
// Keep source spans so literals, scoped names and unrelated formulas stay intact.
pub(super) fn sheets_arrays<'a>(
    source: &'a str,
    work: &mut usize,
    named_expression: bool,
    names: Option<(&Names<'_>, Option<usize>)>,
) -> Option<Cow<'a, str>> {
    if ![
        "FLATTEN",
        "ARRAY_CONSTRAIN",
        "ARRAYFORMULA",
        "ADD",
        "MINUS",
        "DIVIDE",
        "MULTIPLY",
        "POW",
        "EQ",
        "NE",
        "GT",
        "GTE",
        "LT",
        "LTE",
        "UMINUS",
        "UPLUS",
        "UNARY_PERCENT",
        "ISBETWEEN",
    ]
    .iter()
    .any(|name| {
        source
            .as_bytes()
            .windows(name.len())
            .any(|s| s.eq_ignore_ascii_case(name.as_bytes()))
    }) {
        return Some(Cow::Borrowed(source));
    }
    let mut context = None;
    let (state, mut locals) = loop {
        let input = source.strip_prefix("msoxl:=").unwrap_or(source);
        let input = input.strip_prefix('=').unwrap_or(input);
        let nodes = (*work / std::mem::size_of::<Expr>()).min(8192);
        let mut parser = Parser {
            source: input,
            nodes,
            limited: false,
            error: None,
            raw_tail: false,
            editor: false,
            excel_literals: false,
            arrays: 0,
            uninterned_arrays: false,
            sheets: names.map_or(&[][..], |(n, _)| n.sheets).iter().map(String::as_str),
            names: names.map_or(&[], |(n, _)| &n.book.names),
            tables: names.map_or(&[], |(n, _)| &n.book.tables),
            bindings: None,
            operators: Vec::new(),
            name_stack: Vec::new(),
            locals: Vec::new(),
            lambda_depth: 0,
            pivot_fields: None,
            local_tokens: Some(Vec::new()),
            flatten_edits: Some(Edits {
                named_expression,
                independent_names: names.map_or(&[], |(n, _)| &n.independent),
                callable_names: names.map_or(&[], |(n, _)| &n.callable),
                context: context.clone(),
                ..Edits::default()
            }),
            name_tokens: None,
            export_names: None,
            position: (names.and_then(|(_, scope)| scope).unwrap_or(0), 0, 0),
            scope: names.and_then(|(_, scope)| scope),
            odf: false,
            xlsx: true,
            csv: false,
            r1c1: false,
            sizes: &[],
        };
        let parsed = parser.expression(0, 0, false).is_some();
        parser.space();
        *work =
            work.checked_sub((nodes - parser.nodes).checked_mul(std::mem::size_of::<Expr>())?)?;
        if parser.limited {
            return None;
        }
        // Leave invalid formulas intact rather than accidentally repairing them.
        if !parsed || parser.error.is_some() || !parser.source.is_empty() || parser.raw_tail {
            return Some(Cow::Borrowed(source));
        }
        let state = parser.flatten_edits?;
        if state.needs_context && context.is_none() && !named_expression {
            *work = work.checked_sub(source.len().checked_mul(4)?)?;
            let folded = super::super::case_fold::sheet_key(source);
            let mut suffix = 0;
            context = Some(loop {
                *work = work.checked_sub(folded.len().checked_add(32)?)?;
                let candidate = format!("_SC_{suffix}");
                suffix += 1;
                if !folded.contains(&candidate) {
                    break candidate;
                }
            });
            continue;
        }
        break (state, parser.local_tokens?);
    };
    if state.preserve {
        return Some(Cow::Borrowed(source));
    }
    let mut edits = state.changes;
    if edits.is_empty() {
        return Some(Cow::Borrowed(source));
    }
    // A local IF/INDEX/etc. must not capture a generated helper call. Rename
    // its original declaration and bound uses before inserting helper text.
    // Fresh names avoid every authored token, including Unicode case aliases.
    let mut aliases: Vec<(&str, String)> = Vec::new();
    let mut folded_source = None;
    let mut suffix = 0;
    locals.sort_unstable();
    locals.dedup();
    for (start, length, optional) in locals {
        let raw = &source[source.len() - start..source.len() - start + length];
        let bracketed = raw.strip_prefix('[').and_then(|s| s.strip_suffix(']'));
        let name = super::let_bindings::unprefixed(bracketed.unwrap_or(raw));
        if ![
            "IF",
            "INDEX",
            "N",
            "ROWS",
            "COLUMNS",
            "IFERROR",
            "ISERROR",
            "ISTEXT",
            "ISLOGICAL",
            "AND",
            "NOT",
            "ISREF",
            "TYPE",
            "INT",
            "VALUE",
            "MIN",
            "_xlfn.LAMBDA",
            "_xlfn.LET",
            "_xlfn.TAKE",
            "_xlfn.VSTACK",
            "_xlfn.HSTACK",
            "_xlfn.REDUCE",
            "_xlfn.TOCOL",
        ]
        .iter()
        .any(|helper| super::super::case_fold::same_name(name, helper))
        {
            continue;
        }
        let alias = if let Some((_, alias)) = aliases
            .iter()
            .find(|(original, _)| super::super::case_fold::same_name(name, original))
        {
            alias.clone()
        } else {
            if folded_source.is_none() {
                *work = work.checked_sub(source.len().checked_mul(4)?)?;
                folded_source = Some(super::super::case_fold::sheet_key(source));
            }
            let folded = folded_source.as_ref()?;
            let alias = loop {
                *work = work.checked_sub(folded.len().checked_add(32)?)?;
                let candidate = format!("_SX_{suffix}");
                suffix += 1;
                if !folded.contains(&candidate) {
                    break candidate;
                }
            };
            aliases.push((name, alias.clone()));
            alias
        };
        edits.push((
            start,
            length,
            if optional {
                format!("[{alias}]").into()
            } else {
                alias.into()
            },
        ));
    }
    for (start, _, _) in &mut edits {
        *start = source.len() - *start;
    }
    // Stable ordering keeps an omitted argument's opening before its closing.
    edits.sort_by_key(|&(start, length, _)| (start, length));
    let size = edits
        .iter()
        .try_fold(source.len(), |size, (_, length, text)| {
            size.checked_sub(*length)?.checked_add(text.len())
        })?;
    *work = work.checked_sub(size)?;
    let mut output = String::with_capacity(size);
    let mut copied = 0;
    for (start, length, text) in edits {
        output.push_str(&source[copied..start]);
        output.push_str(&text);
        copied = start + length;
    }
    output.push_str(&source[copied..]);
    Some(Cow::Owned(output))
}

// Arguments stay outside the generated lambda's scope, so its local names cannot
// capture authored names. Validate each size's shape/error before converting
// either numeric value. INDEX preserves scalar singleton results; TAKE preserves
// the rest of the array, including errors and blank positions.
pub(super) const CONSTRAIN: &str = concat!(
    "_xlfn.LAMBDA(_xlpm._ac_data,_xlpm._ac_rows,_xlpm._ac_columns,IF(AND(NOT(ISREF(_xlpm._ac_data)),",
    "TYPE(_xlpm._ac_data)=16),_xlpm._ac_data,IF(IFERROR(ROWS(_xlpm._ac_rows)*COLUMNS(_xlpm._ac_rows)<>1,",
    "FALSE),#VALUE!,IF(ISERROR(INDEX(_xlpm._ac_rows,1,1)),INDEX(_xlpm._ac_rows,1,1),",
    "IF(IFERROR(ROWS(_xlpm._ac_columns)*COLUMNS(_xlpm._ac_columns)<>1,FALSE),#VALUE!,",
    "IF(ISERROR(INDEX(_xlpm._ac_columns,1,1)),INDEX(_xlpm._ac_columns,1,1),_xlfn.LET(_xlpm._ac_r,",
    "INT(IF(ISTEXT(INDEX(_xlpm._ac_rows,1,1)),VALUE(INDEX(_xlpm._ac_rows,1,1)),INDEX(_xlpm._ac_rows,1,",
    "1))),_xlpm._ac_c,INT(IF(ISTEXT(INDEX(_xlpm._ac_columns,1,1)),VALUE(INDEX(_xlpm._ac_columns,1,1)),",
    "INDEX(_xlpm._ac_columns,1,1))),IF(ISERROR(_xlpm._ac_r),_xlpm._ac_r,IF(ISERROR(_xlpm._ac_c),",
    "_xlpm._ac_c,IF(MIN(_xlpm._ac_r,_xlpm._ac_c)<0,#NUM!,IF(MIN(_xlpm._ac_r,_xlpm._ac_c)=0,#REF!,",
    "IF(MIN(_xlpm._ac_r,ROWS(_xlpm._ac_data))*MIN(_xlpm._ac_c,COLUMNS(_xlpm._ac_data))=1,",
    "INDEX(_xlpm._ac_data,1,1),_xlfn.TAKE(_xlpm._ac_data,MIN(_xlpm._ac_r,ROWS(_xlpm._ac_data)),",
    "MIN(_xlpm._ac_c,COLUMNS(_xlpm._ac_data)))))))))))))))(",
);

// Select each factory's original-arity closure before GROUPBY consumes it.
// REDUCE can retain callable and array accumulators, unlike MAP/MAKEARRAY.
// The empty-text seed is distinct from every valid callback. Reject a two-
// dimensional callback matrix before evaluating its elements, as GROUPBY does.
// Authored callbacks and the caller's mode remain outside the helper's scope.
pub(super) const GROUPBY_CALLBACKS: &str = concat!(
    "_xlfn.LAMBDA(_xlpm._gb_input,_xlpm._gb_mode,",
    "_xlfn.LET(_xlpm._gb_callbacks,_xlfn.HSTACK(_xlpm._gb_input),",
    "IF(AND(ROWS(_xlpm._gb_callbacks)>1,COLUMNS(_xlpm._gb_callbacks)>1),#VALUE!,",
    "_xlfn.REDUCE(\"\",_xlpm._gb_callbacks,_xlfn.LAMBDA(_xlpm._gb_acc,_xlpm._gb_fn,",
    "IF(ISTEXT(INDEX(_xlpm._gb_acc,1,1)),_xlpm._gb_fn(_xlpm._gb_mode),",
    "IF(ROWS(_xlpm._gb_callbacks)=1,",
    "_xlfn.HSTACK(_xlpm._gb_acc,_xlpm._gb_fn(_xlpm._gb_mode)),",
    "_xlfn.VSTACK(_xlpm._gb_acc,_xlpm._gb_fn(_xlpm._gb_mode)))))))))(",
);

#[derive(Default)]
pub(super) struct Edits<'a> {
    pub(super) independent_names: &'a [bool],
    pub(super) callable_names: &'a [bool],
    pub(super) changes: Vec<(usize, usize, Cow<'static, str>)>,
    pub(super) array: bool,
    pub(super) preserve: bool,
    pub(super) named_expression: bool,
    pub(super) context: Option<String>,
    pub(super) needs_context: bool,
}

impl Edits<'_> {
    pub(super) fn mode(&self, lambda_depth: usize) -> Option<String> {
        let context = self.context.as_deref()?;
        Some(if self.array {
            "TRUE".into()
        } else if lambda_depth == 0 {
            "FALSE".into()
        } else {
            format!("_xlpm.{context}")
        })
    }
}

// Sheets operator functions are scalar unless ARRAYFORMULA is active. Keep
// arguments outside the generated scope, then validate shapes and errors in
// argument order. The public Excel expression uses the same typed operators.
pub(super) fn operator(name: &str, count: usize, array: bool) -> Option<String> {
    let (op, arity) = match name {
        "ADD" => ("+", 2),
        "MINUS" => ("-", 2),
        "DIVIDE" => ("/", 2),
        "MULTIPLY" => ("*", 2),
        "POW" => ("^", 2),
        "EQ" => ("=", 2),
        "NE" => ("<>", 2),
        "GT" => (">", 2),
        "GTE" => (">=", 2),
        "LT" => ("<", 2),
        "LTE" => ("<=", 2),
        "UMINUS" => ("-", 1),
        "UPLUS" => ("+", 1),
        "UNARY_PERCENT" => ("%", 1),
        "ISBETWEEN" if (3..=5).contains(&count) => ("", count),
        _ => return None,
    };
    if count != arity {
        return None;
    }
    let parameters = [
        "_xlpm._op_a",
        "_xlpm._op_b",
        "_xlpm._op_c",
        "_xlpm._op_d",
        "_xlpm._op_e",
    ];
    let values: Vec<_> = parameters[..count]
        .iter()
        .map(|p| {
            if array {
                (*p).to_owned()
            } else {
                format!("INDEX({p},1,1)")
            }
        })
        .collect();
    let mut formula = format!("_xlfn.LAMBDA({},", parameters[..count].join(","));
    if array {
        formula.push_str("_xlfn.LET(_xlpm._op_result,");
    }
    for (p, v) in parameters.iter().zip(&values) {
        if !array {
            formula.push_str(&format!(
                "IF(IFERROR(ROWS({p})*COLUMNS({p})<>1,FALSE),#VALUE!,"
            ));
        }
        formula.push_str(&format!("IF(ISERROR({v}),{v},"));
    }
    let a = &values[0];
    let numeric = matches!(
        name,
        "ADD" | "MINUS" | "DIVIDE" | "MULTIPLY" | "POW" | "UMINUS" | "UNARY_PERCENT"
    );
    // Functional operators do not inherit an operand's display format.
    if numeric {
        formula.push_str("N(");
    }
    if name == "ISBETWEEN" {
        let b = &values[1];
        let c = &values[2];
        let d = values.get(3).map_or("TRUE", String::as_str);
        let e = values.get(4).map_or("TRUE", String::as_str);
        formula.push_str(&format!("IF(ISTEXT({d})+ISTEXT({e}),#VALUE!,IF({b}>{c},#NUM!,IF({d},{a}>={b},{a}>{b})*IF({e},{a}<={c},{a}<{c})=1))"));
    } else if count == 2 {
        formula.push_str(&format!("({a}){op}({})", values[1]));
    } else if op == "%" {
        formula.push_str(&format!("({a})/100"));
    } else if name == "UPLUS" {
        formula.push_str(&format!(
            "IF(ISLOGICAL({a}),{a},IF(ISTEXT({a}),{a},N({a})))"
        ));
    } else {
        formula.push_str(&format!("{op}({a})"));
    }
    if numeric {
        formula.push(')');
    }
    formula.push_str(&")".repeat(count * if array { 1 } else { 2 }));
    if array {
        formula.push_str(",IF(IFERROR(ROWS(_xlpm._op_result)*COLUMNS(_xlpm._op_result)=1,FALSE),INDEX(_xlpm._op_result,1,1),_xlpm._op_result))");
    }
    formula.push_str(")(");
    Some(formula)
}

#[cfg(test)]
mod tests {
    use super::GROUPBY_CALLBACKS;
    use crate::commands::spreadsheet::Spreadsheet;

    #[test]
    fn groupby_callback_adapter_keeps_shapes_modes_arity_and_errors() {
        const LIMIT: usize = 10_000_000;
        let one = "LAMBDA(mode,LAMBDA(x,IF(mode,SUM(x+1),42)))";
        let two = "LAMBDA(mode,LAMBDA(x,y,SUM(x)+SUM(y)+mode))";
        for (callbacks, mode, expression, expected) in [
            (one.to_owned(), "TRUE", "fn({2;3})", "7"),
            (one.to_owned(), "FALSE", "fn({2;3})", "42"),
            (format!("HSTACK({one},{two})"), "TRUE", "COLUMNS(fn)", "2"),
            (format!("HSTACK({one},{two})"), "TRUE", "ROWS(fn)", "1"),
            (
                format!("HSTACK({one},{two})"),
                "TRUE",
                "INDEX(fn,1,1)({2;3})",
                "7",
            ),
            (
                format!("HSTACK({one},{two})"),
                "TRUE",
                "INDEX(fn,1,2)({2;3},{10;20})",
                "36",
            ),
            (format!("VSTACK({one},{two})"), "FALSE", "COLUMNS(fn)", "1"),
            (format!("VSTACK({one},{two})"), "FALSE", "ROWS(fn)", "2"),
            (
                format!("VSTACK({one},{two})"),
                "FALSE",
                "INDEX(fn,1,1)({2;3})",
                "42",
            ),
            (
                format!("VSTACK({one},{two})"),
                "FALSE",
                "INDEX(fn,2,1)({2;3},{10;20})",
                "35",
            ),
            (
                format!("HSTACK({one},{one},{two})"),
                "TRUE",
                "INDEX(fn,1,3)({2;3},{10;20})",
                "36",
            ),
            (
                format!("VSTACK({one},{one},{two})"),
                "TRUE",
                "INDEX(fn,3,1)({2;3},{10;20})",
                "36",
            ),
            (
                format!("VSTACK(HSTACK({one},{two}),HSTACK({one},{two}))"),
                "TRUE",
                "fn",
                "#VALUE!",
            ),
            ("0".into(), "TRUE", "fn", "#VALUE!"),
            ("#DIV/0!".into(), "TRUE", "fn", "#DIV/0!"),
            (
                format!("HSTACK({one},#N/A)"),
                "TRUE",
                "INDEX(fn,1,2)",
                "#N/A",
            ),
        ] {
            let formula = format!("=LET(fn,{GROUPBY_CALLBACKS}{callbacks},{mode}),{expression})");
            let mut book = Spreadsheet::new();
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        }
    }
}
