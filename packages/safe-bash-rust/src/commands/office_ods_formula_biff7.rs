//! BIFF5/7 RPN tokens for the native Excel 5.0/95 exporter.
use super::{Expr, convert, endpoint, range_split};

const UNSUPPORTED: &str = "ssconvert: unsupported BIFF7 formula\n";

pub(in crate::commands) fn text(source: &str, limit: usize) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    for ch in source.chars() {
        if output.len() >= limit {
            return Err("ssconvert: BIFF7 string exceeds limit\n".into());
        }
        let mut utf8 = [0; 4];
        let (encoded, _, replaced) = encoding_rs::WINDOWS_1252.encode(ch.encode_utf8(&mut utf8));
        output.push(if replaced { b'?' } else { encoded[0] });
    }
    Ok(output)
}

pub(in crate::commands) fn error(value: &str) -> Option<u8> {
    Some(match value {
        "#NULL!" => 0,
        "#DIV/0!" => 7,
        "#VALUE!" => 15,
        "#REF!" => 23,
        "#NAME?" => 29,
        "#NUM!" => 36,
        "#N/A" => 42,
        _ => return None,
    })
}

pub(in crate::commands) fn compile(source: &str, work: &mut usize) -> Result<Vec<u8>, String> {
    *work = work.checked_sub(source.len()).ok_or(super::super::LIMIT)?;
    let formula =
        convert(true, &format!("msoxl:={source}"), false, *work, true)?.ok_or(UNSUPPORTED)?;
    let mut tokens = Vec::new();
    emit(
        formula.expression.as_ref().ok_or(UNSUPPORTED)?,
        &mut tokens,
        work,
        0,
    )?;
    Ok(tokens)
}

fn reference(source: &str) -> Result<(u16, u8), String> {
    let reference = endpoint(source, '!', false).ok_or(UNSUPPORTED)?;
    if reference.sheet.is_some() || reference.workbook.is_some() {
        return Err(UNSUPPORTED.into());
    }
    let (row, column) = reference.position.ok_or(UNSUPPORTED)?;
    if row >= 16384 || column >= 256 {
        return Err("ssconvert: BIFF7 reference exceeds sheet limits\n".into());
    }
    let cell = reference.cell.as_str();
    let column_relative = !cell.starts_with('$');
    let row_relative = !cell.trim_start_matches('$').contains('$');
    Ok((
        row as u16 | (u16::from(column_relative) << 14) | (u16::from(row_relative) << 15),
        column as u8,
    ))
}

fn emit(expr: &Expr, out: &mut Vec<u8>, work: &mut usize, depth: usize) -> Result<(), String> {
    *work = work.checked_sub(1).ok_or(super::super::LIMIT)?;
    if depth > 128 || out.len() > 2048 {
        return Err("ssconvert: BIFF7 formula exceeds limit\n".into());
    }
    match expr {
        Expr::Number(n, _) => {
            out.push(0x1f);
            out.extend(n.to_le_bytes());
        }
        Expr::Literal(s) => {
            if let Ok(n) = s.parse::<f64>() {
                out.push(0x1f);
                out.extend(n.to_le_bytes());
            } else if matches!(s.as_str(), "TRUE" | "FALSE") {
                out.extend([0x1d, u8::from(s == "TRUE")]);
            } else if let Some(text) = s.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                let text = text.replace("\"\"", "\"");
                let bytes = self::text(&text, 255)?;
                out.extend([0x17, bytes.len() as u8]);
                out.extend(bytes);
            } else {
                let error = error(s).ok_or(UNSUPPORTED)?;
                out.extend([0x1c, error]);
            }
        }
        Expr::Omitted | Expr::OmittedZero => out.push(0x16),
        Expr::Reference {
            excel,
            foreign: false,
            ..
        } => {
            if let Some(split) = range_split(excel) {
                let (r1, c1) = reference(&excel[..split])?;
                let (r2, c2) = reference(&excel[split + 1..])?;
                out.push(0x25);
                out.extend(r1.to_le_bytes());
                out.extend(r2.to_le_bytes());
                out.extend([c1, c2]);
            } else {
                let (row, column) = reference(excel)?;
                out.push(0x24);
                out.extend(row.to_le_bytes());
                out.push(column);
            }
        }
        Expr::Group(e) => {
            emit(e, out, work, depth + 1)?;
            out.push(0x15);
        }
        Expr::Spaced(_, e, _) => emit(e, out, work, depth + 1)?,
        Expr::Unary(op, e) => {
            emit(e, out, work, depth + 1)?;
            out.push(match op {
                '+' => 0x12,
                '-' => 0x13,
                '%' => 0x14,
                _ => return Err(UNSUPPORTED.into()),
            });
        }
        Expr::Binary(op, a, b) => {
            emit(a, out, work, depth + 1)?;
            emit(b, out, work, depth + 1)?;
            out.push(match op.as_str() {
                "+" => 3,
                "-" => 4,
                "*" => 5,
                "/" => 6,
                "^" => 7,
                "&" => 8,
                "<" => 9,
                "<=" => 10,
                "=" => 11,
                ">=" => 12,
                ">" => 13,
                "<>" => 14,
                ":" => 17,
                _ => return Err(UNSUPPORTED.into()),
            });
        }
        Expr::Call(name, args, _) => {
            // Only emit functions with a known legacy BIFF identifier.
            let id: u16 = match name.as_str() {
                "COUNT" => 0,
                "IF" => 1,
                "SUM" => 4,
                "AVERAGE" => 5,
                "MIN" => 6,
                "MAX" => 7,
                "ROW" => 8,
                "COLUMN" => 9,
                "NA" => 10,
                "ABS" => 24,
                "INT" => 25,
                "ROUND" => 27,
                "LEN" => 32,
                "TRUE" => 34,
                "FALSE" => 35,
                "AND" => 36,
                "OR" => 37,
                "NOT" => 38,
                "MOD" => 39,
                _ => return Err(UNSUPPORTED.into()),
            };
            if args.len() > 30 {
                return Err(UNSUPPORTED.into());
            }
            for arg in args {
                emit(arg, out, work, depth + 1)?;
            }
            out.extend([0x42, args.len() as u8]);
            out.extend(id.to_le_bytes());
        }
        _ => return Err(UNSUPPORTED.into()),
    }
    Ok(())
}
