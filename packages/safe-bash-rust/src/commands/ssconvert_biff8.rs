use super::{Workbook, xlsx};
use crate::{budget::ExecutionBudget, commands::archive::office_ods::formula};
use std::collections::BTreeMap;

const LIMIT: &str = "ssconvert: BIFF8 output exceeds byte limit\n";
const UNSUPPORTED: &str = "ssconvert: workbook exceeds BIFF8 format limits\n";

struct Records<'a> {
    bytes: Vec<u8>,
    budget: &'a ExecutionBudget,
}

impl Records<'_> {
    fn record(&mut self, kind: u16, payload: &[u8]) -> Result<usize, String> {
        self.budget.check_cancelled()?;
        if payload.len() > 8224 {
            return Err(UNSUPPORTED.into());
        }
        let end = self
            .bytes
            .len()
            .checked_add(4 + payload.len())
            .ok_or(LIMIT)?;
        if end > self.budget.limits.max_output_bytes
            || end > self.budget.limits.max_memory_bytes / 8
        {
            return Err(LIMIT.into());
        }
        let at = self.bytes.len();
        self.bytes.extend_from_slice(&kind.to_le_bytes());
        self.bytes
            .extend_from_slice(&(payload.len() as u16).to_le_bytes());
        self.bytes.extend_from_slice(payload);
        Ok(at)
    }

    fn bof(&mut self, kind: u16) -> Result<(), String> {
        self.record(0x809, &words(&[0x600, kind, 0x0dbb, 0x07cc, 0x41, 0, 6, 0]))?;
        Ok(())
    }

    // MS-XLS XLUnicodeRichExtendedString: a continuation inside characters
    // starts with a fresh width flag, while a new string starts with its length.
    fn string(&mut self, kind: &mut u16, payload: &mut Vec<u8>, value: &str) -> Result<(), String> {
        self.budget.check_cancelled()?;
        let length = value.encode_utf16().count();
        if length > 32767 {
            return Err(UNSUPPORTED.into());
        }
        let size = self
            .bytes
            .len()
            .saturating_add(payload.len() + 3 + length * 2);
        if size > self.budget.limits.max_output_bytes
            || size > self.budget.limits.max_memory_bytes / 8
        {
            return Err(LIMIT.into());
        }
        if payload.len() + 3 > 8224 {
            self.record(*kind, payload)?;
            *kind = 0x3c;
            payload.clear();
        }
        payload.extend_from_slice(&(length as u16).to_le_bytes());
        payload.push(1);
        for unit in value.encode_utf16() {
            if payload.len() + 2 > 8224 {
                self.record(*kind, payload)?;
                *kind = 0x3c;
                payload.clear();
                payload.push(1);
            }
            payload.extend_from_slice(&unit.to_le_bytes());
        }
        Ok(())
    }
}

fn words(values: &[u16]) -> Vec<u8> {
    values.iter().flat_map(|n| n.to_le_bytes()).collect()
}

pub(in super::super) fn write(
    book: &Workbook,
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    compound_file(stream(book, budget, false)?, budget)
}

