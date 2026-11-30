use super::{Expr, Parser};
use std::borrow::Cow;

// Excel has no FLATTEN. Flatten each argument before stacking so unequal
// widths do not introduce padding. LET evaluates arguments in the original
// array context; IF keeps scalar errors inside a one-cell matrix.
pub(super) fn flatten<'a>(source: &'a str, work: &mut usize) -> Option<Cow<'a, str>> {
    if !source
        .as_bytes()
        .windows(7)
        .any(|s| s.eq_ignore_ascii_case(b"FLATTEN"))
    {
        return Some(Cow::Borrowed(source));
    }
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
        pivot_fields: None,
        local_tokens: Some(Vec::new()),
        flatten_edits: Some(Vec::new()),
        name_tokens: None,
        export_names: None,
        position: (0, 0, 0),
        scope: None,
        odf: false,
        xlsx: true,
        csv: false,
        r1c1: false,
        sizes: &[],
    };
    let parsed = parser.expression(0, 0, false).is_some();
    parser.space();
    *work = work.checked_sub((nodes - parser.nodes).checked_mul(std::mem::size_of::<Expr>())?)?;
    if parser.limited {
        return None;
    }
    // Leave invalid formulas intact rather than accidentally repairing them.
    if !parsed || parser.error.is_some() || !parser.source.is_empty() || parser.raw_tail {
        return Some(Cow::Borrowed(source));
    }
    let mut edits = parser.flatten_edits?;
    if edits.is_empty() {
        return Some(Cow::Borrowed(source));
    }
    for (start, _, _) in &mut edits {
        *start = source.len() - *start;
    }
    // Stable ordering keeps an omitted argument's opening before its closing.
    edits.sort_by_key(|&(start, length, _)| (start, length));
    let size = edits
        .iter()
        .try_fold(source.len(), |size, &(_, length, text)| {
            size.checked_sub(length)?.checked_add(text.len())
        })?;
    *work = work.checked_sub(size)?;
    let mut output = String::with_capacity(size);
    let mut copied = 0;
    for (start, length, text) in edits {
        output.push_str(&source[copied..start]);
        output.push_str(text);
        copied = start + length;
    }
    output.push_str(&source[copied..]);
    Some(Cow::Owned(output))
}
