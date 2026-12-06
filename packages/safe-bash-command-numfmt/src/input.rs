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

fn digits<'a>(
    source: &'a [u8],
    end: &mut usize,
    work: &mut usize,
    loss: &mut bool,
) -> Result<(&'a [u8], bool), DecimalError> {
    let negative = source.get(*end) == Some(&b'-');
    *end += usize::from(negative);
    let start = *end;
    let mut significant = start;
    while let Some(byte) = source.get(*end).filter(|byte| byte.is_ascii_digit()) {
        if significant == *end && *byte == b'0' {
            significant += 1;
        }
        let length = (*end + 1).saturating_sub(significant);
        *loss |= length > 18;
        if length > 33 {
            return Err(DecimalError {
                overflow: true,
                work: *work,
            });
        }
        *end += 1;
        *work += 1;
    }
    if *end == start && source.get(*end) != Some(&b'.') {
        return Err(DecimalError {
            overflow: false,
            work: *work,
        });
    }
    Ok((&source[significant..*end], negative))
}

pub fn parse_decimal(source: &[u8]) -> Result<DecimalInput, DecimalError> {
    let mut end = 0;
    let mut work = 0;
    let mut loss = false;
    let (integral, negative) = digits(source, &mut end, &mut work, &mut loss)?;
    let mut fraction = &[][..];
    let mut precision = 0;
    if source.get(end) == Some(&b'.') {
        end += 1;
        let start = end;
        let fraction_negative = source.get(end) == Some(&b'-');
        fraction = digits(source, &mut end, &mut work, &mut loss)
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
        value: decimal(integral, fraction, precision, negative),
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
    if mode == "iec-i" {
        if source.get(parsed.end) != Some(&b'i') {
            return Err(SuffixError::MissingI);
        }
        parsed.end += 1;
    }
    Ok(parsed)
}
