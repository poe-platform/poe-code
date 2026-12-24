use crate::{Binary, decimal};

#[derive(Debug)]
pub struct DecimalInput {
    pub value: Binary,
    pub end: usize,
    pub precision: usize,
    pub work: usize,
    pub loss: bool,
}

#[derive(Debug)]
pub struct DecimalError {
    pub overflow: bool,
    pub work: usize,
}

fn digits(
    source: &[u8],
    end: &mut usize,
    work: &mut usize,
    loss: &mut bool,
    decimal_point: &[u8],
    thousands: &[u8],
) -> Result<(Vec<u8>, bool), DecimalError> {
    let negative = source.get(*end) == Some(&b'-');
    *end += usize::from(negative);
    let start = *end;
    let mut significant = Vec::new();
    while let Some(&byte) = source.get(*end).filter(|byte| byte.is_ascii_digit()) {
        if !significant.is_empty() || byte != b'0' {
            significant.push(byte);
        }
        *loss |= significant.len() > 18;
        if significant.len() > 33 {
            return Err(DecimalError {
                overflow: true,
                work: *work,
            });
        }
        *end += 1;
        *work += 1;
        // GNU accepts separators between integral digits, without validating
        // group widths. Fractions pass an empty separator.
        if !thousands.is_empty()
            && source[*end..].starts_with(thousands)
            && source
                .get(*end + thousands.len())
                .is_some_and(u8::is_ascii_digit)
        {
            *end += thousands.len();
            *work += thousands.len();
        }
    }
    if *end == start && !source[*end..].starts_with(decimal_point) {
        return Err(DecimalError {
            overflow: false,
            work: *work,
        });
    }
    Ok((significant, negative))
}

pub fn parse_decimal(
    source: &[u8],
    decimal_point: &[u8],
    thousands: &[u8],
) -> Result<DecimalInput, DecimalError> {
    let mut end = 0;
    let mut work = 0;
    let mut loss = false;
    let (integral, negative) = digits(
        source,
        &mut end,
        &mut work,
        &mut loss,
        decimal_point,
        thousands,
    )?;
    let mut fraction = Vec::new();
    let mut precision = 0;
    if source[end..].starts_with(decimal_point) {
        end += decimal_point.len();
        let start = end;
        let fraction_negative = source.get(end) == Some(&b'-');
        fraction = digits(source, &mut end, &mut work, &mut loss, decimal_point, b"")
            .map_err(|mut error| {
                if fraction_negative {
                    error.overflow = false;
                }
                error
            })?
            .0;
        if fraction_negative {
            return Err(DecimalError {
                overflow: false,
                work,
            });
        }
        precision = end - start;
    }
    Ok(DecimalInput {
        value: decimal(&integral, &fraction, precision, negative),
        end,
        precision,
        work,
        loss,
    })
}

#[derive(Debug, PartialEq, Eq)]
pub enum SuffixError {
    Invalid,
    Forbidden,
    MissingI,
}

#[derive(Debug)]
pub struct Suffix {
    pub end: usize,
    pub base: u32,
    pub power: usize,
    pub reset_precision: bool,
}

// `source` may include bytes beyond the field terminator for GNU's IEC lookahead.
pub fn parse_suffix(
    source: &[u8],
    length: usize,
    mode: &str,
    separator: Option<&[u8]>,
) -> Result<Suffix, SuffixError> {
    let field = &source[..length];
    let mut parsed = Suffix {
        end: 0,
        base: if matches!(mode, "iec" | "iec-i") {
            1024
        } else {
            1000
        },
        power: 0,
        reset_precision: false,
    };
    if !field.is_empty() {
        if let Some(separator) = separator.filter(|separator| field.starts_with(separator)) {
            parsed.end += separator.len();
        } else {
            while matches!(field.get(parsed.end), Some(b' ' | b'\t')) {
                parsed.end += 1;
            }
        }
        if parsed.end < length || separator.is_none() {
            if let Some(&byte) = field.get(parsed.end) {
                let byte = if byte == b'k' { b'K' } else { byte };
                parsed.power = b"KMGTPEZYRQ"
                    .iter()
                    .position(|&prefix| prefix == byte)
                    .ok_or(SuffixError::Invalid)?
                    + 1;
            }
            if mode == "none" {
                return Err(SuffixError::Forbidden);
            }
            parsed.end += 1;
            if mode == "auto" && source.get(parsed.end) == Some(&b'i') {
                parsed.base = 1024;
                parsed.end += 1;
            }
            parsed.reset_precision = true;
        }
    }
    if mode == "iec-i" && !field.is_empty() {
        if source.get(parsed.end) != Some(&b'i') {
            return Err(SuffixError::MissingI);
        }
        parsed.end += 1;
    }
    Ok(parsed)
}
