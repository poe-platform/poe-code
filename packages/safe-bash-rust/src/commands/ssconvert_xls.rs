// MS-XLS BIFF5/8 data import. All reads and allocations are bounded by the caller.
use super::xlsx::{self, Sheet, TypedCell, Value, Workbook};
use crate::ExecutionBudget;
use std::collections::BTreeMap;
#[path = "ssconvert_xls_cfb.rs"]
mod cfb;
#[path = "ssconvert_xls_formula.rs"]
mod formula;
const INVALID: &str = "ssconvert: invalid or truncated XLS file\n";
const LIMIT: &str = "ssconvert: XLS workbook exceeds byte limit\n";

struct State<'a> {
    budget: &'a ExecutionBudget,
    remaining: usize,
    memory: std::sync::Arc<crate::budget::alloc::AllocationScope>,
}
impl State<'_> {
    fn charge(&mut self, size: usize) -> Result<(), String> {
        self.budget.tick_loop()?;
        self.memory.reserve(size.checked_mul(2).ok_or(LIMIT)?)?;
        self.remaining = self.remaining.checked_sub(size).ok_or(LIMIT)?;
        Ok(())
    }
}
fn u16_at(bytes: &[u8], at: usize) -> Result<u16, String> {
    let data = bytes
        .get(at..at.checked_add(2).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    Ok(u16::from_le_bytes(data.try_into().unwrap()))
}
fn u32_at(bytes: &[u8], at: usize) -> Result<u32, String> {
    let data = bytes
        .get(at..at.checked_add(4).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    Ok(u32::from_le_bytes(data.try_into().unwrap()))
}
fn number(bytes: &[u8], at: usize) -> Result<Value<String>, String> {
    let data = bytes
        .get(at..at.checked_add(8).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    let n = f64::from_le_bytes(data.try_into().unwrap());
    Ok(if n.is_finite() {
        Value::Number(n)
    } else {
        Value::Error("#NUM!".into())
    })
}
fn rk(bits: u32) -> Value<String> {
    let n = if bits & 2 != 0 {
        f64::from((bits as i32) >> 2)
    } else {
        f64::from_bits(u64::from(bits & !3) << 32)
    };
    if n.is_finite() {
        Value::Number(if bits & 1 != 0 { n / 100. } else { n })
    } else {
        Value::Error("#NUM!".into())
    }
}
fn error(code: u8) -> Result<&'static str, String> {
    Ok(match code {
        0 => "#NULL!",
        7 => "#DIV/0!",
        15 => "#VALUE!",
        23 => "#REF!",
        29 => "#NAME?",
        36 => "#NUM!",
        42 => "#N/A",
        _ => return Err(INVALID.into()),
    })
}

pub(super) fn probe(bytes: &[u8]) -> bool {
    bytes.starts_with(cfb::SIGNATURE)
        || bytes.starts_with(b"\x09\x08") && matches!(u16_at(bytes, 4), Ok(0x500 | 0x600))
}

struct Record<'a> {
    at: usize,
    kind: u16,
    data: &'a [u8],
}
fn records<'a>(bytes: &'a [u8], state: &mut State<'_>) -> Result<Vec<Record<'a>>, String> {
    let mut result = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        state.budget.tick_loop()?;
        if bytes[at] == 0 && bytes[at..].iter().all(|b| *b == 0) {
            break;
        }
        let kind = u16_at(bytes, at)?;
        let length = usize::from(u16_at(bytes, at + 2)?);
        let data = bytes.get(at + 4..at + 4 + length).ok_or(INVALID)?;
        state.charge(32)?;
        result.push(Record { at, kind, data });
        at += 4 + length;
    }
    Ok(result)
}

