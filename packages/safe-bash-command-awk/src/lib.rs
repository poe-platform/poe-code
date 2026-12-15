#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
mod wasm;

pub mod power;
pub mod fields;
mod hex;

#[derive(Debug, PartialEq)]
pub enum FormatAmount {
    Literal(u64),
    Argument,
    Positioned(u64),
}

#[derive(Debug, PartialEq)]
pub enum FormatError {
    Unsupported,
    Excessive,
}

#[derive(Debug, PartialEq)]
pub struct FormatField<'a> {
    pub end: usize,
    pub position: Option<u64>,
    pub flags: &'a str,
    pub width: FormatAmount,
    pub precision: Option<FormatAmount>,
    pub conversion: u8,
}

fn format_amount(source: &[u8], cursor: &mut usize) -> Result<FormatAmount, FormatError> {
    if source.get(*cursor) == Some(&b'*') {
        *cursor += 1;
        return Ok(format_position(source, cursor)?.map_or(FormatAmount::Argument, FormatAmount::Positioned));
    }
    let mut value = 0u64;
    while let Some(byte @ b'0'..=b'9') = source.get(*cursor) {
        value = value * 10 + u64::from(byte - b'0');
        if value > 9_007_199_254_740_991 { return Err(FormatError::Excessive); }
        *cursor += 1;
    }
    Ok(FormatAmount::Literal(value))
}

fn format_position(source: &[u8], cursor: &mut usize) -> Result<Option<u64>, FormatError> {
    let start = *cursor;
    while source.get(*cursor).is_some_and(u8::is_ascii_digit) { *cursor += 1; }
    let end = *cursor;
    *cursor = start;
    if source.get(end) != Some(&b'$') { return Ok(None); }
    let FormatAmount::Literal(value) = format_amount(source, cursor)? else { unreachable!() };
    if value == 0 { return Err(FormatError::Unsupported); }
    *cursor += 1;
    Ok(Some(value))
}

pub fn scan_format(source: &[u8], offset: usize) -> Result<FormatField<'_>, FormatError> {
    if source.get(offset) != Some(&b'%') { return Err(FormatError::Unsupported); }
    let mut cursor = offset + 1;
    let position = format_position(source, &mut cursor)?;
    let start = cursor;
    while source.get(cursor).is_some_and(|byte| b"-+ #0'".contains(byte)) { cursor += 1; }
    let flags = std::str::from_utf8(&source[start..cursor]).unwrap();
    let width = format_amount(source, &mut cursor)?;
    let precision = if source.get(cursor) == Some(&b'.') {
        cursor += 1;
        Some(format_amount(source, &mut cursor)?)
    } else { None };
    if source.get(cursor).is_some_and(|byte| b"lhL".contains(byte)) { cursor += 1; }
    let conversion = *source.get(cursor).filter(|byte| b"csdiuoxXfFeEgGaA".contains(byte)).ok_or(FormatError::Unsupported)?;
    Ok(FormatField {end: cursor + 1, position, flags, width, precision, conversion})
}

pub fn decode_string(source: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(source.len());
    let mut source = source.iter().copied().peekable();
    while let Some(byte) = source.next() {
        if byte != b'\\' { output.push(byte); continue; }
        let Some(escaped) = source.next() else { output.push(b'\\'); break; };
        let (base, limit, mut digits, mut value) = match escaped {
            b'0'..=b'7' => (8, 3, 1, escaped - b'0'),
            b'x' => (16, 2, 0, 0),
            b'\n' => continue,
            _ => {
                output.push(match escaped {
                    b'a' => 7, b'b' => 8, b'f' => 12, b'n' => b'\n',
                    b'r' => b'\r', b't' => b'\t', b'v' => 11,
                    _ => escaped,
                });
                continue;
            }
        };
        while digits < limit {
            let Some(digit) = source.peek().and_then(|byte| (*byte as char).to_digit(base)) else { break; };
            source.next();
            value = value.wrapping_mul(base as u8).wrapping_add(digit as u8);
            digits += 1;
        }
        output.push(if digits == 0 { escaped } else { value });
    }
    output
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), unsafe(export_name = "awk_counter"))]
pub extern "C" fn counter(value: f64) -> i64 {
    if (-9223372036854775808.0..9223372036854775808.0).contains(&value) {
        value as i64
    } else {
        i64::MIN
    }
}

pub fn arithmetic(operator: u8, left: f64, right: f64) -> f64 {
    match operator {
        b'+' => left + right,
        b'-' => left - right,
        b'*' => left * right,
        b'/' => left / right,
        b'%' => left % right,
        b'^' => power::pow(left, right),
        _ => unreachable!(),
    }
}

pub fn strtonum(value: &str) -> f64 {
    if let Some(hex) = value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")) {
        return hex.bytes().map_while(|byte| (byte as char).to_digit(16))
            .fold(0.0, |number, digit| number * 16.0 + f64::from(digit));
    }
    if value.starts_with('0') {
        let mut number = 0.0;
        for byte in value.bytes() {
            match byte {
                b'0'..=b'7' => number = number * 8.0 + f64::from(byte - b'0'),
                b'8' | b'9' | b'.' | b'e' | b'E' => return parse_number(value).0,
                _ => break,
            }
        }
        return number;
    }
    parse_number(value).0
}

