#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
mod wasm;

pub mod power;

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