// BIFF Unicode strings can switch character width at CONTINUE boundaries.
struct Strings<'a> {
    parts: Vec<&'a [u8]>,
    part: usize,
    at: usize,
}
impl<'a> Strings<'a> {
    fn byte(&mut self) -> Result<u8, String> {
        while self
            .parts
            .get(self.part)
            .is_some_and(|p| self.at == p.len())
        {
            self.part += 1;
            self.at = 0;
        }
        let byte = *self
            .parts
            .get(self.part)
            .and_then(|p| p.get(self.at))
            .ok_or(INVALID)?;
        self.at += 1;
        Ok(byte)
    }
    fn short(&mut self) -> Result<u16, String> {
        Ok(u16::from_le_bytes([self.byte()?, self.byte()?]))
    }
    fn long(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes([
            self.byte()?,
            self.byte()?,
            self.byte()?,
            self.byte()?,
        ]))
    }
    fn text(&mut self, count: usize, state: &mut State<'_>) -> Result<String, String> {
        let flags = self.byte()?;
        if flags & !0x0d != 0 {
            return Err(INVALID.into());
        }
        let runs = if flags & 8 != 0 {
            usize::from(self.short()?)
        } else {
            0
        };
        let extension = if flags & 4 != 0 {
            self.long()? as usize
        } else {
            0
        };
        state.charge(count.checked_mul(6).ok_or(LIMIT)? + 32)?;
        let mut units = Vec::with_capacity(count);
        let mut wide = flags & 1 != 0;
        for _ in 0..count {
            state.budget.tick_loop()?;
            if self
                .parts
                .get(self.part)
                .is_some_and(|p| self.at == p.len())
            {
                let width = self.byte()?;
                if width > 1 {
                    return Err(INVALID.into());
                }
                wide = width != 0;
            }
            units.push(if wide {
                if self
                    .parts
                    .get(self.part)
                    .is_none_or(|part| part.len() - self.at < 2)
                {
                    return Err(INVALID.into());
                }
                self.short()?
            } else {
                u16::from(self.byte()?)
            });
        }
        let skip = runs
            .checked_mul(4)
            .and_then(|n| n.checked_add(extension))
            .ok_or(INVALID)?;
        // Bound work even when a corrupt extension advertises billions of bytes.
        if skip > state.budget.limits.max_input_bytes {
            return Err(LIMIT.into());
        }
        for _ in 0..skip {
            state.budget.tick_loop()?;
            self.byte()?;
        }
        String::from_utf16(&units).map_err(|_| INVALID.into())
    }
}
fn legacy(bytes: &[u8], codepage: u16, state: &mut State<'_>) -> Result<String, String> {
    state.charge(bytes.len().checked_mul(4).ok_or(LIMIT)?)?;
    let label = match codepage {
        1250..=1258 => format!("windows-{codepage}"),
        932 => "shift_jis".into(),
        936 => "gbk".into(),
        949 => "euc-kr".into(),
        950 => "big5".into(),
        10000 => "macintosh".into(),
        65001 => "utf-8".into(),
        _ => return Err(format!("ssconvert: unsupported XLS codepage {codepage}\n")),
    };
    encoding_rs::Encoding::for_label(label.as_bytes())
        .and_then(|e| e.decode_without_bom_handling_and_without_replacement(bytes))
        .map(|s| s.into_owned())
        .ok_or_else(|| INVALID.into())
}
fn string(
    data: &[u8],
    short_count: bool,
    unicode: bool,
    codepage: u16,
    state: &mut State<'_>,
) -> Result<String, String> {
    let count = if short_count {
        usize::from(*data.first().ok_or(INVALID)?)
    } else {
        usize::from(u16_at(data, 0)?)
    };
    let at = if short_count { 1 } else { 2 };
    if unicode {
        Strings {
            parts: vec![data],
            part: 0,
            at,
        }
        .text(count, state)
    } else {
        legacy(data.get(at..at + count).ok_or(INVALID)?, codepage, state)
    }
}

