use super::{Expr, Formula, endpoint, range_split};

const UNSUPPORTED: &str = "ssconvert: unsupported BIFF8 formula\n";

impl Formula {
    pub(in crate::commands) fn biff8(
        &self,
        sheets: &[&str],
        work: &mut usize,
    ) -> Result<Vec<u8>, &'static str> {
        let mut bytes = Vec::new();
        encode(
            self.expression.as_ref().ok_or(UNSUPPORTED)?,
            sheets,
            work,
            &mut bytes,
            0,
        )?;
        Ok(bytes)
    }
}

fn encode(
    expression: &Expr,
    sheets: &[&str],
    work: &mut usize,
    out: &mut Vec<u8>,
    depth: usize,
) -> Result<(), &'static str> {
    *work = work.checked_sub(64).ok_or(super::super::LIMIT)?;
    if depth > 64 || out.len() > 8192 {
        return Err(UNSUPPORTED);
    }
    match expression {
        Expr::Omitted | Expr::OmittedZero => out.push(0x16),
        Expr::Number(number, _) => {
            out.push(0x1f);
            out.extend_from_slice(&number.to_le_bytes());
        }
        Expr::Literal(raw) => {
            if let Ok(number) = raw.parse::<f64>() {
                out.push(0x1f);
                out.extend_from_slice(&number.to_le_bytes());
            } else if matches!(raw.as_str(), "TRUE" | "FALSE") {
                out.extend_from_slice(&[0x1d, u8::from(raw == "TRUE")]);
            } else if let Some(value) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                let value = value.replace("\"\"", "\"");
                let length = value.encode_utf16().count();
                if length > 255 {
                    return Err(UNSUPPORTED);
                }
                *work = work
                    .checked_sub(value.len() + length * 2)
                    .ok_or(super::super::LIMIT)?;
                out.extend_from_slice(&[0x17, length as u8, 1]);
                for unit in value.encode_utf16() {
                    out.extend_from_slice(&unit.to_le_bytes());
                }
            } else if let Some(error) = error_code(raw) {
                out.extend_from_slice(&[0x1c, error]);
            } else {
                return Err(UNSUPPORTED);
            }
        }
        Expr::Reference { excel, .. } => {
            let split = range_split(excel);
            let (a, b) = split.map_or((excel.as_str(), None), |i| {
                (&excel[..i], Some(&excel[i + 1..]))
            });
            let first = endpoint(a, '!', false).ok_or(UNSUPPORTED)?;
            let last = b
                .map(|raw| endpoint(raw, '!', false).ok_or(UNSUPPORTED))
                .transpose()?;
            if last
                .as_ref()
                .and_then(|p| p.sheet.as_ref())
                .is_some_and(|sheet| Some(sheet) != first.sheet.as_ref())
            {
                return Err(UNSUPPORTED);
            }
            let sheet = first
                .sheet
                .as_ref()
                .map(|name| {
                    sheets
                        .iter()
                        .position(|sheet| {
                            super::super::super::office::case_fold::same_name(sheet, name)
                        })
                        .and_then(|i| u16::try_from(i).ok())
                        .ok_or(UNSUPPORTED)
                })
                .transpose()?;
            out.push(match (sheet.is_some(), last.is_some()) {
                (false, false) => 0x24,
                (false, true) => 0x25,
                (true, false) => 0x3a,
                (true, true) => 0x3b,
            });
            if let Some(sheet) = sheet {
                out.extend_from_slice(&sheet.to_le_bytes());
            }
            let coordinates = |p: &super::Endpoint| {
                let (row, column) = p.position.ok_or(UNSUPPORTED)?;
                if row >= 65536 || column >= 256 {
                    return Err(UNSUPPORTED);
                }
                let row_part = p
                    .cell
                    .trim_start_matches('$')
                    .trim_start_matches(|c: char| c.is_ascii_alphabetic());
                let flags = if p.cell.starts_with('$') { 0 } else { 0x4000 }
                    | if row_part.starts_with('$') { 0 } else { 0x8000 };
                Ok((row as u16, column as u16 | flags))
            };
            let (row, col) = coordinates(&first)?;
            out.extend_from_slice(&row.to_le_bytes());
            if let Some(last) = last {
                let (last_row, last_col) = coordinates(&last)?;
                out.extend_from_slice(&last_row.to_le_bytes());
                out.extend_from_slice(&col.to_le_bytes());
                out.extend_from_slice(&last_col.to_le_bytes());
            } else {
                out.extend_from_slice(&col.to_le_bytes());
            }
        }
        Expr::Group(child) | Expr::Spaced(_, child, _) => {
            encode(child, sheets, work, out, depth + 1)?;
            if matches!(expression, Expr::Group(_)) {
                out.push(0x15);
            }
        }
        Expr::Unary(operator, child) => {
            encode(child, sheets, work, out, depth + 1)?;
            out.push(match operator {
                '+' => 0x12,
                '-' => 0x13,
                '%' => 0x14,
                _ => return Err(UNSUPPORTED),
            });
        }
        Expr::Binary(operator, left, right) => {
            encode(left, sheets, work, out, depth + 1)?;
            encode(right, sheets, work, out, depth + 1)?;
            out.push(match operator.as_str() {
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
                "!" | " " => 15,
                "," | "~" => 16,
                ":" => 17,
                _ => return Err(UNSUPPORTED),
            });
        }
        Expr::Call(name, args, _) => {
            let id: u16 = match name.to_ascii_uppercase().as_str() {
                "COUNT" => 0,
                "IF" => 1,
                "ISNA" => 2,
                "ISERROR" => 3,
                "SUM" => 4,
                "AVERAGE" => 5,
                "MIN" => 6,
                "MAX" => 7,
                "ROW" => 8,
                "COLUMN" => 9,
                "NA" => 10,
                "SIN" => 15,
                "COS" => 16,
                "TAN" => 17,
                "PI" => 19,
                "SQRT" => 20,
                "EXP" => 21,
                "LN" => 22,
                "LOG10" => 23,
                "ABS" => 24,
                "INT" => 25,
                "SIGN" => 26,
                "ROUND" => 27,
                "LEN" => 32,
                "VALUE" => 33,
                "TRUE" => 34,
                "FALSE" => 35,
                "AND" => 36,
                "OR" => 37,
                "NOT" => 38,
                "MOD" => 39,
                "DATE" => 65,
                "TIME" => 66,
                "DAY" => 67,
                "MONTH" => 68,
                "YEAR" => 69,
                "HOUR" => 71,
                "MINUTE" => 72,
                "SECOND" => 73,
                "COUNTA" => 169,
                "PRODUCT" => 183,
                "CONCATENATE" => 336,
                _ => return Err(UNSUPPORTED),
            };
            if args.len() > 30 {
                return Err(UNSUPPORTED);
            }
            for arg in args {
                encode(arg, sheets, work, out, depth + 1)?;
            }
            out.extend_from_slice(&[0x42, args.len() as u8]);
            out.extend_from_slice(&id.to_le_bytes());
        }
        _ => return Err(UNSUPPORTED),
    }
    Ok(())
}

pub(in crate::commands) fn error_code(value: &str) -> Option<u8> {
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
