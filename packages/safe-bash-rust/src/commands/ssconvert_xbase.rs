// Gnumeric 1.12.61 plugins/xbase/{xbase,boot}.c (GPL-2.0-or-later).
// The bounded native profile imports character, numeric and logical fields.
use super::{encoding::tables, xlsx};
use crate::ExecutionBudget;
use std::{collections::BTreeMap, fmt::Write, sync::Arc};
use xlsx::{Sheet, TypedCell, Value, Workbook};

fn codepage(id: u8) -> Option<&'static str> {
    Some(match id {
        1 | 9 | 11 | 13 | 15 | 17 | 21 | 24 | 25 | 27 => "cp437",
        2 | 10 | 14 | 16 | 18 | 20 | 22 | 26 | 29 | 37 | 55 => "cp850",
        3 | 87..=89 => "windows-1252",
        4 => "macintosh",
        8 | 23 | 102 => "cp865",
        19 | 123 => "shift_jis",
        28 | 108 => "cp863",
        31 | 34 | 35 | 64 | 100 | 135 => "cp852",
        36 => "cp860",
        38 | 101 => "cp866",
        77 | 122 => "gbk",
        78 | 121 => "euc-kr",
        79 | 120 => "big5",
        80 | 124 => "windows-874",
        103 => "cp861",
        104 => "cp895",
        105 => "cp620",
        106 | 134 => "cp737",
        107 | 136 => "cp857",
        125 => "windows-1255",
        126 => "windows-1256",
        150 => "mac-cyrillic",
        151 => "mac-centraleurope",
        152 => "mac-greek",
        200 => "windows-1250",
        201 => "windows-1251",
        202 => "windows-1254",
        203 => "windows-1253",
        204 => "windows-1257",
        _ => return None,
    })
}

fn decode(bytes: &[u8], encoding: &str) -> Result<String, String> {
    if let Ok(index) = tables::DECODING.binary_search_by_key(&encoding, |row| row.0) {
        let table = tables::DECODING[index].1;
        return bytes
            .iter()
            .map(|&b| {
                let point = table[usize::from(b)];
                if point == 0xffff {
                    Err("ssconvert: invalid DBF character encoding\n".into())
                } else {
                    char::from_u32(u32::from(point))
                        .ok_or_else(|| "ssconvert: invalid DBF character encoding\n".into())
                }
            })
            .collect();
    }
    let decoder = encoding_rs::Encoding::for_label(encoding.as_bytes())
        .ok_or_else(|| format!("ssconvert: unsupported DBF codepage {encoding}\n"))?;
    decoder
        .decode_without_bom_handling_and_without_replacement(bytes)
        .map(|text| text.into_owned())
        .ok_or_else(|| "ssconvert: invalid DBF character encoding\n".into())
}

fn number(bytes: &[u8]) -> Value<String> {
    // gnm_strto consumes a decimal prefix, ignores trailing junk and returns
    // zero when no number is present (including an entirely blank field).
    let text = bytes
        .iter()
        .take_while(|&&b| b != 0)
        .map(|&b| char::from(b))
        .collect::<String>();
    let text = text.trim_start_matches([' ', '\t', '\n', '\r', '\x0b', '\x0c']);
    let lower = text.trim_start_matches(['+', '-']).to_ascii_lowercase();
    if lower.starts_with("inf") || lower.starts_with("nan") {
        return Value::Error("#NUM!".into());
    }
    let bytes = text.as_bytes();
    let mut end = usize::from(bytes.first().is_some_and(|b| matches!(b, b'+' | b'-')));
    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    if bytes.get(end) == Some(&b'.') {
        end += 1;
        while bytes.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
    }
    if bytes.get(end).is_some_and(|b| matches!(b, b'e' | b'E')) {
        let exponent = end;
        end += 1;
        if bytes.get(end).is_some_and(|b| matches!(b, b'+' | b'-')) {
            end += 1;
        }
        let start = end;
        while bytes.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
        if start == end {
            end = exponent;
        }
    }
    let value = text[..end].parse::<f64>().unwrap_or(0.);
    if value.is_finite() {
        Value::Number(value)
    } else {
        Value::Error("#NUM!".into())
    }
}

