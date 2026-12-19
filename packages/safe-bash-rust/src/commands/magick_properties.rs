use std::collections::BTreeMap;
use terminal_png_rust::png::crc32;

pub(super) fn read(bytes: &[u8], limit: usize) -> Result<BTreeMap<String, String>, &'static str> {
    let mut properties = BTreeMap::new();
    let Some(mut chunks) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return Ok(properties);
    };
    // Legacy private headers are not PNG chunks.
    if bytes.get(29..38) == Some(b"\n__IMG__:") {
        return Ok(properties);
    }
    let mut used = 0usize;
    while chunks.len() >= 12 {
        let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        if len > chunks.len() - 12 {
            return Err("Invalid PNG metadata chunk");
        }
        let (chunk, rest) = chunks.split_at(len + 12);
        chunks = rest;
        let kind = &chunk[4..8];
        if kind == b"IEND" {
            break;
        }
        if !matches!(kind, b"tEXt" | b"iTXt" | b"zTXt") {
            continue;
        }
        if crc32(&chunk[4..8 + len]) != u32::from_be_bytes(chunk[8 + len..].try_into().unwrap()) {
            return Err("Invalid PNG text checksum");
        }
        let mut fields = chunk[8..8 + len].splitn(2, |b| *b == 0);
        let key = fields.next().unwrap();
        let value = fields.next().ok_or("Invalid PNG text property")?;
        let key: String = key.iter().map(|&b| char::from(b)).collect();
        let (value, compressed) = if kind == b"iTXt" {
            let Some(header) = value.get(..2) else {
                return Err("Invalid PNG international text header");
            };
            if header[0] > 1 || header[1] != 0 {
                return Err("Invalid PNG text compression method");
            }
            let text = value[2..]
                .splitn(3, |b| *b == 0)
                .nth(2)
                .ok_or("Invalid PNG international text fields")?;
            (text, header[0] == 1)
        } else if kind == b"zTXt" {
            (
                value
                    .strip_prefix(&[0])
                    .ok_or("Invalid PNG text compression method")?,
                true,
            )
        } else {
            (value, false)
        };
        let inflated;
        let value = if compressed {
            if value.len() < 6
                || value[0] & 15 != 8
                || value[0] >> 4 > 7
                || value[1] & 32 != 0
                || u16::from_be_bytes([value[0], value[1]]) % 31 != 0
            {
                return Err("Invalid PNG text zlib header");
            }
            let (data, consumed) = terminal_png_rust::inflate::inflate_raw_bounded(
                &value[2..value.len() - 4],
                limit.saturating_sub(used).saturating_sub(key.len()),
            )
            .map_err(|_| "Invalid or oversized PNG compressed text")?;
            if consumed != value.len() - 6
                || terminal_png_rust::png::adler32(&data)
                    != u32::from_be_bytes(value[value.len() - 4..].try_into().unwrap())
            {
                return Err("Invalid PNG text zlib checksum");
            }
            inflated = data;
            &inflated[..]
        } else {
            value
        };
        let value: String = if kind == b"iTXt" {
            std::str::from_utf8(value)
                .map_err(|_| "Invalid PNG UTF-8 text")?
                .to_owned()
        } else {
            value.iter().map(|&b| char::from(b)).collect()
        };
        used = used.saturating_add(key.len()).saturating_add(value.len());
        if used > limit {
            return Err("image properties exceed memory budget");
        }
        properties.insert(key.to_ascii_lowercase(), value);
    }
    Ok(properties)
}

pub(super) fn write_png(properties: &BTreeMap<String, String>, bytes: &mut Vec<u8>) {
    if properties.is_empty() {
        return;
    }
    let mut chunks = Vec::new();
    for (key, value) in properties {
        chunks.extend(((key.len() + value.len() + 5) as u32).to_be_bytes());
        let start = chunks.len();
        chunks.extend(b"iTXt");
        chunks.extend(key.as_bytes());
        // Keyword terminator, compression flag/method, language and translated keyword.
        chunks.extend([0; 5]);
        chunks.extend(value.as_bytes());
        chunks.extend(crc32(&chunks[start..]).to_be_bytes());
    }
    bytes.splice(33..33, chunks);
}
