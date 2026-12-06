use super::{BUDGET, INVALID};

pub(super) fn photoshop(mut bytes: &[u8], limit: usize) -> Result<Option<Vec<u8>>, &'static str> {
    bytes = bytes.strip_prefix(b"Photoshop 3.0\0").ok_or(INVALID)?;
    let mut found = None;
    while !bytes.is_empty() {
        let header = bytes
            .get(..7)
            .filter(|b| &b[..4] == b"8BIM")
            .ok_or(INVALID)?;
        let id = u16::from_be_bytes([header[4], header[5]]);
        let name = (usize::from(header[6]) + 2) & !1;
        bytes = bytes.get(6 + name..).ok_or(INVALID)?;
        let size = u32::from_be_bytes(bytes.get(..4).ok_or(INVALID)?.try_into().unwrap()) as usize;
        bytes = &bytes[4..];
        let data = bytes.get(..size).ok_or(INVALID)?;
        if id == 0x404 {
            if found.is_some() {
                return Err(INVALID);
            }
            if size > limit {
                return Err(BUDGET);
            }
            found = Some(data.to_vec());
        }
        bytes = bytes
            .get(size.checked_add(size % 2).ok_or(INVALID)?..)
            .ok_or(INVALID)?;
    }
    Ok(found)
}

pub(super) fn normalize(
    mut bytes: &[u8],
    dimensions: Option<(u32, u32)>,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    if bytes.len() > limit {
        return Err(BUDGET);
    }
    let mut output = Vec::new();
    while !bytes.is_empty() {
        // Classic TIFF's LONG-valued IPTC field may have up to three pad bytes.
        if bytes.len() <= 3 && bytes.iter().all(|&b| b == 0) {
            break;
        }
        let header = bytes.get(..5).filter(|b| b[0] == 28).ok_or(INVALID)?;
        let (record, dataset) = (header[1], header[2]);
        let length = usize::from(u16::from_be_bytes([header[3], header[4]]));
        let (prefix, length) = if length & 0x8000 == 0 {
            (5, length)
        } else {
            let count = length & 0x7fff;
            if !(1..=4).contains(&count) {
                return Err(INVALID);
            }
            let value = bytes
                .get(5..5 + count)
                .ok_or(INVALID)?
                .iter()
                .try_fold(0usize, |value, &byte| {
                    value.checked_mul(256)?.checked_add(usize::from(byte))
                })
                .ok_or(INVALID)?;
            (5 + count, value)
        };
        let end = prefix
            .checked_add(length)
            .filter(|&n| n <= bytes.len())
            .ok_or(INVALID)?;
        if dimensions.is_none()
            || !(record == 3
                || (record == 1 && matches!(dataset, 20 | 22))
                || (record == 2 && matches!(dataset, 130 | 200..=202)))
        {
            if let Some((width, height)) = dimensions
                && record == 2
                && dataset == 131
            {
                output.extend([
                    28,
                    2,
                    131,
                    0,
                    1,
                    if width == height {
                        b'S'
                    } else if width > height {
                        b'L'
                    } else {
                        b'P'
                    },
                ]);
            } else {
                output.extend_from_slice(&bytes[..end]);
            }
        }
        bytes = &bytes[end..];
    }
    Ok(output)
}

pub(super) fn raw_profile(bytes: &[u8], limit: usize) -> Result<Vec<u8>, &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| INVALID)?;
    let mut lines = text.lines().filter(|line| !line.trim().is_empty());
    if lines.next().map(str::trim) != Some("iptc") {
        return Err(INVALID);
    }
    let length = lines
        .next()
        .ok_or(INVALID)?
        .trim()
        .parse::<usize>()
        .map_err(|_| INVALID)?;
    if length > limit {
        return Err(BUDGET);
    }
    let mut digits = lines
        .flat_map(str::bytes)
        .filter(|b| !b.is_ascii_whitespace());
    let mut output = Vec::with_capacity(length);
    for _ in 0..length {
        let a = digits
            .next()
            .and_then(|b| char::from(b).to_digit(16))
            .ok_or(INVALID)?;
        let b = digits
            .next()
            .and_then(|b| char::from(b).to_digit(16))
            .ok_or(INVALID)?;
        output.push((a * 16 + b) as u8);
    }
    if digits.next().is_some() {
        return Err(INVALID);
    }
    Ok(output)
}
