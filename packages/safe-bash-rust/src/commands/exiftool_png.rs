use safe_bash_checksum_engine::crc32;

use std::collections::BTreeSet;
use std::future::{Future, poll_fn};
use std::pin::pin;

const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub(super) fn candidate(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && bytes.starts_with(b"\x89PNG") && bytes.get(29..38) != Some(b"\n__IMG__:")
}

fn metadata(kind: &[u8]) -> bool {
    matches!(
        kind,
        b"tEXt" | b"iTXt" | b"zTXt" | b"eXIf" | b"iCCP" | b"tIME"
    )
}

pub(super) fn writable(key: &str) -> bool {
    matches!(
        key,
        "Artist"
            | "Title"
            | "Author"
            | "Description"
            | "ImageDescription"
            | "Software"
            | "Comment"
            | "Copyright"
            | "ModifyDate"
            | "Orientation"
    )
}

fn color(code: u8) -> &'static str {
    match code {
        0 => "Grayscale",
        2 => "RGB",
        3 => "Palette",
        4 => "Grayscale with Alpha",
        6 => "RGB with Alpha",
        _ => unreachable!(),
    }
}

pub(super) fn language_key(key: &str, language: &str) -> String {
    let mut language = language.to_ascii_lowercase();
    let mut subtags = language.split('-');
    let primary = subtags.next().unwrap();
    if (matches!(primary.len(), 2 | 3) || matches!(primary, "x" | "i"))
        && primary.bytes().all(|b| b.is_ascii_alphabetic())
        && let Some(region) = subtags.next()
        && region.len() == 2
        && region.bytes().all(|b| b.is_ascii_alphabetic())
    {
        let start = primary.len() + 1;
        language[start..start + 2].make_ascii_uppercase();
    }
    format!("{key}-{language}")
}