pub(in super::super) fn read(
    bytes: &[u8],
    budget: &ExecutionBudget,
    diagnostics: &mut String,
) -> Result<(Sheet<String>, Workbook), String> {
    budget.check_cancelled()?;
    let invalid = "ssconvert: invalid or truncated DBF file\n";
    let limit = "ssconvert: DBF workbook exceeds byte limit\n";
    if bytes.len() > budget.limits.max_input_bytes {
        return Err(limit.into());
    }
    if bytes.len() < 33
        || !matches!(
            bytes[0],
            2 | 3 | 0x30 | 0x43 | 0x63 | 0x83 | 0x8b | 0xcb | 0xf5 | 0xfb
        )
    {
        return Err(invalid.into());
    }
    let records = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let header = usize::from(u16::from_le_bytes(bytes[8..10].try_into().unwrap()));
    let width = usize::from(u16::from_le_bytes(bytes[10..12].try_into().unwrap()));
    let end = records
        .checked_mul(width)
        .and_then(|size| header.checked_add(size))
        .ok_or(invalid)?;
    if header < 33 || header > bytes.len() || width == 0 || end > bytes.len() {
        return Err(invalid.into());
    }
    let mut remaining = budget.limits.max_input_bytes;
    let mut fields = Vec::new();
    let (mut at, mut position) = (32, 1usize);
    loop {
        budget.check_cancelled()?;
        if at >= header {
            return Err(invalid.into());
        }
        if bytes[at] == 13 {
            break;
        }
        if at + 32 >= header || fields.len() == 16_384 {
            return Err(invalid.into());
        }
        let descriptor = &bytes[at..at + 32];
        let size = usize::from(descriptor[16]);
        if size == 0 || position + size > width {
            return Err(invalid.into());
        }
        if !matches!(descriptor[11], b'C' | b'N' | b'L') {
            return Err(format!(
                "ssconvert: unsupported DBF field type 0x{:02x}\n",
                descriptor[11]
            ));
        }
        if descriptor[11] == b'L' && size != 1 {
            return Err(invalid.into());
        }
        remaining = remaining.checked_sub(64).ok_or(limit)?;
        fields.push((descriptor, position..position + size));
        position += size;
        at += 32;
    }
    if fields.is_empty() {
        return Err(invalid.into());
    }
    let encoding = match codepage(bytes[29]) {
        Some(encoding) => encoding,
        None => {
            writeln!(
                diagnostics,
                "File has unknown or missing code page information ({:x})",
                bytes[29]
            )
            .unwrap();
            "iso-8859-1"
        }
    };
    // Validate support even when every record is deleted or empty.
    decode(&[], encoding)?;
    let bold = Arc::new(xlsx::Style {
        font: vec![("Bold", "1".into())],
        ..Default::default()
    });
    let mut cells = BTreeMap::new();
    let mut insert = |row, column, value, size: usize| -> Result<(), String> {
        remaining = remaining.checked_sub(256 + size * 4).ok_or(limit)?;
        cells.insert(
            (row, column),
            TypedCell {
                value,
                formula: None,
                openformula: None,
                formula_display: None,
                format: None,
                value_format: None,
                style: (row == 0).then(|| bold.clone()),
                rich_text: None,
            },
        );
        Ok(())
    };
    for (column, (descriptor, _)) in fields.iter().enumerate() {
        let name = descriptor[..10]
            .iter()
            .take_while(|&&b| b != 0)
            .map(|&b| char::from(b))
            .collect::<String>();
        insert(0, column, Some(Value::Text(name)), 10)?;
    }
    let mut row = 0;
    for record in bytes[header..end].chunks_exact(width) {
        budget.check_cancelled()?;
        match record[0] {
            b'*' => continue,
            b' ' => {}
            _ => return Err(invalid.into()),
        }
        row += 1;
        if row >= 1_048_576 {
            return Err("ssconvert: DBF row limit exceeded\n".into());
        }
        for (column, (descriptor, range)) in fields.iter().enumerate() {
            budget.check_cancelled()?;
            let raw = &record[range.clone()];
            let value = match descriptor[11] {
                b'C' => {
                    let mut end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
                    while end > 0 && matches!(raw[end - 1], 9..=13 | 32) {
                        end -= 1;
                    }
                    Some(Value::Text(decode(&raw[..end], encoding)?))
                }
                b'N' => Some(number(raw)),
                b'L' => match raw[0] {
                    b'Y' | b'y' | b'T' | b't' => Some(Value::Bool(true)),
                    b'N' | b'n' | b'F' | b'f' => Some(Value::Bool(false)),
                    b' ' | b'?' => None,
                    _ => return Err("ssconvert: invalid DBF logical value\n".into()),
                },
                _ => unreachable!(),
            };
            insert(row, column, value, raw.len())?;
        }
    }
    Ok((
        Sheet {
            name: "Sheet1".into(),
            state: "visible",
            view: vec![],
            sylk_r1c1: None,
            sylk_hide_zero: false,
            print: xlsx::Print::default(),
            filter: None,
            cells,
            rows: BTreeMap::new(),
            columns: BTreeMap::new(),
            merges: vec![],
            arrays: vec![],
            comments: vec![],
            style_regions: vec![],
            empty_headers: true,
        },
        Workbook {
            sheet_sizes: vec![(
                (row + 1).max(65536).next_power_of_two(),
                fields.len().max(256).next_power_of_two(),
            )],
            ..Default::default()
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xbase_reader_honors_cancellation_before_parsing() {
        let budget = ExecutionBudget::default();
        budget.cancel_token.cancel();
        assert_eq!(
            read(&[], &budget, &mut String::new()).err().unwrap(),
            "Execution aborted: cancelled"
        );
    }
}
