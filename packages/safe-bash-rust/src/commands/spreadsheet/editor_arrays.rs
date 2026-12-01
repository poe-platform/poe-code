use std::{borrow::Cow, ops::Range};

const FUNCTIONS: [(&str, &str); 7] = [
    ("CHOOSE", "CHOOSE"),
    ("LET", "_xlfn.LET"),
    ("IF", "IF"),
    ("ROWS", "ROWS"),
    ("COLUMNS", "COLUMNS"),
    ("HSTACK", "_xlfn.HSTACK"),
    ("VSTACK", "_xlfn.VSTACK"),
];

struct Array {
    start: usize,
    element: usize,
    parentheses: i64,
    rows: Vec<Vec<Range<usize>>>,
}

// User entry and recovered Google formulas use this; ordinary imported Excel
// array constants remain strict.
// CHOOSE materializes references/errors as arrays; LET evaluates each block
// once, and shape guards prevent HSTACK/VSTACK from padding incompatible blocks.
// A balanced tree avoids argument-count and linear nesting limits on wide arrays.
pub(super) fn rewrite<'a>(source: &'a str, work: &mut usize) -> Option<Cow<'a, str>> {
    if !source.contains('{') {
        return Some(Cow::Borrowed(source));
    }
    *work = work.checked_sub(source.len().checked_mul(2)?)?;
    let mut prefix = "_array_".to_owned();
    let lowercase = source.to_ascii_lowercase();
    while lowercase.contains(&prefix) {
        *work = work.checked_sub(source.len() + prefix.len() + 1)?;
        prefix.push('_');
    }
    let mut output = String::with_capacity(source.len());
    let mut arrays: Vec<Array> = Vec::new();
    let mut parentheses = 0i64;
    let mut brackets = 0usize;
    let mut escaped = false;
    let mut quote = None;
    let mut changed = false;
    for c in source.chars() {
        output.push(c);
        if let Some(delimiter) = quote {
            if c == delimiter {
                quote = None;
            }
            continue;
        }
        if brackets > 0 {
            if escaped {
                escaped = false;
            } else {
                match c {
                    '\'' => escaped = true,
                    '[' => brackets += 1,
                    ']' => brackets -= 1,
                    _ => {}
                }
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            '[' => brackets += 1,
            '(' => parentheses += 1,
            ')' => parentheses -= 1,
            '{' => {
                if arrays.len() >= 64 {
                    return None;
                }
                *work = work.checked_sub(128)?;
                arrays.push(Array {
                    start: output.len() - 1,
                    element: output.len(),
                    parentheses,
                    rows: vec![Vec::new()],
                });
            }
            ',' | ';' => {
                if let Some(array) = arrays.last_mut()
                    && parentheses == array.parentheses
                {
                    *work = work.checked_sub(64)?;
                    array.rows.last_mut()?.push(array.element..output.len() - 1);
                    array.element = output.len();
                    if c == ';' {
                        array.rows.push(Vec::new());
                    }
                }
            }
            '}' => {
                let Some(mut array) = arrays.pop() else {
                    return Some(Cow::Borrowed(source));
                };
                if array.parentheses != parentheses {
                    return Some(Cow::Borrowed(source));
                }
                *work = work.checked_sub(32)?;
                array.rows.last_mut()?.push(array.element..output.len() - 1);
                let constants = array
                    .rows
                    .iter()
                    .flatten()
                    .all(|span| literal(output[span.clone()].trim()));
                let rectangular = array
                    .rows
                    .iter()
                    .all(|row| row.len() == array.rows[0].len());
                if constants && rectangular {
                    continue;
                }
                // Keep incomplete input in the existing parser's error path.
                if array
                    .rows
                    .iter()
                    .flatten()
                    .any(|span| output[span.clone()].trim().is_empty())
                {
                    return Some(Cow::Borrowed(source));
                }
                *work = work.checked_sub(array.rows.len().checked_mul(24)?)?;
                let mut rows = Vec::with_capacity(array.rows.len());
                for row in array.rows {
                    *work = work.checked_sub(row.len().checked_mul(24)?)?;
                    let mut blocks = Vec::with_capacity(row.len());
                    for span in row {
                        let element = output[span].trim();
                        *work = work.checked_sub(element.len().checked_add(prefix.len() + 24)?)?;
                        blocks.push(format!("{prefix}CHOOSE({{1}},{element})"));
                    }
                    rows.push(stack(&blocks, true, &prefix, work)?);
                }
                let replacement = stack(&rows, false, &prefix, work)?;
                *work = work.checked_sub(replacement.len())?;
                output.truncate(array.start);
                output.push_str(&replacement);
                changed = true;
            }
            _ => {}
        }
    }
    if !changed || !arrays.is_empty() || quote.is_some() || brackets != 0 {
        return Some(Cow::Borrowed(source));
    }
    // Temporary function names let the existing AST visitor parse the lowered
    // arrays without capturing authored locals named IF, ROWS, CHOOSE, etc.
    // Visit after lowering: block counts alone do not determine array widths.
    let tokens = super::formulas::lexical_tokens(&output, work)?.0;
    for (start, length, _) in tokens.into_iter().rev() {
        let raw = &output[start..start + length];
        let token = raw.trim_start_matches('[').trim_end_matches(']');
        let token = if token
            .get(..6)
            .is_some_and(|p| p.eq_ignore_ascii_case("_xlpm.") || p.eq_ignore_ascii_case("_xlop."))
        {
            &token[6..]
        } else {
            token
        };
        if let Some(index) = FUNCTIONS.iter().position(|(name, external)| {
            super::case_fold::same_name(token, name) || super::case_fold::same_name(token, external)
        }) {
            *work = work.checked_sub(output.len().checked_add(prefix.len() + 32)?)?;
            let offset = start + raw.len() - token.len() - usize::from(raw.ends_with(']'));
            output.replace_range(
                offset..offset + token.len(),
                &format!("{prefix}local{index}"),
            );
        }
    }
    for (internal, external) in FUNCTIONS {
        *work = work.checked_sub(
            output
                .len()
                .checked_mul(2)?
                .checked_add(prefix.len() + 32)?,
        )?;
        output = output.replace(&format!("{prefix}{internal}("), &format!("{external}("));
    }
    Some(Cow::Owned(output))
}