fn scan<'a>(
    bytes: &'a [u8],
    strip: bool,
    budget: &crate::ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
    mut visit: impl FnMut(&'a [u8], Option<(String, String, Option<&[u8]>)>),
) -> Result<(), String> {
    let mut text_bytes = 0usize;
    let mut rest = bytes.strip_prefix(SIGNATURE).ok_or("Not a PNG file")?;
    let (mut first, mut idat, mut ended) = (true, false, false);
    let mut exif = false;
    while !rest.is_empty() {
        budget.tick_loop()?;
        let mut decoded = Vec::new();
        if ended {
            return Err("PNG trailing data not yet supported".into());
        }
        if rest.len() < 12 {
            return Err("PNG truncated chunk".into());
        }
        let size = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        if size > rest.len() - 12 {
            return Err("PNG truncated chunk data".into());
        }
        let (chunk, next) = rest.split_at(size + 12);
        rest = next;
        let kind = &chunk[4..8];
        let data = &chunk[8..8 + size];
        if crc32(&chunk[4..8 + size], 0)
            != u32::from_be_bytes(chunk[8 + size..].try_into().unwrap())
        {
            return Err("PNG CRC mismatch".into());
        }
        if first && kind != b"IHDR" {
            return Err("PNG missing initial IHDR".into());
        }
        let tag = match kind {
            b"IHDR" => {
                if !first || size != 13 {
                    return Err("Invalid PNG IHDR".into());
                }
                if [0, 4].iter().any(|i| {
                    !(1..=0x7fff_ffff)
                        .contains(&u32::from_be_bytes(data[*i..*i + 4].try_into().unwrap()))
                }) {
                    return Err("Invalid PNG dimensions".into());
                }
                let valid = match data[9] {
                    0 => matches!(data[8], 1 | 2 | 4 | 8 | 16),
                    3 => matches!(data[8], 1 | 2 | 4 | 8),
                    2 | 4 | 6 => matches!(data[8], 8 | 16),
                    _ => false,
                };
                if !valid || data[10..12] != [0, 0] || data[12] > 1 {
                    return Err("Invalid PNG IHDR encoding fields".into());
                }
                None
            }
            b"IDAT" => {
                idat = true;
                None
            }
            b"IEND" => {
                if !idat {
                    return Err("PNG missing IDAT".into());
                }
                if size != 0 {
                    return Err("Invalid PNG IEND".into());
                }
                ended = true;
                None
            }
            _ if strip && metadata(kind) => None,
            b"eXIf" => {
                if exif {
                    return Err("Multiple PNG eXIf chunks not yet supported".into());
                }
                if size > 65527 {
                    return Err("EXIF segment too large".into());
                }
                memory.reserve(size.saturating_mul(24))?;
                exif = true;
                None
            }
            b"tIME" => {
                let [hi, lo, m, d, h, min, s] = *data else {
                    return Err("Invalid PNG tIME length".into());
                };
                Some((
                    "ModifyDate".into(),
                    format!(
                        "{:04}:{m:02}:{d:02} {h:02}:{min:02}:{s:02}",
                        u16::from_be_bytes([hi, lo])
                    ),
                    None,
                ))
            }
            b"tEXt" | b"iTXt" | b"zTXt" => {
                let pos = data
                    .iter()
                    .position(|&b| b == 0)
                    .filter(|v| (1..=79).contains(v))
                    .ok_or("Invalid PNG text keyword")?;
                let keyword: String = data[..pos].iter().map(|&b| char::from(b)).collect();
                let raw = &data[pos + 1..];
                let mut language = "";
                let (value, binary) = if kind == b"tEXt" {
                    (raw.iter().map(|&b| char::from(b)).collect(), None)
                } else if kind == b"zTXt" {
                    let compressed = raw
                        .strip_prefix(&[0])
                        .ok_or("Invalid PNG zTXt compression method")?;
                    if compressed.len() < 6
                        || compressed[0] & 15 != 8
                        || compressed[0] >> 4 > 7
                        || compressed[1] & 32 != 0
                        || u16::from_be_bytes([compressed[0], compressed[1]]) % 31 != 0
                    {
                        return Err("Invalid PNG zTXt zlib header".into());
                    }
                    // Include the inflater workspace, decoded bytes and Latin-1's
                    // worst-case UTF-8 expansion in the live memory admission.
                    let _workspace = memory.reserve_temporary(256 * 1024)?;
                    let limit = budget
                        .limits
                        .max_input_bytes
                        .saturating_sub(text_bytes)
                        .min(memory.remaining_bytes() / 3);
                    let _decoded = memory.reserve_temporary(limit * 3)?;
                    let payload = &compressed[2..compressed.len() - 4];
                    let mut future = pin!(terminal_png_rust::inflate::inflate_raw_bounded_async(
                        payload, limit
                    ));
                    let (decoded, consumed) =
                        crate::vfs::fuse_runtime::run_fuse_future(poll_fn(|cx| {
                            budget.tick_loop()?;
                            future.as_mut().poll(cx)
                        }))?;
                    if consumed != payload.len() {
                        return Err("PNG zTXt trailing compressed data".into());
                    }
                    let mut value = String::with_capacity(decoded.len() * 2);
                    let mut checksum = 1;
                    for chunk in decoded.chunks(65536) {
                        budget.tick_loop()?;
                        checksum = safe_bash_checksum_engine::adler32(chunk, checksum);
                        value.extend(chunk.iter().map(|&b| char::from(b)));
                    }
                    if checksum
                        != u32::from_be_bytes(
                            compressed[compressed.len() - 4..].try_into().unwrap(),
                        )
                    {
                        return Err("Invalid PNG zTXt zlib checksum".into());
                    }
                    (value, None)
                } else {
                    if raw.len() < 2 {
                        return Err("PNG truncated iTXt header".into());
                    }
                    if raw[0] > 1 {
                        return Err("Invalid PNG iTXt compression flag".into());
                    }
                    if raw[1] != 0 {
                        return Err("Invalid PNG iTXt compression method".into());
                    }
                    let mut fields = raw[2..].splitn(3, |&b| b == 0);
                    language = std::str::from_utf8(fields.next().unwrap())
                        .map_err(|_| "Invalid PNG iTXt language")?;
                    let _translated = fields.next();
                    let value = fields.next().ok_or("PNG truncated iTXt language fields")?;
                    let value = if raw[0] == 1 {
                        let remaining = budget.limits.max_input_bytes.saturating_sub(text_bytes);
                        let _scratch = memory.reserve_temporary(
                            65536 + 4096 + std::mem::size_of::<zlib_rs::Inflate>(),
                        )?;
                        let mut decoder = zlib_rs::Inflate::new(true, 15);
                        let mut buffer = [0; 4096];
                        let mut at = 0;
                        loop {
                            mcp_protocol_rust::cooperate::block_on(
                                mcp_protocol_rust::cooperate::yield_now(),
                            );
                            budget.tick_loop()?;
                            let before = decoder.total_out();
                            let maximum = buffer
                                .len()
                                .min(remaining.saturating_sub(decoded.len()).saturating_add(1));
                            let status = decoder.decompress(
                                &value[at..value.len().min(at + buffer.len())],
                                &mut buffer[..maximum],
                                zlib_rs::InflateFlush::NoFlush,
                            );
                            let read = decoder.total_in() as usize - at;
                            let written = (decoder.total_out() - before) as usize;
                            at += read;
                            let size = decoded.len() + written;
                            if size > remaining {
                                return Err(budget.record_exceeded(
                                    crate::ShellLimits::limit_error(
                                        "maxInputBytes",
                                        budget.limits.max_input_bytes,
                                    ),
                                ));
                            }
                            if size > decoded.capacity() {
                                let capacity = size
                                    .max(decoded.capacity().saturating_mul(2))
                                    .min(remaining);
                                memory.reserve(capacity)?;
                                decoded
                                    .try_reserve_exact(capacity - decoded.len())
                                    .map_err(|_| "PNG iTXt exceeds memory budget")?;
                            }
                            decoded.extend_from_slice(&buffer[..written]);
                            match status {
                                Ok(zlib_rs::Status::StreamEnd) if at == value.len() => break,
                                Ok(zlib_rs::Status::StreamEnd) | Err(_) => {
                                    return Err("Invalid PNG iTXt zlib stream".into());
                                }
                                _ if read == 0 && written == 0 => {
                                    return Err("Truncated PNG iTXt zlib stream".into());
                                }
                                _ => {}
                            }
                        }
                        // Retain admission for the UTF-8 value collected by the visitor,
                        // including replacement characters for invalid input bytes.
                        memory.reserve(decoded.len().saturating_mul(3))?;
                        decoded.as_slice()
                    } else {
                        value
                    };
                    if keyword == "XML:com.adobe.xmp" {
                        std::str::from_utf8(value).map_err(|_| "Invalid PNG XMP UTF-8")?;
                    }
                    (String::from_utf8_lossy(value).into_owned(), Some(value))
                };
                let xmp = kind == b"iTXt" && keyword == "XML:com.adobe.xmp";
                let key = super::EXIF_TAGS
                    .iter()
                    .find(|n| n.eq_ignore_ascii_case(&keyword))
                    .map_or(keyword, |s| s.to_string());
                let key = if language.is_empty() {
                    key
                } else {
                    language_key(&key, language)
                };
                text_bytes = text_bytes.saturating_add(value.len());
                if text_bytes > budget.limits.max_input_bytes {
                    return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    )));
                }
                memory.reserve(key.capacity().saturating_add(value.capacity()))?;
                if xmp {
                    super::exiftool_xmp::title(value.as_bytes(), budget)?
                        .map(|title| ("Title".into(), title, None))
                } else {
                    Some((key, value, binary))
                }
            }
            _ => None,
        };
        visit(chunk, tag);
        first = false;
    }
    if !ended {
        return Err("PNG truncated: missing IEND".into());
    }
    Ok(())
}

