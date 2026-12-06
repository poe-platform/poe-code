pub fn quoted_number(bytes: &[u8], utf8: bool) -> u32 {
    let first = u32::from(bytes.first().copied().unwrap_or(0));
    if utf8 {
        decode(bytes).map_or(first, |(_, point)| point)
    } else {
        first
    }
}

// GNU wide-character conversion accepts canonical encodings through 31 bits.
// Unicode callers must also require char::from_u32 to succeed.
pub(crate) fn decode(bytes: &[u8]) -> Option<(usize, u32)> {
    let first = *bytes.first()?;
    if first < 128 {
        return Some((1, u32::from(first)));
    }
    let (size, minimum) = match first {
        0xc2..=0xdf => (2, 0x80),
        0xe0..=0xef => (3, 0x800),
        0xf0..=0xf7 => (4, 0x10000),
        0xf8..=0xfb => (5, 0x200000),
        0xfc..=0xfd => (6, 0x4000000),
        _ => return None,
    };
    let mut point = u32::from(first & (0x7f >> size));
    for &byte in bytes.get(1..size)? {
        if byte & 0xc0 != 0x80 {
            return None;
        }
        point = (point << 6) | u32::from(byte & 0x3f);
    }
    (point >= minimum && !(0xd800..=0xdfff).contains(&point)).then_some((size, point))
}
