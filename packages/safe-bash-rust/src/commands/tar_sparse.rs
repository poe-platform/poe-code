use super::number;
use std::collections::BTreeMap;

pub(super) const KEYS: &[&str] = &[
    "GNU.sparse.size",
    "GNU.sparse.realsize",
    "GNU.sparse.numblocks",
    "GNU.sparse.offset",
    "GNU.sparse.numbytes",
    "GNU.sparse.map",
    "GNU.sparse.name",
    "GNU.sparse.major",
    "GNU.sparse.minor",
];

pub(crate) struct Sparse {
    pub size: u64,
    pub blocks: Vec<(u64, u64)>,
}

fn decimal(value: &str) -> Result<u64, String> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid GNU sparse number".into());
    }
    value
        .parse::<u64>()
        .ok()
        .filter(|&n| n < 1 << 53)
        .ok_or_else(|| "invalid GNU sparse number".into())
}

pub(super) fn read(
    header: &[u8],
    fields: &BTreeMap<&str, &str>,
    repeated: &[&str],
    data: &[u8],
    pos: &mut usize,
    stored: &mut u64,
) -> Result<Option<Sparse>, String> {
    let old = header[156] == b'S';
    if !old && !fields.keys().any(|key| key.starts_with("GNU.sparse.")) {
        return Ok(None);
    }
    if (old && &header[257..265] != b"ustar  \0") || (!old && !matches!(header[156], 0 | b'0')) {
        return Err("invalid GNU sparse entry type".into());
    }
    let mut sparse = Sparse {
        size: 0,
        blocks: Vec::new(),
    };
    if old {
        sparse.size = number(&header[483..495], false)? as u64;
        let mut blocks = |bytes: &[u8]| -> Result<(), String> {
            for block in bytes.as_chunks::<24>().0 {
                let offset = number(&block[..12], false)? as u64;
                let size = number(&block[12..], false)? as u64;
                if offset != 0 || size != 0 {
                    sparse.blocks.push((offset, size));
                }
            }
            Ok(())
        };
        blocks(&header[386..482])?;
        let mut extended = header[482];
        let start = *pos;
        while extended != 0 {
            if extended != 1 {
                return Err("invalid GNU sparse extension flag".into());
            }
            if *pos - start >= 65536 {
                return Err("GNU sparse map byte limit exceeded".into());
            }
            let extension = data
                .get(*pos..*pos + 512)
                .ok_or("truncated GNU sparse map")?;
            blocks(&extension[..504])?;
            extended = extension[504];
            *pos += 512;
        }
    } else {
        sparse.size = decimal(
            fields
                .get("GNU.sparse.realsize")
                .or(fields.get("GNU.sparse.size"))
                .ok_or("missing GNU sparse size")?,
        )?;
        let major = fields.get("GNU.sparse.major").copied();
        let minor = fields.get("GNU.sparse.minor").copied();
        if major == Some("1") && minor == Some("0") {
            if fields.contains_key("GNU.sparse.map") || !repeated.is_empty() {
                return Err("conflicting GNU sparse maps".into());
            }
            let start = *pos;
            let mut next = || -> Result<u64, String> {
                let remaining = 65536usize
                    .min(usize::try_from(*stored).unwrap_or(usize::MAX))
                    .saturating_sub(*pos - start);
                let bytes = &data[*pos..];
                let end = bytes
                    .iter()
                    .take(remaining.min(17))
                    .position(|&b| b == b'\n')
                    .ok_or("invalid or oversized GNU sparse map")?;
                let value = decimal(super::text(&bytes[..end])?)?;
                *pos += end + 1;
                Ok(value)
            };
            let count = next()?;
            if count > 16384 {
                return Err("GNU sparse map byte limit exceeded".into());
            }
            for _ in 0..count {
                sparse.blocks.push((next()?, next()?));
            }
            let map_size = (*pos - start).next_multiple_of(512);
            if map_size > 65536 || map_size as u64 > *stored || map_size > data.len() - start {
                return Err("truncated or oversized GNU sparse map".into());
            }
            *pos = start + map_size;
            *stored -= map_size as u64;
        } else {
            if !matches!(major, None | Some("0")) || !matches!(minor, None | Some("0" | "1")) {
                return Err("unsupported GNU sparse version".into());
            }
            let numbers: Vec<_> = if let Some(map) = fields.get("GNU.sparse.map") {
                if !repeated.is_empty() {
                    return Err("conflicting GNU sparse maps".into());
                }
                if map.is_empty() {
                    Vec::new()
                } else {
                    map.split(',').collect()
                }
            } else {
                repeated.to_vec()
            };
            if !numbers.len().is_multiple_of(2) || numbers.len() > 16384 {
                return Err("invalid GNU sparse map".into());
            }
            for pair in numbers.as_chunks::<2>().0 {
                sparse.blocks.push((decimal(pair[0])?, decimal(pair[1])?));
            }
            if sparse.blocks.len() as u64
                != decimal(
                    fields
                        .get("GNU.sparse.numblocks")
                        .ok_or("missing GNU sparse block count")?,
                )?
            {
                return Err("GNU sparse block count mismatch".into());
            }
        }
    }
    let (mut end, mut total) = (0, 0);
    for &(offset, size) in &sparse.blocks {
        if offset < end || offset > sparse.size || size > sparse.size - offset {
            return Err("invalid GNU sparse extent".into());
        }
        if size > stored.saturating_sub(total) {
            return Err("GNU sparse payload size mismatch".into());
        }
        end = offset + size;
        total += size;
    }
    if total != *stored {
        return Err("GNU sparse payload size mismatch".into());
    }
    if stored.next_multiple_of(512) > (data.len() - *pos) as u64 {
        return Err("truncated GNU sparse payload".into());
    }
    Ok(Some(sparse))
}