fn stack(blocks: &[String], horizontal: bool, prefix: &str, work: &mut usize) -> Option<String> {
    if blocks.len() == 1 {
        *work = work.checked_sub(blocks[0].len())?;
        return Some(blocks[0].clone());
    }
    let middle = blocks.len() / 2;
    let left = stack(&blocks[..middle], horizontal, prefix, work)?;
    let right = stack(&blocks[middle..], horizontal, prefix, work)?;
    let axis = if horizontal { "ROWS" } else { "COLUMNS" };
    let function = if horizontal { "HSTACK" } else { "VSTACK" };
    *work = work.checked_sub(
        left.len()
            .checked_add(right.len())?
            .checked_add(prefix.len().checked_mul(12)? + 128)?,
    )?;
    Some(format!(
        "{prefix}LET({prefix}left,{left},{prefix}right,{right},{prefix}IF({prefix}{axis}({prefix}left)={prefix}{axis}({prefix}right),{prefix}{function}({prefix}left,{prefix}right),#VALUE!))"
    ))
}

fn literal(source: &str) -> bool {
    if source.is_empty()
        || super::decimal_literal(source).is_some()
        || source.eq_ignore_ascii_case("true")
        || source.eq_ignore_ascii_case("false")
        || super::formulas::LITERAL_ERRORS
            .iter()
            .any(|error| source.eq_ignore_ascii_case(error))
    {
        return true;
    }
    let Some(body) = source.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return false;
    };
    let mut chars = body.chars();
    while let Some(c) = chars.next() {
        if c == '"' && chars.next() != Some('"') {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    #[test]
    fn numeric_array_literals_keep_their_authored_syntax() {
        for source in ["{1e999;2;-1e999}", "{+1E999,-1e-999;.5,1.}"] {
            assert_eq!(super::rewrite(source, &mut (64 * 1024)).unwrap(), source);
        }
        for source in ["NaN", "inf", "-inf", "Infinity", "1e+", ".", "1 2"] {
            assert!(!super::literal(source), "{source}");
        }
    }

    #[test]
    fn local_renames_account_for_moving_large_formula_tails() {
        let source = format!(
            "LET(CHOOSE,LAMBDA(x,x),SUM({{{}}})+LEN(\"{}\"))",
            vec!["CHOOSE(1)"; 100].join(","),
            "x".repeat(50_000),
        );
        // Repeated scoped identifiers move the long literal when replaced.
        // The same budget must cover those copies, not just the final output.
        assert!(super::rewrite(&source, &mut (source.len() * 60)).is_none());
        assert!(super::rewrite(&source, &mut (64 * 1024 * 1024)).is_some());
    }
}
