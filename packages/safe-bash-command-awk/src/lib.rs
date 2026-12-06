#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
mod wasm;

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
        let value = if n.is_nan() {
            "nan"
        } else if n.is_sign_negative() {
            "-inf"
        } else {
            "inf"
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
