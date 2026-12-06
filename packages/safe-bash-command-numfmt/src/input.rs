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
