//! Shared Poe Code office delimited-text parser.
pub fn delimited(source: &str, separator: char) -> Result<Vec<Vec<String>>, &'static str> {
    limited(source, separator, usize::MAX, usize::MAX)
}

// Candidate separators and ten-record field-count sampling adapt PapaParse
// 5.5.3's guessDelimiter (MIT; LICENSE.PapaParse). Use the same quoting/record
// parser as import. Prefer consistent widths before the average field count,
// so commas inside unquoted semicolon-separated values do not win by frequency.
pub(super) fn detect(source: &str, limit: usize) -> Result<char, &'static str> {
    let mut best = None;
    let mut exhausted = None;
    for separator in [',', '\t', '|', ';', '\u{1e}', '\u{1f}'] {
        let rows = match limited(source, separator, limit, 10) {
            Ok(rows) => rows,
            Err(error) => {
                if error == "Delimited import exceeds its limit" {
                    exhausted = Some(error);
                }
                continue;
            }
        };
        let widths: Vec<_> = rows
            .iter()
            .filter(|row| row.len() != 1 || !row[0].is_empty())
            .map(Vec::len)
            .collect();
        let total: usize = widths.iter().sum();
        if widths.is_empty() || total < 2 * widths.len() {
            continue;
        }
        let delta: usize = widths
            .windows(2)
            .map(|pair| pair[0].abs_diff(pair[1]))
            .sum();
        if best.is_none_or(|(_, previous_delta, previous_total, previous_rows)| {
            delta < previous_delta
                || delta == previous_delta && total * previous_rows > previous_total * widths.len()
        }) {
            best = Some((separator, delta, total, widths.len()));
        }
    }
    match best {
        Some((separator, ..)) => Ok(separator),
        None => exhausted.map_or(Ok(','), Err),
    }
}

pub(super) fn limited(
    source: &str,
    separator: char,
    limit: usize,
    row_limit: usize,
) -> Result<Vec<Vec<String>>, &'static str> {
    let error = "Delimited import exceeds its limit";
    let mut remaining = limit.checked_sub(source.len()).ok_or(error)?;
    // Charge before allocating every field, including empty fields and rows.
    // This also reserves space for the typed cells used by the importer.
    let mut push = |row: &mut Vec<String>, field: &mut String| -> Result<(), &'static str> {
        remaining = remaining.checked_sub(256).ok_or(error)?;
        row.push(std::mem::take(field));
        Ok(())
    };
    let mut input = source
        .strip_prefix('\u{feff}')
        .unwrap_or(source)
        .chars()
        .peekable();
    let (mut rows, mut row, mut field) = (Vec::new(), Vec::new(), String::new());
    let mut quoted = false;
    let mut active = false;
    while let Some(c) = input.next() {
        active = true;
        if c == '"' {
            if quoted && input.next_if_eq(&'"').is_some() {
                field.push('"');
            } else if quoted || field.is_empty() {
                quoted = !quoted;
            } else {
                field.push(c);
            }
        } else if !quoted && c == separator {
            push(&mut row, &mut field)?;
        } else if !quoted && matches!(c, '\r' | '\n') {
            if c == '\r' {
                input.next_if_eq(&'\n');
            }
            push(&mut row, &mut field)?;
            // Detection samples nonempty records without retaining blank rows.
            // Full imports preserve every row, including leading empty ones.
            if row_limit != usize::MAX && row.len() == 1 && row[0].is_empty() {
                row.clear();
            } else {
                rows.push(std::mem::take(&mut row));
            }
            active = false;
            if rows.len() == row_limit {
                break;
            }
        } else {
            field.push(c);
        }
    }
    if quoted {
        return Err("Error: conversion failed: Invalid CSV: unterminated quoted field\n");
    }
    if active {
        push(&mut row, &mut field)?;
        rows.push(row);
    }
    Ok(rows)
}
