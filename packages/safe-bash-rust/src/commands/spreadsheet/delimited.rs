//! Shared Poe Code office delimited-text parser.
pub fn delimited(source: &str, separator: char) -> Result<Vec<Vec<String>>, &'static str> {
    limited(source, separator, usize::MAX)
}

pub(super) fn limited(
    source: &str,
    separator: char,
    limit: usize,
) -> Result<Vec<Vec<String>>, &'static str> {
    let error = "Delimited import exceeds its limit";
    let mut remaining = limit.checked_sub(source.len()).ok_or(error)?;
    // Charge before allocating every field, including empty fields and rows.
    // This also reserves space for the typed cells used by the importer.
    let mut push = |row: &mut Vec<String>, field: &mut String| {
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
            rows.push(std::mem::take(&mut row));
            active = false;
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