pub fn parse_number(value: &str) -> (f64, bool) {
    let value = value.trim_matches([' ', '\t', '\n', '\r', '\x0b', '\x0c']);
    let sign = usize::from(value.starts_with(['+', '-']));
    let tail = &value[sign..];
    if tail.starts_with("0x") || tail.starts_with("0X") { return (0.0, false); }
    if sign != 0 {
        let negative = value.starts_with('-');
        if tail.eq_ignore_ascii_case("inf") {
            return (if negative { f64::NEG_INFINITY } else { f64::INFINITY }, true);
        }
        if tail.eq_ignore_ascii_case("nan") {
            return (f64::NAN.copysign(if negative { -1.0 } else { 1.0 }), true);
        }
    }
    let end = sign + decimal_len(tail.as_bytes());
    match value[..end].parse::<f64>() {
        Ok(number) => (number, end == value.len()),
        Err(_) => (0.0, false),
    }
}

pub fn decimal_len(bytes: &[u8]) -> usize {
    let mut end = bytes.iter().take_while(|byte| byte.is_ascii_digit()).count();
    if bytes.get(end) == Some(&b'.') {
        let fractional = bytes[end + 1..].iter().take_while(|byte| byte.is_ascii_digit()).count();
        if end == 0 && fractional == 0 { return 0; }
        end += 1 + fractional;
    }
    if end > 0 && matches!(bytes.get(end), Some(b'e' | b'E')) {
        let exponent = end + 1 + usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let digits = bytes[exponent..].iter().take_while(|byte| byte.is_ascii_digit()).count();
        if digits != 0 { end = exponent + digits; }
    }
    end
}

/// Render a numeric printf field, admitting the complete output before padding.
pub fn format_number(
    n: f64,
    conversion: char,
    precision: Option<usize>,
    flags: &str,
    width: usize,
    mut admit: impl FnMut(usize) -> bool,
) -> Result<String, &'static str> {
    let denied = "text buffer limit exceeded";
    let integer = matches!(conversion, 'd' | 'i' | 'u' | 'o' | 'x' | 'X');
    let unsigned = matches!(conversion, 'u' | 'o' | 'x' | 'X');
    let truncated = n.trunc();
    let fallback = unsigned && !(-9223372036854775808.0..18446744073709551616.0).contains(&truncated);
    let alternate = flags.contains('#') && !matches!(conversion, 'd' | 'i' | 'u');
    let digits = if !n.is_finite() {
        format(n, conversion, 0, false, &mut admit)?
    } else if matches!(conversion, 'a' | 'A') {
        hex::format(n, conversion, precision, alternate, &mut admit)?
    } else if integer && !fallback {
        if unsigned {
            let value = if truncated < 0.0 { truncated as i64 as u64 } else { truncated as u64 };
            match conversion {
                'o' => format!("{value:o}"),
                'x' => format!("{value:x}"),
                'X' => format!("{value:X}"),
                _ => value.to_string(),
            }
        } else if (-9223372036854775808.0..9223372036854775808.0).contains(&truncated) {
            (truncated as i64).to_string()
        } else {
            format!("{truncated:.0}")
        }
    } else {
        format(n, if fallback { 'g' } else { conversion }, precision.unwrap_or(6), alternate, &mut admit)?
    };
    let (mut prefix, mut digits) = if digits.starts_with(['-', '+']) {
        (&digits[..1], &digits[1..])
    } else {
        ("", digits.as_str())
    };
    let mut zeroes = 0;
    if integer && !fallback && n.is_finite() {
        if precision == Some(0) && n == 0.0 && !alternate { digits = ""; }
        zeroes = precision.unwrap_or(0).saturating_sub(digits.len());
        if alternate && n != 0.0 {
            prefix = match conversion { 'o' => "0", 'x' => "0x", 'X' => "0X", _ => prefix };
        }
    }
    if prefix.is_empty() && !digits.is_empty() && (!unsigned || fallback) && n.is_finite() {
        prefix = if flags.contains('+') { "+" } else if flags.contains(' ') { " " } else { "" };
    }
    let radix = if n.is_finite() && matches!(conversion, 'a' | 'A') {
        let radix = &digits[..2];
        digits = &digits[2..];
        radix
    } else { "" };
    let length = (prefix.len() + radix.len()).checked_add(zeroes).and_then(|n| n.checked_add(digits.len())).ok_or(denied)?;
    let length = length.max(width);
    if !admit(length) { return Err(denied); }
    let padding = length - prefix.len() - radix.len() - zeroes - digits.len();
    let left = flags.contains('-');
    let zero_pad = flags.contains('0') && !left && n.is_finite() && (!integer || precision.is_none());
    let mut result = String::with_capacity(length);
    if !left && !zero_pad { result.extend(std::iter::repeat_n(' ', padding)); }
    result.push_str(prefix);
    result.push_str(radix);
    result.extend(std::iter::repeat_n('0', zeroes + if zero_pad { padding } else { 0 }));
    result.push_str(digits);
    if left { result.extend(std::iter::repeat_n(' ', padding)); }
    Ok(result)
}

