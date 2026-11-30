// SQLite 3.43.2 sqlite3FpDecode's double-double path and %!g rendering.
pub(super) fn format(value: f64, precision: usize) -> String {
    if !value.is_finite() {
        return if value.is_nan() {
            "NaN"
        } else if value < 0.0 {
            "-Inf"
        } else {
            "Inf"
        }
        .into();
    }
    if value == 0.0 {
        return "0.0".into();
    }
    let (mut digits, mut exponent) = decode(value);
    if precision == 20 && format!("{digits}e{exponent}").parse::<f64>().ok() != Some(value.abs()) {
        let scientific = format!("{:.19e}", value.abs());
        let (mantissa, power) = scientific.split_once('e').unwrap();
        digits = mantissa.replace('.', "");
        exponent = power.parse::<i32>().unwrap() - digits.len() as i32 + 1;
    }
    let mut point = digits.len() as i32 + exponent;
    if digits.len() > precision {
        let round_up = u128::from(digits.as_bytes()[precision] >= b'5');
        digits = (digits[..precision].parse::<u128>().unwrap() + round_up).to_string();
        if digits.len() > precision {
            point += 1;
        }
    }
    while digits.ends_with('0') {
        digits.pop();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    exponent = point - 1;
    if exponent < -4 || exponent >= precision as i32 {
        let tail = if digits.len() > 1 { &digits[1..] } else { "0" };
        return format!("{sign}{}.{tail}e{exponent:+03}", &digits[..1]);
    }
    if point <= 0 {
        return format!("{sign}0.{}{digits}", "0".repeat(-point as usize));
    }
    if point as usize >= digits.len() {
        return format!(
            "{sign}{digits}{}.0",
            "0".repeat(point as usize - digits.len())
        );
    }
    format!(
        "{sign}{}.{}",
        &digits[..point as usize],
        &digits[point as usize..]
    )
}

// Unrounded decimal digits for a finite, nonzero binary64 value.
pub(super) fn decode(value: f64) -> (String, i32) {
    let mut high = value.abs();
    let mut low = 0.0;
    let mut exponent = 0i32;
    fn multiply(high: &mut f64, low: &mut f64, y: f64, error: f64) {
        let hx = f64::from_bits(high.to_bits() & !0x03ffffff);
        let hy = f64::from_bits(y.to_bits() & !0x03ffffff);
        let tx = *high - hx;
        let ty = y - hy;
        let p = hx * hy;
        let q = hx * ty + tx * hy;
        let c = p + q;
        let mut cc = p - c + q + tx * ty;
        cc += *high * error + *low * y;
        *high = c + cc;
        *low = c - *high + cc;
    }
    if high > 9223372036854775000.0 {
        while high > 9.223372036854774e118 {
            exponent += 100;
            multiply(&mut high, &mut low, 1e-100, -1.9991899802602883e-117);
        }
        while high > 9.223372036854774e28 {
            exponent += 10;
            multiply(&mut high, &mut low, 1e-10, -3.643219731549774e-27);
        }
        while high > 9223372036854775000.0 {
            exponent += 1;
            multiply(&mut high, &mut low, 0.1, -5.551115123125783e-18);
        }
    } else {
        while high < 9.223372036854775e-83 {
            exponent -= 100;
            multiply(&mut high, &mut low, 1e100, -1.5902891109759918e83);
        }
        while high < 92233720.36854775 {
            exponent -= 10;
            multiply(&mut high, &mut low, 1e10, 0.0);
        }
        while high < 922337203685477500.0 {
            exponent -= 1;
            multiply(&mut high, &mut low, 10.0, 0.0);
        }
    }
    let digits = ((high.trunc() as i128) + (low.trunc() as i128)).to_string();
    (digits, exponent)
}

// SQL printf's e/E/g/G share SQLite's decimal decoding and rounding above.
pub(super) fn scientific(
    value: f64,
    spec: char,
    precision: usize,
    alternate: bool,
    alternate_float: bool,
    zero_pad: bool,
) -> String {
    if !value.is_finite() && !zero_pad {
        return if value.is_nan() { "NaN" } else { "Inf" }.into();
    }
    let general = matches!(spec, 'g' | 'G');
    let significant = if general {
        precision.max(1)
    } else {
        precision + 1
    };
    let magnitude = if value.is_infinite() {
        9.0
    } else if value.is_nan() {
        0.0
    } else {
        value.abs()
    };
    let decoded = format(
        magnitude,
        significant.min(if alternate_float { 26 } else { 16 }),
    );
    let (coefficient, power) = decoded.split_once('e').unwrap_or((&decoded, "0"));
    let mut exponent = power.parse::<i32>().unwrap()
        + coefficient.find('.').unwrap_or(coefficient.len()) as i32
        - 1;
    let mut digits = coefficient.replace('.', "");
    let leading = digits.bytes().take_while(|&b| b == b'0').count();
    if leading == digits.len() {
        digits = "0".into();
        exponent = 0;
    } else {
        digits.drain(..leading);
        exponent -= leading as i32;
        while digits.len() > 1 && digits.ends_with('0') {
            digits.pop();
        }
    }
    if value.is_infinite() {
        exponent = 999;
    }
    let scientific = !general || exponent < -4 || exponent >= significant as i32;
    if (!general && !alternate_float) || (general && alternate) {
        digits.extend(std::iter::repeat_n(
            '0',
            significant.saturating_sub(digits.len()),
        ));
    }
    let point = if scientific { 1 } else { exponent + 1 };
    let mut result = if point <= 0 {
        format!("0.{}{digits}", "0".repeat(-point as usize))
    } else if point as usize >= digits.len() {
        format!("{digits}{}", "0".repeat(point as usize - digits.len()))
    } else {
        format!(
            "{}.{}",
            &digits[..point as usize],
            &digits[point as usize..]
        )
    };
    if !result.contains('.') {
        if alternate_float {
            result.push_str(".0");
        } else if alternate {
            result.push('.');
        }
    }
    if scientific {
        let marker = if matches!(spec, 'E' | 'G') { 'E' } else { 'e' };
        result.push_str(&format!("{marker}{exponent:+03}"));
    }
    result
}

// SQL numeric coercion consumes a decimal prefix, not Inf/NaN spellings.
pub(super) fn parse_prefix(text: &str) -> f64 {
    let text = text.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
    let bytes = text.as_bytes();
    let mut end = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    if bytes.get(end) == Some(&b'.') {
        end += 1;
        while bytes.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let mut exponent = end + 1 + usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        if bytes.get(exponent).is_some_and(u8::is_ascii_digit) {
            while bytes.get(exponent).is_some_and(u8::is_ascii_digit) {
                exponent += 1;
            }
            end = exponent;
        }
    }
    text[..end].parse().unwrap_or(0.0)
}
