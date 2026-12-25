//! Excel 5.0/95: bounded BIFF5 records in an in-memory CFB Book stream.
use super::{Workbook, xlsx};
use crate::{budget::ExecutionBudget, commands::archive::office_ods::formula::biff7};

const LIMIT: &str = "ssconvert: BIFF7 output exceeds byte limit\n";

struct Records<'a> {
    bytes: Vec<u8>,
    budget: &'a ExecutionBudget,
}

impl Records<'_> {
    fn record(&mut self, id: u16, payload: &[u8]) -> Result<usize, String> {
        self.budget.tick_loop()?;
        if payload.len() > 2080 {
            return Err("ssconvert: BIFF7 record exceeds limit\n".into());
        }
        let end = self.bytes.len().saturating_add(payload.len() + 4);
        if end > self.budget.limits.max_output_bytes
            || end > self.budget.limits.max_memory_bytes / 4
        {
            return Err(LIMIT.into());
        }
        let at = self.bytes.len();
        self.bytes.extend(id.to_le_bytes());
        self.bytes.extend((payload.len() as u16).to_le_bytes());
        self.bytes.extend(payload);
        Ok(at)
    }
}

pub(in super::super) fn write(
    book: &Workbook,
    selected: &[usize],
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    compound(stream(book, selected, budget)?, budget)
}

pub(super) fn stream(
    book: &Workbook,
    selected: &[usize],
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    let mut records = Records {
        bytes: Vec::new(),
        budget,
    };
    let mut work = budget
        .limits
        .max_input_bytes
        .min(budget.limits.max_memory_bytes / 4);
    let text_limit = 65535
        .min(budget.limits.max_output_bytes)
        .min(budget.limits.max_memory_bytes / 4);
    if selected.is_empty() || selected.len() > 65535 {
        return Err("ssconvert: BIFF7 sheet count exceeds limit\n".into());
    }
    records.record(0x809, &[0, 5, 5, 0, 0x6c, 9, 0xc9, 7])?;
    records.record(0x42, &1252_u16.to_le_bytes())?;
    records.record(0x22, &u16::from(book.properties.date1904).to_le_bytes())?;
    records.record(
        0x3d,
        &[
            0, 0, 0, 0, 0xcf, 0x3f, 0x4e, 0x2a, 0x38, 0, 0, 0, 0, 0, 1, 0, 0x58, 2,
        ],
    )?;
    // Excel reserves XF 0..14 for styles and uses XF 15 for default cells.
    let mut font = vec![200, 0, 0, 0, 0xff, 0x7f, 0x90, 1, 0, 0, 0, 0, 0, 0, 5];
    font.extend(b"Arial");
    records.record(0x31, &font)?;
    for _ in 0..15 {
        records.record(
            0xe0,
            &[
                0, 0, 0, 0, 0xf5, 0xff, 0x20, 0xfc, 0x40, 0x20, 0, 0, 0, 0, 0, 0,
            ],
        )?;
    }
    records.record(
        0xe0,
        &[0, 0, 0, 0, 1, 0, 0x20, 0xfc, 0x40, 0x20, 0, 0, 0, 0, 0, 0],
    )?;
    let mut bounds = Vec::new();
    for &index in selected {
        budget.check_cancelled()?;
        work = work.checked_sub(1).ok_or(LIMIT)?;
        let sheet = &book.sheets[index];
        let name = biff7::text(&sheet.name, 31)?;
        if name.is_empty() {
            return Err("ssconvert: empty BIFF7 sheet name\n".into());
        }
        let mut bound = vec![0; 6];
        bound.push(name.len() as u8);
        bound.extend(name);
        bounds.push(records.record(0x85, &bound)?);
    }
    records.record(10, &[])?;
    for (&index, bound) in selected.iter().zip(bounds) {
        budget.check_cancelled()?;
        let offset = u32::try_from(records.bytes.len()).map_err(|_| LIMIT)?;
        records.bytes[bound + 4..bound + 8].copy_from_slice(&offset.to_le_bytes());
        records.record(0x809, &[0, 5, 16, 0, 0x6c, 9, 0xc9, 7])?;
        records.record(0xd, &[1, 0])?;
        records.record(0xf, &[1, 0])?;
        let sheet = book.sheets[index]
            .typed
            .as_ref()
            .ok_or("ssconvert: missing BIFF7 cell data\n")?;
        if !sheet.arrays.is_empty() {
            return Err("ssconvert: unsupported BIFF7 array formula\n".into());
        }
        let mut dimensions = [0; 10];
        let mut end_row = 0;
        let mut end_column = 0;
        for &(row, column) in sheet.cells.keys() {
            budget.tick_loop()?;
            work = work.checked_sub(1).ok_or(LIMIT)?;
            if row >= 16384 || column >= 256 {
                return Err("ssconvert: BIFF7 sheet exceeds 16384 rows or 256 columns\n".into());
            }
            end_row = end_row.max(row + 1);
            end_column = end_column.max(column + 1);
        }
        dimensions[2..4].copy_from_slice(&(end_row as u16).to_le_bytes());
        dimensions[6..8].copy_from_slice(&(end_column as u16).to_le_bytes());
        records.record(0x200, &dimensions)?;
        for (&(row, column), cell) in &sheet.cells {
            budget.check_cancelled()?;
            let mut data = Vec::from((row as u16).to_le_bytes());
            data.extend((column as u16).to_le_bytes());
            data.extend([15, 0]);
            let value = cell.value.as_ref().unwrap_or(&xlsx::Value::Empty);
            if let Some(formula) = &cell.formula {
                let tokens = biff7::compile(formula, &mut work)?;
                match value {
                    xlsx::Value::Number(n) => data.extend(n.to_le_bytes()),
                    _ => {
                        let (kind, value) = match value {
                            xlsx::Value::Text(_) => (0, 0),
                            xlsx::Value::Bool(b) => (1, u8::from(*b)),
                            xlsx::Value::Error(e) => (
                                2,
                                biff7::error(e).ok_or("ssconvert: unsupported BIFF7 error\n")?,
                            ),
                            _ => (3, 0),
                        };
                        data.extend([kind, 0, value, 0, 0, 0, 255, 255]);
                    }
                }
                data.extend([0; 6]);
                data.extend((tokens.len() as u16).to_le_bytes());
                data.extend(tokens);
                records.record(6, &data)?;
                if let xlsx::Value::Text(text) = value {
                    let text = biff7::text(text, text_limit)?;
                    let mut data = Vec::from((text.len() as u16).to_le_bytes());
                    data.extend(text);
                    for (index, part) in data.chunks(2080).enumerate() {
                        records.record(if index == 0 { 0x207 } else { 0x3c }, part)?;
                    }
                }
            } else {
                let id = match value {
                    xlsx::Value::Number(n) => {
                        data.extend(n.to_le_bytes());
                        0x203
                    }
                    xlsx::Value::Text(s) => {
                        let text = biff7::text(s, text_limit)?;
                        data.extend((text.len() as u16).to_le_bytes());
                        data.extend(text);
                        0x204
                    }
                    xlsx::Value::Bool(b) => {
                        data.extend([u8::from(*b), 0]);
                        0x205
                    }
                    xlsx::Value::Error(e) => {
                        data.extend([
                            biff7::error(e).ok_or("ssconvert: unsupported BIFF7 error\n")?,
                            1,
                        ]);
                        0x205
                    }
                    xlsx::Value::Empty => 0x201,
                };
                for (index, part) in data.chunks(2080).enumerate() {
                    records.record(if index == 0 { id } else { 0x3c }, part)?;
                }
            }
        }
        records.record(0x23e, &[0xb6, 6, 0, 0, 0, 0, 0x40, 0, 0, 0])?;
        records.record(10, &[])?;
    }
    Ok(records.bytes)
}

