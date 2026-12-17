use crate::NumericLocale;
use num_bigint_dig::BigInt;
use num_traits::{Pow, Zero};
use safe_bash_command_numfmt::{Binary, binary, decimal_rounded, fixed};

#[derive(Debug)]
pub struct Formatted {
    pub text: String,
    pub error: Option<&'static str>,
}

pub enum Float {
    Number(Binary),
    Special(&'static str, bool),
}

pub fn parse_float(operand: &str, decimal: &str) -> (Float, Option<&'static str>) {
    let mut parser = crate::float_parser::FloatParser::new(decimal);
    parser.push(operand.as_bytes());
    parser.finish()
}

pub(crate) fn float_value(
    digits: &[u8],
    hex: bool,
    negative: bool,
    exponent: i64,
    invalid_suffix: bool,
) -> (Float, Option<&'static str>) {
    let invalid = Some("invalid number");
    let range = Some("Numerical result out of range");
    let zero = |negative| {
        let mut value = binary(0.into(), 1.into(), 0);
        value.negative_zero = negative;
        Float::Number(value)
    };
    let significand = BigInt::parse_bytes(digits, if hex { 16 } else { 10 }).unwrap_or_default();
    if significand.is_zero() {
        return (zero(negative), invalid_suffix.then_some("invalid number"));
    }
    let base = if hex { 2 } else { 10 };
    let order = (if hex {
        significand.bits() as i64
    } else {
        digits.len() as i64
    })
    .saturating_sub(1)
    .saturating_add(exponent);
    if order > if hex { 16383 } else { 4932 } {
        return (
            Float::Special("inf", negative),
            if invalid_suffix { invalid } else { range },
        );
    }
    if order < if hex { -16446 } else { -4951 } {
        return (zero(negative), if invalid_suffix { invalid } else { range });
    }
    let exponent = exponent as i32;
    let numerator = significand * BigInt::from(base).pow(exponent.max(0) as u32);
    let denominator = BigInt::from(base).pow((-exponent).max(0) as u32);
    let mut value = binary(numerator.clone(), denominator.clone(), 0);
    if value.exponent > 16320 {
        return (
            Float::Special("inf", negative),
            if invalid_suffix { invalid } else { range },
        );
    }
    // Test tininess after normal significand rounding. The midpoint immediately
    // below the smallest normal rounds up; values below it still underflow.
    let tiny = (&numerator << 16447) < &denominator * ((BigInt::from(1) << 65) - 1);
    let inexact = tiny
        && if value.exponent < 0 {
            &value.coefficient * &denominator != &numerator << (-value.exponent) as usize
        } else {
            (&value.coefficient << value.exponent as usize) * &denominator != numerator
        };
    let error = if invalid_suffix {
        invalid
    } else if value.coefficient.is_zero() || inexact {
        range
    } else {
        None
    };
    value.negative_zero = negative && value.coefficient.is_zero();
    if negative {
        value.coefficient = -value.coefficient;
    }
    (Float::Number(value), error)
}

fn decimal(value: &Binary, conversion: char, precision: Option<usize>, alternate: bool) -> String {
    let mode = conversion.to_ascii_lowercase();
    let requested = if mode == 'g' {
        precision.unwrap_or(6).max(1)
    } else {
        precision.unwrap_or(6)
    };
    if mode == 'f' {
        let mut text = fixed(value, requested, false);
        if requested == 0 && alternate {
            text.push('.');
        }
        return text;
    }
    let mut exponent = value.decimal_exponent();
    let significant = if mode == 'e' {
        requested + 1
    } else {
        requested
    };
    let mut digits = decimal_rounded(value, significant as i32 - 1 - exponent).to_string();
    let crossed = mode == 'g' && exponent + 1 == significant as i32 && digits.len() > significant;
    if digits.len() > significant {
        exponent += 1;
        digits.truncate(significant);
    }
    if digits.len() < significant {
        digits = format!("{digits:0>significant$}");
    }
    if mode == 'e' || exponent < -4 || exponent >= significant as i32 {
        let fraction = if mode == 'g' && (!alternate || crossed) {
            digits[1..].trim_end_matches('0')
        } else {
            &digits[1..]
        };
        format!(
            "{}{}{}{:+03}",
            &digits[..1],
            if fraction.is_empty() && !alternate {
                String::new()
            } else {
                format!(".{fraction}")
            },
            'e',
            exponent
        )
    } else {
        let places = (significant as i32 - 1 - exponent) as usize;
        let text = fixed(value, places, false);
        if !alternate && text.contains('.') {
            text.trim_end_matches('0').trim_end_matches('.').into()
        } else if alternate && places == 0 {
            text + "."
        } else {
            text
        }
    }
}

fn hexadecimal(value: &Binary, precision: Option<usize>, alternate: bool) -> String {
    if value.coefficient.is_zero() {
        return format!(
            "0x0{}p+0",
            if precision.unwrap_or(0) > 0 {
                format!(".{}", "0".repeat(precision.unwrap()))
            } else if alternate {
                ".".into()
            } else {
                String::new()
            }
        );
    }
    let mut exponent = (value.exponent + value.coefficient.bits() as i32 - 4).max(-16385);
    let digits =
        precision.unwrap_or_else(|| ((exponent - value.exponent).max(0) as usize).div_ceil(4));
    let shift = exponent - value.exponent - digits as i32 * 4;
    let mut rounded = if shift > 0 {
        let mut result = &value.coefficient >> shift as usize;
        let remainder = &value.coefficient - (&result << shift as usize);
        let half = BigInt::from(1) << (shift - 1) as usize;
        if remainder > half || remainder == half && (&result & BigInt::from(1)) != BigInt::zero() {
            result += 1;
        }
        result
    } else {
        &value.coefficient << (-shift) as usize
    };
    if rounded >= BigInt::from(16) << (digits * 4) {
        rounded >>= 4;
        exponent += 4;
    }
    let text = format!("{:0>width$}", rounded.to_str_radix(16), width = digits + 1);
    let fraction = if precision.is_none() {
        text[1..].trim_end_matches('0')
    } else {
        &text[1..]
    };
    format!(
        "0x{}{}p{:+}",
        &text[..1],
        if fraction.is_empty() && !alternate {
            String::new()
        } else {
            format!(".{fraction}")
        },
        exponent
    )
}

pub fn format_float(
    operand: &str,
    conversion: char,
    precision: Option<usize>,
    flags: &str,
    width: usize,
    locale: &NumericLocale,
) -> Result<Formatted, &'static str> {
    if width > 1_000_000 {
        return Err("format width or precision is too large");
    }
    if precision.is_some_and(|p| p > 100) {
        return Err("floating-point precision is too large");
    }
    let (value, error) = parse_float(operand, &locale.decimal);
    Ok(Formatted {
        text: format_float_value(&value, conversion, precision, flags, width, locale),
        error,
    })
}