pub(super) fn inspect(
    bytes: &[u8],
    budget: &crate::ExecutionBudget,
    memory: &crate::budget::alloc::AllocationScope,
    mut insert: impl FnMut(&str, String, Option<&[u8]>),
) -> Result<(), String> {
    let mut error = None;
    scan(bytes, false, budget, memory, |chunk, tag| {
        if &chunk[4..8] == b"IHDR" {
            let w = u32::from_be_bytes(chunk[8..12].try_into().unwrap());
            let h = u32::from_be_bytes(chunk[12..16].try_into().unwrap());
            for (k, v) in [
                ("ImageWidth", w.to_string()),
                ("ImageHeight", h.to_string()),
                ("BitDepth", chunk[16].to_string()),
                ("ColorType", color(chunk[17]).into()),
                ("FileType", "PNG".into()),
                ("MIMEType", "image/png".into()),
                ("ImageSize", format!("{w}x{h}")),
            ] {
                insert(k, v, None);
            }
        }
        if let Some((k, v, binary)) = tag {
            insert(&k, v, binary);
        }
        if &chunk[4..8] == b"eXIf" {
            error = super::exiftool_jpeg::inspect_tiff(&chunk[8..chunk.len() - 4], |k, v, _| {
                insert(k, v, None);
            })
            .err();
        }
    })?;
    error.map_or(Ok(()), |e| Err(e.into()))
}

