use std::ops::Range;

#[derive(Debug, PartialEq)]
pub struct FieldWidth {
    pub skip: u32,
    pub width: u32,
}

impl FieldWidth {
    pub fn range(&self, cursor: &mut usize, length: usize) -> Option<Range<usize>> {
        if *cursor >= length {
            return None;
        }
        let start = cursor.saturating_add(self.skip as usize).min(length);
        let end = start.saturating_add(self.width as usize).min(length);
        *cursor = end;
        Some(start..end)
    }
}

fn amount(source: &[u8], cursor: &mut usize) -> Option<u32> {
    while matches!(source.get(*cursor), Some(b' ' | b'\t'..=b'\r')) {
        *cursor += 1;
    }
    if source.get(*cursor) == Some(&b'+') {
        *cursor += 1;
    }
    let start = *cursor;
    let mut value = 0_u32;
    while let Some(&digit) = source.get(*cursor).filter(|digit| digit.is_ascii_digit()) {
        value = value.checked_mul(10)?.checked_add(u32::from(digit - b'0'))?;
        *cursor += 1;
    }
    (*cursor > start && value > 0).then_some(value)
}

pub fn scan_width(source: &[u8], cursor: &mut usize) -> Result<Option<FieldWidth>, &'static str> {
    let invalid = "invalid FIELDWIDTHS value";
    while matches!(source.get(*cursor), Some(b' ' | b'\t')) {
        *cursor += 1;
    }
    if *cursor == source.len() {
        return Ok(None);
    }
    let mut skip = 0;
    let mut width = 0;
    let mut remainder = source.get(*cursor) == Some(&b'*');
    if !remainder {
        width = amount(source, cursor).ok_or(invalid)?;
        if source.get(*cursor) == Some(&b':') {
            skip = width;
            *cursor += 1;
            if matches!(source.get(*cursor), Some(b' ' | b'\t')) {
                return Err(invalid);
            }
            remainder = source.get(*cursor) == Some(&b'*');
            if !remainder {
                width = amount(source, cursor).ok_or(invalid)?;
            }
        }
    }
    if remainder {
        width = u32::MAX;
        *cursor += 1;
        if !source[*cursor..].iter().all(|byte| matches!(byte, b' ' | b'\t')) {
            return Err(invalid);
        }
    } else if !matches!(source.get(*cursor), None | Some(b' ' | b'\t')) {
        return Err(invalid);
    }
    Ok(Some(FieldWidth { skip, width }))
}
