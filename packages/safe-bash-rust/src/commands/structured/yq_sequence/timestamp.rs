// Match go-yaml's four Go time layouts without normalizing invalid fields.
pub(in super::super) fn is_timestamp(text: &str) -> bool {
    fn digits(bytes: &[u8], at: &mut usize, min: usize, max: usize) -> Option<u32> {
        let start = *at;
        let mut value = 0;
        while *at - start < max && bytes.get(*at).is_some_and(u8::is_ascii_digit) {
            value = value * 10 + u32::from(bytes[*at] - b'0');
            *at += 1;
        }
        (*at - start >= min).then_some(value)
    }
    fn take(bytes: &[u8], at: &mut usize, ch: u8) -> bool {
        if bytes.get(*at) != Some(&ch) {
            return false;
        }
        *at += 1;
        true
    }
    let bytes = text.as_bytes();
    let mut at = 0;
    let Some(year) = digits(bytes, &mut at, 4, 4) else {
        return false;
    };
    if !take(bytes, &mut at, b'-') {
        return false;
    }
    let Some(month @ 1..=12) = digits(bytes, &mut at, 1, 2) else {
        return false;
    };
    if !take(bytes, &mut at, b'-') {
        return false;
    }
    let Some(day) = digits(bytes, &mut at, 1, 2) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if day == 0 || day > days[month as usize - 1] {
        return false;
    }
    if at == bytes.len() {
        return true;
    }
    let zoned = take(bytes, &mut at, b'T') || take(bytes, &mut at, b't');
    if !zoned {
        if !take(bytes, &mut at, b' ') {
            return false;
        }
        while take(bytes, &mut at, b' ') {}
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=23)) || !take(bytes, &mut at, b':') {
        return false;
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=59)) || !take(bytes, &mut at, b':') {
        return false;
    }
    if !matches!(digits(bytes, &mut at, 1, 2), Some(0..=59)) {
        return false;
    }
    if take(bytes, &mut at, b'.') || take(bytes, &mut at, b',') {
        let start = at;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        if at == start {
            return false;
        }
    }
    if zoned && !take(bytes, &mut at, b'Z') {
        if !take(bytes, &mut at, b'+') && !take(bytes, &mut at, b'-') {
            return false;
        }
        if !matches!(digits(bytes, &mut at, 2, 2), Some(0..=24)) || !take(bytes, &mut at, b':') {
            return false;
        }
        if !matches!(digits(bytes, &mut at, 2, 2), Some(0..=60)) {
            return false;
        }
    }
    at == bytes.len()
}
