pub fn unit_size(source: &[u8]) -> Option<u64> {
    if source.is_empty() {
        return None;
    }
    let mut cursor = 0;
    while matches!(source.get(cursor), Some(b' ' | b'\t'..=b'\r')) {
        cursor += 1;
    }
    if source.get(cursor) == Some(&b'+') {
        cursor += 1;
    }
    let start = cursor;
    let mut value = 0_u64;
    while let Some(&digit) = source.get(cursor).filter(|digit| digit.is_ascii_digit()) {
        value = value.checked_mul(10)?.checked_add(u64::from(digit - b'0'))?;
        cursor += 1;
    }
    if cursor == start {
        if cursor != 0 {
            return None;
        }
        value = 1;
    }
    let suffix = &source[cursor..];
    if !suffix.is_empty() {
        let (prefix, base) = match suffix {
            [prefix] => (*prefix, 1000_u64),
            [prefix, b'i'] => (*prefix, 1024_u64),
            _ => return None,
        };
        let exponent = b"KMGTPEZYRQ".iter().position(|&byte| byte == prefix)? + 1;
        value = value.checked_mul(base.checked_pow(exponent as u32)?)?;
    }
    (value != 0).then_some(value)
}