pub(super) fn stream(
    book: &Workbook,
    budget: &ExecutionBudget,
    dual: bool,
) -> Result<Vec<u8>, String> {
    let mut output = Records {
        bytes: Vec::new(),
        budget,
    };
    let mut work = (budget.limits.max_memory_bytes / 4).min(budget.limits.max_input_bytes);
    if book.sheets.is_empty() || book.sheets.len() > 65535 {
        return Err(UNSUPPORTED.into());
    }
    work = work.checked_sub(book.sheets.len() * 256).ok_or(LIMIT)?;
    let names: Vec<_> = book.sheets.iter().map(|s| s.name.as_str()).collect();
    let mut strings = BTreeMap::new();
    let mut count = 0_u32;
    for sheet in &book.sheets {
        budget.check_cancelled()?;
        if sheet.name.encode_utf16().count() > 31 {
            return Err(UNSUPPORTED.into());
        }
        let sheet = sheet.typed.as_ref().ok_or(UNSUPPORTED)?;
        if !sheet.arrays.is_empty() {
            return Err("ssconvert: unsupported BIFF8 array formula\n".into());
        }
        for (&(row, col), cell) in &sheet.cells {
            budget.check_cancelled()?;
            work = work.checked_sub(64).ok_or(LIMIT)?;
            if row >= 65536 || col >= 256 {
                return Err(UNSUPPORTED.into());
            }
            if cell.formula.is_none()
                && let Some(xlsx::Value::Text(text)) = &cell.value
            {
                count = count.checked_add(1).ok_or(LIMIT)?;
                strings.insert(text.as_str(), 0_u32);
            }
        }
    }
    output.bof(5)?;
    output.record(0x161, &u16::from(dual).to_le_bytes())?;
    output.record(0x42, &1200_u16.to_le_bytes())?; // Unicode codepage
    output.record(
        0x3d,
        &words(&[
            0,
            0,
            0x3fcf,
            0x2a4e,
            0x38,
            book.properties.active_sheet as u16,
            0,
            1,
            600,
        ]),
    )?;
    output.record(0x22, &u16::from(book.properties.date1904).to_le_bytes())?;
    // A normal cell XF and its font are required even for unformatted cells.
    let mut font = words(&[200, 0, 0x7fff, 400, 0]);
    font.extend_from_slice(&[0, 0, 0, 0, 5, 0]);
    font.extend_from_slice(b"Arial");
    output.record(0x31, &font)?;
    // BIFF8 reserves XF 0..14 for styles and uses XF 15 for default cells.
    for _ in 0..15 {
        output.record(0xe0, &words(&[0, 0, 0xfff5, 0, 0, 0, 0, 0, 0, 0]))?;
    }
    output.record(0xe0, &words(&[0, 0, 1, 0, 0, 0, 0, 0, 0, 0]))?;
    output.record(0x293, &words(&[0x8000, 0]))?;

    let mut bounds = Vec::new();
    for sheet in &book.sheets {
        let mut payload = vec![0; 6];
        payload[4] = match sheet.typed.as_ref().unwrap().state {
            "hidden" => 1,
            "veryHidden" => 2,
            _ => 0,
        };
        payload.push(sheet.name.encode_utf16().count() as u8);
        payload.push(1);
        for unit in sheet.name.encode_utf16() {
            payload.extend_from_slice(&unit.to_le_bytes());
        }
        bounds.push(output.record(0x85, &payload)? + 4);
    }
    // One internal SUPBOOK and an EXTERNSHEET entry per sheet, for 3-D refs.
    output.record(0x1ae, &words(&[book.sheets.len() as u16, 0x401]))?;
    let mut refs = words(&[book.sheets.len() as u16]);
    let mut kind = 0x17;
    for index in 0..book.sheets.len() {
        if refs.len() + 6 > 8224 {
            output.record(kind, &refs)?;
            kind = 0x3c;
            refs.clear();
        }
        refs.extend_from_slice(&words(&[0, index as u16, index as u16]));
    }
    output.record(kind, &refs)?;
    let mut sst = count.to_le_bytes().to_vec();
    sst.extend_from_slice(&(strings.len() as u32).to_le_bytes());
    let mut kind = 0xfc;
    for (index, (text, slot)) in strings.iter_mut().enumerate() {
        *slot = index as u32;
        output.string(&mut kind, &mut sst, text)?;
    }
    output.record(kind, &sst)?;
    output.record(0xa, &[])?;

    for (index, sheet) in book.sheets.iter().enumerate() {
        let offset = u32::try_from(output.bytes.len()).map_err(|_| LIMIT)?;
        output.bytes[bounds[index]..bounds[index] + 4].copy_from_slice(&offset.to_le_bytes());
        output.bof(0x10)?;
        let sheet = sheet.typed.as_ref().unwrap();
        let mut dimensions = vec![0; 14];
        let rows = sheet.cells.keys().map(|&(r, _)| r + 1).max().unwrap_or(0) as u32;
        let cols = sheet.cells.keys().map(|&(_, c)| c + 1).max().unwrap_or(0) as u16;
        dimensions[4..8].copy_from_slice(&rows.to_le_bytes());
        dimensions[10..12].copy_from_slice(&cols.to_le_bytes());
        output.record(0x200, &dimensions)?;
        output.record(0x23e, &words(&[0x6b6, 0, 0, 0x40, 0, 0, 0, 0, 0]))?;
        for (&(row, col), cell) in &sheet.cells {
            budget.check_cancelled()?;
            let mut payload = words(&[row as u16, col as u16, 15]);
            if let Some(source) = &cell.formula {
                work = work
                    .checked_sub(source.len().saturating_mul(128) + 128)
                    .ok_or(LIMIT)?;
                let parsed =
                    formula::convert(true, &format!("msoxl:={source}"), false, work, true)?
                        .ok_or("ssconvert: unsupported BIFF8 formula\n")?;
                let tokens = parsed.biff8(&names, &mut work)?;
                if tokens.len() > 8192 {
                    return Err(UNSUPPORTED.into());
                }
                let special = |kind, value| [kind, 0, value, 0, 0, 0, 0xff, 0xff];
                let cached = match cell.value.as_ref() {
                    Some(xlsx::Value::Number(n)) if n.is_finite() => n.to_le_bytes(),
                    Some(xlsx::Value::Text(_)) => special(0, 0),
                    Some(xlsx::Value::Bool(b)) => special(1, u8::from(*b)),
                    Some(xlsx::Value::Error(e)) => special(
                        2,
                        formula::biff8::error_code(xlsx::error(e)).ok_or(UNSUPPORTED)?,
                    ),
                    None | Some(xlsx::Value::Empty) => special(3, 0),
                    _ => return Err(UNSUPPORTED.into()),
                };
                payload.extend_from_slice(&cached);
                payload.extend_from_slice(&[0; 6]);
                payload.extend_from_slice(&(tokens.len() as u16).to_le_bytes());
                payload.extend_from_slice(&tokens);
                output.record(6, &payload)?;
                if let Some(xlsx::Value::Text(text)) = &cell.value {
                    let mut kind = 0x207;
                    let mut payload = Vec::new();
                    output.string(&mut kind, &mut payload, text)?;
                    output.record(kind, &payload)?;
                }
            } else {
                let kind = match cell.value.as_ref() {
                    Some(xlsx::Value::Number(n)) if n.is_finite() => {
                        payload.extend_from_slice(&n.to_le_bytes());
                        0x203
                    }
                    Some(xlsx::Value::Text(text)) => {
                        payload.extend_from_slice(&strings[text.as_str()].to_le_bytes());
                        0xfd
                    }
                    Some(xlsx::Value::Bool(b)) => {
                        payload.extend_from_slice(&[u8::from(*b), 0]);
                        0x205
                    }
                    Some(xlsx::Value::Error(e)) => {
                        payload.extend_from_slice(&[
                            formula::biff8::error_code(xlsx::error(e)).ok_or(UNSUPPORTED)?,
                            1,
                        ]);
                        0x205
                    }
                    None | Some(xlsx::Value::Empty) => 0x201,
                    _ => return Err(UNSUPPORTED.into()),
                };
                output.record(kind, &payload)?;
            }
        }
        output.record(0xa, &[])?;
    }
    Ok(output.bytes)
}