fn compound(stream: Vec<u8>, budget: &ExecutionBudget) -> Result<Vec<u8>, String> {
    // A stream of at least 4096 bytes uses regular sectors, so no mini FAT is needed.
    let sectors = stream.len().max(4096).div_ceil(512);
    let fats = (sectors + 1).div_ceil(127);
    if fats > 109 {
        return Err("ssconvert: BIFF7 compound file exceeds FAT limit\n".into());
    }
    let length = (sectors + fats + 2).checked_mul(512).ok_or(LIMIT)?;
    if length > budget.limits.max_output_bytes || length > budget.limits.max_memory_bytes / 4 {
        return Err(LIMIT.into());
    }
    budget.check_cancelled()?;
    let mut out = vec![0; length];
    out[..8].copy_from_slice(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    out[24..32].copy_from_slice(&[0x3e, 0, 3, 0, 0xfe, 0xff, 9, 0]);
    out[32] = 6;
    out[44..48].copy_from_slice(&(fats as u32).to_le_bytes());
    out[48..52].copy_from_slice(&(sectors as u32).to_le_bytes());
    out[56..60].copy_from_slice(&4096_u32.to_le_bytes());
    out[60..64].copy_from_slice(&0xffff_fffe_u32.to_le_bytes());
    out[68..72].copy_from_slice(&0xffff_fffe_u32.to_le_bytes());
    out[76..512].fill(255);
    for i in 0..fats {
        out[76 + i * 4..80 + i * 4].copy_from_slice(&((sectors + 1 + i) as u32).to_le_bytes());
    }
    out[512..512 + stream.len()].copy_from_slice(&stream);
    let directory = (sectors + 1) * 512;
    for (i, name, kind, child, start, size) in [
        (0, "Root Entry", 5, 1, 0xffff_fffe, 0_u64),
        (1, "Book", 2, 0xffff_ffff, 0, stream.len().max(4096) as u64),
    ] {
        let entry = &mut out[directory + i * 128..directory + (i + 1) * 128];
        for (at, ch) in name.encode_utf16().enumerate() {
            entry[at * 2..at * 2 + 2].copy_from_slice(&ch.to_le_bytes());
        }
        entry[64..66].copy_from_slice(&((name.len() as u16 + 1) * 2).to_le_bytes());
        entry[66] = kind;
        entry[67] = 1;
        entry[68..76].fill(255);
        entry[76..80].copy_from_slice(&u32::to_le_bytes(child));
        entry[116..120].copy_from_slice(&u32::to_le_bytes(start));
        entry[120..128].copy_from_slice(&size.to_le_bytes());
    }
    let table = &mut out[(sectors + 2) * 512..];
    table.fill(255);
    for i in 0..sectors + 1 + fats {
        let next = if i < sectors - 1 {
            (i + 1) as u32
        } else if i <= sectors {
            0xffff_fffe
        } else {
            0xffff_fffd
        };
        table[i * 4..i * 4 + 4].copy_from_slice(&next.to_le_bytes());
    }
    Ok(out)
}
