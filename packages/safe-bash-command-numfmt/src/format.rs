#[derive(Debug, PartialEq, Eq)]
pub enum FormatError {
    MissingDirective,
    WidthOverflow,
    EndsInPercent,
    Precision,
    Directive,
    MultipleDirectives,
}

#[derive(Debug, Default)]
pub struct Format {
    pub error: Option<FormatError>,
    pub width: i64,
    pub zero: bool,
    pub grouping: bool,
    pub precision: Option<u64>,
    pub prefix: usize,
    pub suffix: usize,
}

fn integer(source: &[u8], offset: &mut usize) -> Option<i64> {
    let start = *offset;
    while matches!(source.get(*offset), Some(b' ' | b'\t'..=b'\r')) {
        *offset += 1;
    }
    let negative = source.get(*offset) == Some(&b'-');
    if negative || source.get(*offset) == Some(&b'+') {
        *offset += 1;
    }
    let digits = *offset;
    let mut value = Some(0_i64);
    while let Some(&digit) = source.get(*offset).filter(|byte| byte.is_ascii_digit()) {
        value = value.and_then(|value| value.checked_mul(10)?.checked_add(i64::from(digit - b'0')));
        *offset += 1;
    }
    if *offset == digits {
        *offset = start;
    }
    value.map(|value| if negative { -value } else { value })
}

// Width metadata survives later errors so callers can preserve GNU's warning order.
pub fn parse_format(source: &[u8]) -> Format {
    let mut parsed = Format::default();
    parsed.error = (|| -> Result<(), FormatError> {
        let mut offset = 0;
        let mut prefix = 0;
        while !(source.get(offset) == Some(&b'%') && source.get(offset + 1) != Some(&b'%')) {
            let Some(byte) = source.get(offset) else {
                return Err(FormatError::MissingDirective);
            };
            offset += if *byte == b'%' { 2 } else { 1 };
            prefix += 1;
        }
        offset += 1;
        let mut zero = false;
        let mut grouping = false;
        loop {
            match source.get(offset) {
                Some(b' ') => (),
                Some(b'\'') => grouping = true,
                Some(b'0') => zero = true,
                _ => break,
            }
            offset += 1;
        }
        let width = integer(source, &mut offset).ok_or(FormatError::WidthOverflow)?;
        parsed.width = width;
        parsed.zero = zero;
        if offset == source.len() {
            return Err(FormatError::EndsInPercent);
        }
        let precision = if source.get(offset) == Some(&b'.') {
            offset += 1;
            let first = source.get(offset);
            let value = integer(source, &mut offset).ok_or(FormatError::Precision)?;
            if value < 0 || matches!(first, Some(b' ' | b'\t' | b'+')) {
                return Err(FormatError::Precision);
            }
            Some(value as u64)
        } else {
            None
        };
        if source.get(offset) != Some(&b'f') {
            return Err(FormatError::Directive);
        }
        offset += 1;
        let suffix = offset;
        while offset < source.len() {
            if source[offset] == b'%' && source.get(offset + 1) != Some(&b'%') {
                return Err(FormatError::MultipleDirectives);
            }
            offset += if source[offset] == b'%' { 2 } else { 1 };
        }
        parsed.grouping = grouping;
        parsed.precision = precision;
        parsed.prefix = prefix;
        parsed.suffix = suffix;
        Ok(())
    })()
    .err();
    parsed
}