/// Format binary64 with decimal ties to even. Admit padding before allocating it.
pub fn format(
    n: f64,
    conversion: char,
    precision: usize,
    alternate: bool,
    mut admit: impl FnMut(usize) -> bool,
) -> Result<String, &'static str> {
    let denied = "text buffer limit exceeded";
    let kind = conversion.to_ascii_lowercase();
    let upper = conversion.is_ascii_uppercase();
    if !n.is_finite() {
        let value = match (n.is_nan(), n.is_sign_negative()) {
            (true, true) => "-nan",
            (true, false) => "+nan",
            (false, true) => "-inf",
            (false, false) => "+inf",
        };
        return if admit(value.len()) {
            Ok(if upper {
                value.to_ascii_uppercase()
            } else {
                value.into()
            })
        } else {
            Err(denied)
        };
    }

    // Every binary64 has an exact decimal expansion within 1074 places. Larger
    // precision only adds zeroes, so round in bounded storage before admission.
    let general = kind == 'g';
    let requested = if general {
        precision.max(1) - 1
    } else {
        precision
    };
    let bounded = requested.min(1074);
    let mut rounded = if kind == 'f' {
        format!("{n:.bounded$}")
    } else {
        format!("{n:.bounded$e}")
    };
    if kind == 'f' {
        let point = usize::from(alternate && precision == 0);
        let length = rounded
            .len()
            .checked_add(requested - bounded)
            .and_then(|length| length.checked_add(point))
            .ok_or(denied)?;
        if !admit(length) {
            return Err(denied);
        }
        if point != 0 {
            rounded.push('.');
        }
        rounded.extend(std::iter::repeat_n('0', requested - bounded));
        return Ok(rounded);
    }

    let (mantissa, exponent) = rounded.split_once('e').unwrap();
    let exponent: i32 = exponent.parse().unwrap();
    let negative = mantissa.starts_with('-');
    let mut digits = mantissa.trim_start_matches('-').replace('.', "");
    let scientific =
        !general || exponent < -4 || exponent >= 0 && exponent as usize >= precision.max(1);
    // GNU printf drops mantissa zero padding when rounding crosses the %g
    // fixed-to-scientific boundary, while retaining the alternate decimal point.
    let crossed =
        general && exponent as usize == precision.max(1) && n.abs() < 10_f64.powi(exponent);
    let padded = !general || alternate && !crossed;
    if !padded {
        digits.truncate(digits.trim_end_matches('0').len().max(1));
    }
    let count = if padded {
        requested.checked_add(1).ok_or(denied)?
    } else {
        digits.len()
    };
    let suffix = if scientific {
        format!("{}{exponent:+03}", if upper { 'E' } else { 'e' })
    } else {
        String::new()
    };
    let point = if scientific { 1 } else { exponent + 1 };
    let decimal = point <= 0 || count > point as usize || alternate;
    let width = count.max(point.max(0) as usize);
    let prefix = if point <= 0 { 1 + (-point) as usize } else { 0 };
    let length = width
        .checked_add(prefix + usize::from(decimal) + usize::from(negative) + suffix.len())
        .ok_or(denied)?;
    if !admit(length) {
        return Err(denied);
    }

    let mut result = String::with_capacity(length);
    if negative {
        result.push('-');
    }
    if point <= 0 {
        result.push_str("0.");
        result.extend(std::iter::repeat_n('0', (-point) as usize));
        result.push_str(&digits);
        result.extend(std::iter::repeat_n('0', count - digits.len()));
    } else {
        let integer = (point as usize).min(digits.len());
        result.push_str(&digits[..integer]);
        result.extend(std::iter::repeat_n('0', point as usize - integer));
        if decimal {
            result.push('.');
        }
        result.push_str(&digits[integer..]);
        result.extend(std::iter::repeat_n(
            '0',
            count.saturating_sub(digits.len().max(point as usize)),
        ));
    }
    result.push_str(&suffix);
    Ok(result)
}

pub fn bitwise(operation: u8, values: &[f64]) -> Option<f64> {
    if values.iter().any(|value| !value.is_finite() || *value < 0.0) {
        return None;
    }
    let operand = |value: f64| (value % 18446744073709551616.0) as u64;
    let mut result = operand(values[0]);
    match operation {
        b'c' => result = !result,
        b'l' => result = if values[1] < 64.0 { result << values[1] as u32 } else { 0 },
        b'r' => result = if values[1] < 64.0 { result >> values[1] as u32 } else { 0 },
        b'a' | b'o' | b'x' => {
            for value in &values[1..] {
                let value = operand(*value);
                result = match operation {
                    b'a' => result & value,
                    b'o' => result | value,
                    _ => result ^ value,
                };
            }
        }
        _ => unreachable!(),
    }
    // GNU awk discards leading bits until the integer fits binary64 exactly.
    while result != 0 && 64 - result.leading_zeros() - result.trailing_zeros() > 53 {
        result &= !(1 << (63 - result.leading_zeros()));
    }
    Some(result as f64)
}