// MS-CFB version 3. Pad the Workbook stream to 4096 bytes so it uses regular
// sectors; this avoids a second allocator for the mini stream. Excel permits
// padding after the final worksheet EOF.
fn compound_file(stream: Vec<u8>, budget: &ExecutionBudget) -> Result<Vec<u8>, String> {
    let data = stream.len().max(4096).div_ceil(512);
    let (mut fat, mut difat) = (0_usize, 0_usize);
    loop {
        let next = (data + 1 + fat + difat).div_ceil(128);
        let next_difat = next.saturating_sub(109).div_ceil(127);
        if (next, next_difat) == (fat, difat) {
            break;
        }
        (fat, difat) = (next, next_difat);
    }
    let size = (1 + data + 1 + fat + difat).checked_mul(512).ok_or(LIMIT)?;
    if size > budget.limits.max_output_bytes
        || size > u32::MAX as usize
        || size.saturating_add(stream.capacity()) > budget.limits.max_memory_bytes
    {
        return Err(LIMIT.into());
    }
    budget.check_cancelled()?;
    let mut bytes = vec![0; size];
    bytes[..8].copy_from_slice(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    bytes[24..34].copy_from_slice(&words(&[0x3e, 3, 0xfffe, 9, 6]));
    let put = |bytes: &mut [u8], at: usize, value: usize| {
        bytes[at..at + 4].copy_from_slice(&(value as u32).to_le_bytes());
    };
    put(&mut bytes, 44, fat);
    put(&mut bytes, 48, data);
    put(&mut bytes, 56, 4096);
    put(&mut bytes, 60, 0xffff_fffe);
    put(
        &mut bytes,
        68,
        if difat == 0 {
            0xffff_fffe
        } else {
            data + 1 + fat
        },
    );
    put(&mut bytes, 72, difat);
    for i in 0..109 {
        put(
            &mut bytes,
            76 + i * 4,
            if i < fat { data + 1 + i } else { 0xffff_ffff },
        );
    }
    bytes[512..512 + stream.len()].copy_from_slice(&stream);
    let directory = (data + 1) * 512;
    for (index, name, kind, start, length) in [
        (0, "Root Entry", 5, 0xffff_fffe, 0),
        (1, "Workbook", 2, 0, stream.len().max(4096)),
    ] {
        let at = directory + index * 128;
        for (i, unit) in name.encode_utf16().enumerate() {
            bytes[at + i * 2..at + i * 2 + 2].copy_from_slice(&unit.to_le_bytes());
        }
        bytes[at + 64..at + 66].copy_from_slice(&((name.len() as u16 + 1) * 2).to_le_bytes());
        bytes[at + 66] = kind;
        bytes[at + 67] = 1;
        put(&mut bytes, at + 68, 0xffff_ffff);
        put(&mut bytes, at + 72, 0xffff_ffff);
        put(
            &mut bytes,
            at + 76,
            if index == 0 { 1 } else { 0xffff_ffff },
        );
        put(&mut bytes, at + 116, start);
        put(&mut bytes, at + 120, length);
    }
    for i in 0..fat * 128 {
        if i % 128 == 0 {
            budget.check_cancelled()?;
        }
        let value = if i < data {
            if i + 1 == data { 0xffff_fffe } else { i + 1 }
        } else if i == data {
            0xffff_fffe
        } else if i < data + 1 + fat {
            0xffff_fffd
        } else if i < data + 1 + fat + difat {
            0xffff_fffc
        } else {
            0xffff_ffff
        };
        put(&mut bytes, (data + 2) * 512 + i * 4, value);
    }
    for i in 0..difat {
        budget.check_cancelled()?;
        let at = (data + 2 + fat + i) * 512;
        for entry in 0..127 {
            let index = 109 + i * 127 + entry;
            put(
                &mut bytes,
                at + entry * 4,
                if index < fat {
                    data + 1 + index
                } else {
                    0xffff_ffff
                },
            );
        }
        put(
            &mut bytes,
            at + 508,
            if i + 1 < difat {
                data + 2 + fat + i
            } else {
                0xffff_fffe
            },
        );
    }
    Ok(bytes)
}