pub(in super::super) fn read(
    bytes: &[u8],
    budget: &ExecutionBudget,
) -> Result<(Vec<Sheet<String>>, Workbook), String> {
    budget.check_cancelled()?;
    if bytes.len() > budget.limits.max_input_bytes {
        return Err(LIMIT.into());
    }
    let mut state = State {
        budget,
        remaining: budget.limits.max_input_bytes,
        memory: budget.alloc_guard.scope(),
    };
    let decoded;
    let bytes = if bytes.starts_with(cfb::SIGNATURE) {
        decoded = cfb::workbook(bytes, &mut state)?;
        decoded.as_slice()
    } else {
        bytes
    };
    let records = records(bytes, &mut state)?;
    let first = records.first().ok_or(INVALID)?;
    let revision = u16_at(first.data, 0)?;
    if first.kind != 0x809 || !matches!(revision, 0x500 | 0x600) {
        return Err(INVALID.into());
    }
    let unicode = revision == 0x600;
    let mut codepage = 1252;
    let mut book = Workbook::default();
    let mut shared = Vec::new();
    let mut sheets = Vec::new();
    let mut bindings = Vec::new();
    let mut formats = BTreeMap::new();
    let mut xfs = Vec::new();
    if u16_at(first.data, 2)? == 0x10 {
        bindings.push((0, "Sheet1".into(), "visible"));
    } else if u16_at(first.data, 2)? == 5 {
        let mut ended = false;
        let mut index = 1;
        while let Some(record) = records.get(index) {
            budget.tick_loop()?;
            let data = record.data;
            match record.kind {
                0x0a => {
                    ended = true;
                    break;
                }
                0x809 => return Err(INVALID.into()),
                0x2f => return Err("ssconvert: encrypted XLS is unsupported\n".into()),
                0x42 => codepage = u16_at(data, 0)?,
                0x22 => book.date1904 = u16_at(data, 0)? != 0,
                0x85 => {
                    let offset = u32_at(data, 0)? as usize;
                    let visibility = *data.get(4).ok_or(INVALID)?;
                    if *data.get(5).ok_or(INVALID)? != 0 {
                        return Err("ssconvert: unsupported XLS sheet type\n".into());
                    }
                    let name = string(
                        data.get(6..).ok_or(INVALID)?,
                        true,
                        unicode,
                        codepage,
                        &mut state,
                    )?;
                    state.charge(512)?;
                    let visibility = match visibility {
                        0 => "visible",
                        1 => "hidden",
                        2 => "veryHidden",
                        _ => return Err(INVALID.into()),
                    };
                    if bindings
                        .iter()
                        .any(|(at, existing, _)| *at == offset || *existing == name)
                    {
                        return Err(INVALID.into());
                    }
                    bindings.push((offset, name, visibility));
                }
                0xe0 => {
                    state.charge(2)?;
                    xfs.push(u16_at(data, 2)?);
                }
                0x41e => {
                    let id = u16_at(data, 0)?;
                    let format = string(&data[2..], !unicode, unicode, codepage, &mut state)?;
                    state.charge(64)?;
                    formats.insert(id, format);
                }
                0xfc if unicode => {
                    if !shared.is_empty() {
                        return Err(INVALID.into());
                    }
                    let count = u32_at(data, 4)? as usize;
                    state.charge(count.checked_mul(24).ok_or(LIMIT)?)?;
                    let mut parts = vec![data];
                    while records.get(index + 1).is_some_and(|r| r.kind == 0x3c) {
                        index += 1;
                        state.charge(16)?;
                        parts.push(records[index].data);
                    }
                    let mut strings = Strings {
                        parts,
                        part: 0,
                        at: 8,
                    };
                    for _ in 0..count {
                        let length = usize::from(strings.short()?);
                        shared.push(strings.text(length, &mut state)?);
                    }
                }
                _ => {}
            }
            index += 1;
        }
        if !ended {
            return Err(INVALID.into());
        }
    } else {
        return Err(INVALID.into());
    }
    if bindings.is_empty() {
        return Err(INVALID.into());
    }
    for (offset, name, visibility) in bindings {
        budget.check_cancelled()?;
        let index = records
            .binary_search_by_key(&offset, |r| r.at)
            .map_err(|_| INVALID)?;
        let header = &records[index];
        if header.kind != 0x809
            || u16_at(header.data, 0)? != revision
            || u16_at(header.data, 2)? != 0x10
        {
            return Err(INVALID.into());
        }
        let mut sheet = Sheet {
            name,
            state: visibility,
            view: vec![],
            sylk_r1c1: None,
            sylk_hide_zero: false,
            print: xlsx::Print::default(),
            filter: None,
            cells: BTreeMap::new(),
            rows: BTreeMap::new(),
            columns: BTreeMap::new(),
            merges: vec![],
            arrays: vec![],
            comments: vec![],
            style_regions: vec![],
            empty_headers: true,
        };
        let mut ended = false;
        let mut pending_string = None;
        for record in &records[index + 1..] {
            budget.tick_loop()?;
            let data = record.data;
            if record.kind == 0x0a {
                ended = true;
                break;
            }
            if record.kind == 0x809 {
                return Err(INVALID.into());
            }
            if record.kind == 0x2f {
                return Err("ssconvert: encrypted XLS is unsupported\n".into());
            }
            if record.kind == 0x207 {
                let coordinate = pending_string.take().ok_or(INVALID)?;
                let text = string(data, false, unicode, codepage, &mut state)?;
                sheet.cells.get_mut(&coordinate).ok_or(INVALID)?.value = Some(Value::Text(text));
                continue;
            }
            if !matches!(record.kind, 0x203 | 0x204 | 0x205 | 0xfd | 0x27e | 0xbd | 6) {
                continue;
            }
            if pending_string.is_some() {
                return Err(INVALID.into());
            }
            let row = usize::from(u16_at(data, 0)?);
            let first_column = usize::from(u16_at(data, 2)?);
            let last_column = if record.kind == 0xbd {
                usize::from(u16_at(data, data.len().checked_sub(2).ok_or(INVALID)?)?)
            } else {
                first_column
            };
            if last_column < first_column || last_column >= 256 {
                return Err(INVALID.into());
            }
            if record.kind == 0xbd && data.len() != 6 + (last_column - first_column + 1) * 6 {
                return Err(INVALID.into());
            }
            for column in first_column..=last_column {
                state.charge(256)?;
                let mut formula = None;
                let value = match record.kind {
                    0x203 => number(data, 6)?,
                    0x27e => rk(u32_at(data, 6)?),
                    0xbd => rk(u32_at(data, 6 + (column - first_column) * 6)?),
                    0x204 => Value::Text(string(
                        data.get(6..).ok_or(INVALID)?,
                        false,
                        unicode,
                        codepage,
                        &mut state,
                    )?),
                    0xfd => {
                        let text = shared.get(u32_at(data, 6)? as usize).ok_or(INVALID)?;
                        state.charge(text.len())?;
                        Value::Text(text.clone())
                    }
                    0x205 => {
                        let value = *data.get(6).ok_or(INVALID)?;
                        match data.get(7) {
                            Some(0) if value <= 1 => Value::Bool(value != 0),
                            Some(1) => Value::Error(error(value)?.into()),
                            _ => return Err(INVALID.into()),
                        }
                    }
                    6 => {
                        let size = usize::from(u16_at(data, 20)?);
                        let tokens = data.get(22..22 + size).ok_or(INVALID)?;
                        formula = Some(formula::read(tokens, unicode, codepage, &mut state)?);
                        if u16_at(data, 12)? == 0xffff {
                            match data[6] {
                                0 => {
                                    pending_string = Some((row, column));
                                    Value::Empty
                                }
                                1 if data[8] <= 1 => Value::Bool(data[8] != 0),
                                2 => Value::Error(error(data[8])?.into()),
                                3 => Value::Text(String::new()),
                                _ => return Err(INVALID.into()),
                            }
                        } else {
                            number(data, 6)?
                        }
                    }
                    _ => unreachable!(),
                };
                let xf = usize::from(u16_at(
                    data,
                    4 + if record.kind == 0xbd {
                        (column - first_column) * 6
                    } else {
                        0
                    },
                )?);
                let format = xfs.get(xf).and_then(|id| {
                    formats.get(id).map(String::as_str).or_else(|| {
                        crate::commands::archive::office::dates::builtin(usize::from(*id))
                    })
                });
                if let Some(format) = format {
                    state.charge(format.len())?;
                }
                sheet.cells.insert(
                    (row, column),
                    TypedCell {
                        value: Some(value),
                        formula,
                        openformula: None,
                        formula_display: None,
                        format: format.map(str::to_owned),
                        value_format: None,
                        style: None,
                        rich_text: None,
                    },
                );
            }
        }
        if !ended || pending_string.is_some() {
            return Err(INVALID.into());
        }
        // The existing exporter also materializes row vectors. Admit their sparse
        // coordinate expansion before returning any workbook to that layer.
        if let Some((&(row, _), _)) = sheet.cells.last_key_value() {
            state.charge((row + 1) * std::mem::size_of::<Vec<String>>())?;
        }
        let mut previous = None;
        for &(row, column) in sheet.cells.keys().rev() {
            if previous != Some(row) {
                state.charge((column + 1) * std::mem::size_of::<String>())?;
                previous = Some(row);
            }
        }
        book.sheet_sizes.push((65536, 256));
        sheets.push(sheet);
    }
    Ok((sheets, book))
}