fn timestamp(value: &str) -> Option<[u8; 7]> {
    let b = value.as_bytes();
    if b.len() < 19
        || !matches!(b[4], b':' | b'-')
        || b[7] != b[4]
        || !matches!(b[10], b' ' | b'T')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let num = |s: &[u8], min: u16, max: u16| {
        if !s.iter().all(u8::is_ascii_digit) {
            return None;
        }
        let n = s.iter().fold(0u16, |n, b| n * 10 + u16::from(*b - b'0'));
        (min..=max).contains(&n).then_some(n)
    };
    let mut tail = &b[19..];
    if let Some(f) = tail.strip_prefix(b".") {
        let n = f.iter().take_while(|b| b.is_ascii_digit()).count();
        if n == 0 {
            return None;
        }
        tail = &f[n..];
    }
    if !tail.is_empty() && tail != b"Z" {
        if tail.len() != 6 || !matches!(tail[0], b'+' | b'-') || tail[3] != b':' {
            return None;
        }
        num(&tail[1..3], 0, 23)?;
        num(&tail[4..], 0, 59)?;
    }
    let [hi, lo] = num(&b[..4], 1, 9999)?.to_be_bytes();
    Some([
        hi,
        lo,
        num(&b[5..7], 1, 12)? as u8,
        num(&b[8..10], 1, 31)? as u8,
        num(&b[11..13], 0, 23)? as u8,
        num(&b[14..16], 0, 59)? as u8,
        num(&b[17..19], 0, 59)? as u8,
    ])
}