pub fn format_float_value(
    value: &Float,
    conversion: char,
    precision: Option<usize>,
    flags: &str,
    width: usize,
    locale: &NumericLocale,
) -> String {
    let (mut text, negative, special) = match value {
        Float::Number(value) => {
            let magnitude = value.absolute();
            let text = if conversion.eq_ignore_ascii_case(&'a') {
                hexadecimal(&magnitude, precision, flags.contains('#'))
            } else {
                decimal(&magnitude, conversion, precision, flags.contains('#'))
            };
            (text, value.negative(), false)
        }
        Float::Special(text, negative) => ((*text).into(), *negative, true),
    };
    if !special {
        text = locale.localize(
            text,
            flags.contains('\'') && !conversion.eq_ignore_ascii_case(&'a'),
        );
    }
    if conversion.is_ascii_uppercase() {
        text.make_ascii_uppercase();
    }
    let sign = if negative {
        "-"
    } else if flags.contains('+') {
        "+"
    } else if flags.contains(' ') {
        " "
    } else {
        ""
    };
    text.insert_str(0, sign);
    if width > text.len() {
        let padding = width - text.len();
        if flags.contains('-') {
            text.extend(std::iter::repeat_n(' ', padding));
        } else if flags.contains('0') && !special {
            let prefix = sign.len()
                + if conversion.eq_ignore_ascii_case(&'a') {
                    2
                } else {
                    0
                };
            text.insert_str(prefix, &"0".repeat(padding));
        } else {
            text.insert_str(0, &" ".repeat(padding));
        }
    }
    text
}
