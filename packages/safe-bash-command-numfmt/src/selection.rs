pub fn unit_size(source: &[u8]) -> Option<u64> {
    if source.is_empty() {
        return None;
    }
    let mut cursor = 0;
    while matches!(source.get(cursor), Some(b' ' | b'\t'..=b'\r')) {
        cursor += 1;
    }
    if source.get(cursor) == Some(&b'+') {
        cursor += 1;
    }
    let start = cursor;
    let mut value = 0_u64;
    while let Some(&digit) = source.get(cursor).filter(|digit| digit.is_ascii_digit()) {
        value = value
            .checked_mul(10)?
            .checked_add(u64::from(digit - b'0'))?;
        cursor += 1;
    }
    if cursor == start {
        if cursor != 0 {
            return None;
        }
        value = 1;
    }
    let suffix = &source[cursor..];
    if !suffix.is_empty() {
        let (prefix, base) = match suffix {
            [prefix] => (*prefix, 1000_u64),
            [prefix, b'i'] => (*prefix, 1024_u64),
            _ => return None,
        };
        let exponent = b"KMGTPEZYRQ".iter().position(|&byte| byte == prefix)? + 1;
        value = value.checked_mul(base.checked_pow(exponent as u32)?)?;
    }
    (value != 0).then_some(value)
}

#[derive(Debug, PartialEq, Eq)]
pub enum FieldError<'a> {
    InvalidRange,
    NumberedFromOne,
    DecreasingRange,
    TooLarge(&'a [u8]),
    InvalidValue(&'a [u8]),
    Limit,
}

pub fn field_ranges(source: &[u8], max_ranges: usize) -> Result<Vec<(u64, u64)>, FieldError<'_>> {
    let mut ranges = Vec::new();
    let mut initial = 1;
    let mut value = 0_u64;
    let mut dash = false;
    let mut left = false;
    let mut right = false;
    let mut digits_start = 0;
    for offset in 0..=source.len() {
        match source.get(offset) {
            Some(b'-') => {
                if dash {
                    return Err(FieldError::InvalidRange);
                }
                if left && value == 0 {
                    return Err(FieldError::NumberedFromOne);
                }
                dash = true;
                initial = if left { value } else { 1 };
                value = 0;
            }
            None | Some(b',' | b' ' | b'\t') => {
                let range = if dash {
                    if right && value < initial {
                        return Err(FieldError::DecreasingRange);
                    }
                    (initial, if right { value } else { u64::MAX })
                } else {
                    if value == 0 {
                        return Err(FieldError::NumberedFromOne);
                    }
                    (value, value)
                };
                if ranges.len() == max_ranges {
                    return Err(FieldError::Limit);
                }
                ranges.push(range);
                value = 0;
                dash = false;
                left = false;
                right = false;
            }
            Some(byte) if byte.is_ascii_digit() => {
                if offset == 0 || !source[offset - 1].is_ascii_digit() {
                    digits_start = offset;
                }
                if dash {
                    right = true;
                } else {
                    left = true;
                }
                let next = value
                    .checked_mul(10)
                    .and_then(|value| value.checked_add(u64::from(byte - b'0')));
                let Some(next) = next.filter(|&value| value < u64::MAX) else {
                    let mut end = offset + 1;
                    while source.get(end).is_some_and(u8::is_ascii_digit) {
                        end += 1;
                    }
                    return Err(FieldError::TooLarge(&source[digits_start..end]));
                };
                value = next;
            }
            Some(_) => return Err(FieldError::InvalidValue(&source[offset..])),
        }
    }
    ranges.sort_unstable_by_key(|range| range.0);
    ranges.dedup_by(|range, previous| {
        if range.0 <= previous.1 {
            previous.1 = previous.1.max(range.1);
            true
        } else {
            false
        }
    });
    Ok(ranges)
}
