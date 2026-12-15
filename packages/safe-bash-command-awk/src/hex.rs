/// Binary64 hexadecimal output: at most thirteen fractional hex digits need
/// rounding; any further precision is admitted before allocating zero padding.
pub fn format(
    value: f64,
    conversion: char,
    precision: Option<usize>,
    alternate: bool,
    admit: &mut impl FnMut(usize) -> bool,
) -> Result<String, &'static str> {
    let denied = "text buffer limit exceeded";
    let bits = value.to_bits();
    let encoded_exponent = (bits >> 52) & 0x7ff;
    let exponent = if value == 0.0 { 0 } else { encoded_exponent.max(1) as i32 - 1023 };
    let mut mantissa = (bits & ((1 << 52) - 1)) | if encoded_exponent != 0 { 1 << 52 } else { 0 };
    let bounded = precision.unwrap_or(13).min(13);
    if bounded < 13 {
        let shift = (13 - bounded) * 4;
        let remainder = mantissa & ((1 << shift) - 1);
        mantissa >>= shift;
        let half = 1 << (shift - 1);
        if remainder > half || remainder == half && mantissa & 1 != 0 { mantissa += 1; }
    }
    let mut digits = format!("{mantissa:0width$x}", width = bounded + 1);
    if precision.is_none() { digits.truncate(digits.trim_end_matches('0').len().max(1)); }
    let count = precision.unwrap_or(digits.len() - 1);
    let point = count != 0 || alternate;
    let upper = conversion == 'A';
    let suffix = format!("{}{exponent:+}", if upper { 'P' } else { 'p' });
    let length = count.checked_add(3 + usize::from(point) + usize::from(value.is_sign_negative()) + suffix.len()).ok_or(denied)?;
    if !admit(length) { return Err(denied); }
    let mut output = String::with_capacity(length);
    if value.is_sign_negative() { output.push('-'); }
    output.push_str(if upper { "0X" } else { "0x" });
    if upper { digits.make_ascii_uppercase(); }
    output.push_str(&digits[..1]);
    if point { output.push('.'); }
    output.push_str(&digits[1..]);
    output.extend(std::iter::repeat_n('0', count - (digits.len() - 1)));
    output.push_str(&suffix);
    Ok(output)
}