pub(super) fn edit(
    bytes: &[u8],
    updates: &[(String, String)],
    budget: &crate::ExecutionBudget,
) -> Result<Vec<u8>, String> {
    struct Op<'a> {
        key: &'a str,
        set: Option<&'a str>,
        remove: BTreeSet<&'a str>,
        count: usize,
    }
    let all = matches!(updates,[(k,v)] if k.eq_ignore_ascii_case("all") && v.is_empty());
    let mut ops = Vec::<Op>::new();
    let mut error = None;
    for (key, value) in updates {
        if all {
            break;
        }
        let name = key.strip_suffix(['+', '-']).unwrap_or(key);
        if !writable(name) {
            error = Some(format!("Tag write not yet supported: {name}"));
            break;
        }
        if key != name && name == "ModifyDate" {
            error = Some("Temporal shifts are not yet supported for ModifyDate".into());
            break;
        }
        if key.ends_with('+') {
            error = Some(super::exiftool_shift_error(key, value).map_or_else(
                || format!("Scalar numeric shifts are not yet supported for {name}"),
                str::to_owned,
            ));
            break;
        }
        let i = ops.iter().position(|o| o.key == name).unwrap_or_else(|| {
            ops.push(Op {
                key: name,
                set: None,
                remove: BTreeSet::new(),
                count: 0,
            });
            ops.len() - 1
        });
        if key.ends_with('-') {
            ops[i].remove.insert(value);
        } else {
            ops[i].set = Some(value);
            ops[i].remove.clear();
        }
    }
    let mut kept = SIGNATURE.to_vec();
    let mut insertion = None;
    let mut unknown = false;
    let mut exif = None;
    let mut orientation = None;
    let memory = budget.alloc_guard.scope();
    scan(bytes, all, budget, &memory, |chunk, tag| {
        if error.is_some() {
            return;
        }
        let kind = &chunk[4..8];
        if all {
            if metadata(kind) {
                return;
            }
            if !matches!(
                kind,
                b"IHDR"
                    | b"PLTE"
                    | b"IDAT"
                    | b"IEND"
                    | b"tRNS"
                    | b"gAMA"
                    | b"cHRM"
                    | b"sRGB"
                    | b"bKGD"
                    | b"pHYs"
                    | b"sBIT"
                    | b"sPLT"
                    | b"hIST"
            ) {
                unknown = true;
            }
        }
        if kind == b"IDAT" {
            insertion.get_or_insert(kept.len());
        }
        if kind == b"eXIf" {
            let data = &chunk[8..chunk.len() - 4];
            if let Err(e) = super::exiftool_jpeg::inspect_tiff(data, |k, v, _| {
                if k == "Orientation" {
                    orientation = Some(v);
                }
            }) {
                error = Some(e.into());
                return;
            }
            exif = Some(data);
            if let Some(op) = ops.iter().find(|op| op.key == "Orientation")
                && (op.set.is_some()
                    || orientation
                        .as_deref()
                        .is_some_and(|v| op.remove.contains(v)))
            {
                return;
            }
        }
        if kind == b"iTXt" && chunk[8..].starts_with(b"XML:com.adobe.xmp\0") {
            if ops.iter().any(|op| op.key == "Title") {
                error = Some("PNG XMP Title edits not yet supported".into());
            }
            kept.extend_from_slice(chunk);
            return;
        }
        if let Some((key, value, _)) = tag
            && key != "Orientation"
            && (key == "ModifyDate") == (kind == b"tIME")
            && let Some(op) = ops.iter_mut().find(|o| o.key == key)
        {
            op.count += 1;
            if op.set.is_some() || op.remove.contains(value.as_str()) {
                return;
            }
        }
        kept.extend_from_slice(chunk);
    })?;
    if unknown {
        return Err("PNG all deletion with unqualified chunks is not yet supported".into());
    }
    if let Some(e) = error {
        return Err(e);
    }
    let at = insertion.unwrap();
    let mut added = Vec::new();
    let limit = budget.limits.max_output_bytes;
    for op in ops {
        let (kind, data, count) = if op.key == "Orientation" {
            let value = if let Some(v) = op.set {
                if op.remove.contains(v) { "" } else { v }
            } else if orientation
                .as_deref()
                .is_some_and(|v| op.remove.contains(v))
            {
                ""
            } else {
                continue;
            };
            if exif.is_none() && value.is_empty() {
                continue;
            }
            (
                b"eXIf",
                super::exiftool_jpeg::edit_tiff(exif, &[(op.key.into(), value.into())], budget)?,
                1,
            )
        } else {
            let Some(v) = op.set.filter(|v| !v.is_empty() && !op.remove.contains(v)) else {
                continue;
            };
            if op.key == "ModifyDate" {
                (
                    b"tIME",
                    timestamp(v)
                        .ok_or("PNG timestamp syntax/range not yet supported")?
                        .to_vec(),
                    1,
                )
            } else {
                let mut data = op.key.as_bytes().to_vec();
                let kind = if v.is_ascii() {
                    data.push(0);
                    b"tEXt"
                } else {
                    data.extend_from_slice(&[0; 5]);
                    b"iTXt"
                };
                data.extend_from_slice(v.as_bytes());
                (kind, data, op.count.max(1))
            }
        };
        let size = data.len() + 12;
        if size.saturating_mul(count) > limit.saturating_sub(kept.len()).saturating_sub(added.len())
        {
            return Err(
                budget.record_exceeded(crate::ShellLimits::limit_error("maxOutputBytes", limit))
            );
        }
        let start = added.len();
        added.extend_from_slice(&(data.len() as u32).to_be_bytes());
        added.extend_from_slice(kind);
        added.extend_from_slice(&data);
        added.extend_from_slice(&crc32(&added[start + 4..], 0).to_be_bytes());
        for _ in 1..count {
            added.extend_from_within(start..start + size);
        }
    }
    budget.check_cancelled()?;
    kept.splice(at..at, added);
    Ok(kept)
}

#[cfg(test)]
mod tests {
    #[test]
    fn cancellation_between_png_chunks_stops_before_compressed_text() {
        let png = crate::commands::archive::base64_decode("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFHpUWHRUaXRsZQAAeJzLSM3JyQcABiwCFQd0PbkAAAAGYktHRAD/AP8A/6C9p5MAAAAlSURBVDiNY2AYaMAIY/xnYPhPQCEjNnEmSl0wasBgMGAUDAYAADJTAhB4OsMeAAAAAElFTkSuQmCC").unwrap();
        let budget = crate::ExecutionBudget::default();
        let error = super::inspect(&png, &budget, &budget.alloc_guard.scope(), |key, _, _| {
            assert_ne!(key, "Title");
            budget.cancel_token.cancel();
        })
        .unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
