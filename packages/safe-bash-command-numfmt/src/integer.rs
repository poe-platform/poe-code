pub(crate) struct Integer {
    pub magnitude: Option<u64>,
    pub negative: bool,
    pub end: usize,
}

impl Integer {
    pub fn signed(&self) -> Option<i64> {
        let value = i64::try_from(self.magnitude?).ok()?;
        Some(if self.negative { -value } else { value })
    }
}

pub(crate) fn integer(source: &[u8], start: usize) -> Integer {
    let mut end = start;
    while matches!(source.get(end), Some(b' ' | b'\t'..=b'\r')) {
        end += 1;
    }
    let negative = source.get(end) == Some(&b'-');
    if negative || source.get(end) == Some(&b'+') {
        end += 1;
    }
    let digits = end;
    let mut magnitude = Some(0_u64);
    while let Some(&digit) = source.get(end).filter(|byte| byte.is_ascii_digit()) {
        magnitude =
            magnitude.and_then(|value| value.checked_mul(10)?.checked_add(u64::from(digit - b'0')));
        end += 1;
    }
    Integer {
        magnitude,
        negative,
        end: if end == digits { start } else { end },
    }
}

pub fn header_count(source: &[u8]) -> Option<u64> {
    let parsed = integer(source, 0);
    let value = parsed.magnitude?;
    (value != 0 && !parsed.negative && parsed.end == source.len()).then_some(value)
}

pub fn padding_width(source: &[u8]) -> Option<i64> {
    let parsed = integer(source, 0);
    let value = parsed.signed()?;
    (value != 0 && parsed.end == source.len()).then_some(value)
}
