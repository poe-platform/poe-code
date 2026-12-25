use super::TarEntry;
use std::fmt::Write;
#[path = "tar_sparse.rs"]
mod sparse;

const MAX_TIMESTAMP_NS: i128 = 8_640_000_000_000_000_000_000;

fn split_name(name: &str) -> Option<(&str, &str)> {
    if name.contains('\0') {
        return None;
    }
    if name.len() <= 100 {
        return Some((name, ""));
    }
    let (i, _) = name
        .rmatch_indices('/')
        .find(|(i, _)| (1..=155).contains(i) && (1..=100).contains(&(name.len() - i - 1)))?;
    Some((&name[i + 1..], &name[..i]))
}

pub(super) fn display(path: &str) -> String {
    let mut out = String::new();
    for c in path.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\0'..='\x1f' | '\x7f' => write!(out, "\\{:03o}", c as u32).unwrap(),
            _ => out.push(c),
        }
    }
    out
}

fn record(records: &mut String, key: &str, value: &str) {
    let payload = key.len() + value.len() + 3;
    let mut len = payload + 1;
    loop {
        let next = payload + len.ilog10() as usize + 1;
        if len == next {
            break;
        }
        len = next;
    }
    writeln!(records, "{len} {key}={value}").unwrap();
}

fn decimal_time(time: i128) -> String {
    let sign = if time < 0 { "-" } else { "" };
    let magnitude = time.unsigned_abs();
    let seconds = magnitude / 1_000_000_000;
    let nanos = magnitude % 1_000_000_000;
    if nanos == 0 {
        format!("{sign}{seconds}")
    } else {
        format!("{sign}{seconds}.{nanos:09}")
            .trim_end_matches('0')
            .to_owned()
    }
}

fn parse_time(value: &str) -> Option<i128> {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (seconds, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if seconds.is_empty()
        || !seconds.bytes().all(|b| b.is_ascii_digit())
        || unsigned.contains('.')
            && (fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    // Filesystem timestamps have nanosecond precision; discard finer digits.
    let nanos = fraction
        .bytes()
        .take(9)
        .fold(0_i128, |n, b| n * 10 + i128::from(b - b'0'))
        * 10_i128.pow(9 - fraction.len().min(9) as u32);
    let time = seconds
        .parse::<i128>()
        .ok()?
        .checked_mul(1_000_000_000)?
        .checked_add(nanos)?;
    if time > MAX_TIMESTAMP_NS {
        return None;
    }
    Some(if value.starts_with('-') { -time } else { time })
}

fn header(
    (name, prefix): (&str, &str),
    link: &str,
    kind: u8,
    mode: u32,
    owner: [u32; 2],
    mtime: u64,
    size: usize,
) -> [u8; 512] {
    let mut h = [0; 512];
    h[..name.len()].copy_from_slice(name.as_bytes());
    h[345..345 + prefix.len()].copy_from_slice(prefix.as_bytes());
    h[157..157 + link.len()].copy_from_slice(link.as_bytes());
    h[100..107].copy_from_slice(format!("{:07o}", mode & 0o7777).as_bytes());
    h[108..115].copy_from_slice(format!("{:07o}", owner[0]).as_bytes());
    h[116..123].copy_from_slice(format!("{:07o}", owner[1]).as_bytes());
    h[124..135].copy_from_slice(format!("{size:011o}").as_bytes());
    h[136..147].copy_from_slice(format!("{mtime:011o}").as_bytes());
    h[148..156].fill(b' ');
    h[156] = kind;
    h[257..265].copy_from_slice(b"ustar\x0000");
    h[329..336].fill(b'0');
    h[337..344].fill(b'0');
    let sum: u32 = h.iter().map(|&b| u32::from(b)).sum();
    h[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    h
}

fn gnu_number(field: &mut [u8], value: i128) {
    let width = field.len() - 1;
    if (0..1_i128 << (width * 3)).contains(&value) {
        field[..width].copy_from_slice(format!("{value:0width$o}").as_bytes());
    } else {
        let bytes = value.to_be_bytes();
        field.copy_from_slice(&bytes[bytes.len() - field.len()..]);
        field[0] |= 0x80;
    }
}

fn write_gnu_member(out: &mut Vec<u8>, e: &TarEntry, owner_names: [&str; 2]) {
    // GNU puts the long link before the long name when both are needed.
    for (kind, body) in [
        (b'K', e.linkname.as_bytes()),
        (b'L', e.name.as_bytes()),
        (e.typeflag, e.content.as_slice()),
    ] {
        let extended = matches!(kind, b'K' | b'L');
        if extended && body.len() <= 100 {
            continue;
        }
        let mut h = [0; 512];
        let (name, link, mode, owner, mtime) = if extended {
            (
                b"././@LongLink".as_slice(),
                b"".as_slice(),
                0o644,
                [0, 0],
                0,
            )
        } else {
            (
                e.name.as_bytes(),
                e.linkname.as_bytes(),
                e.mode & 0o7777,
                [e.uid, e.gid],
                e.mtime_ns.div_euclid(1_000_000_000),
            )
        };
        h[..name.len().min(100)].copy_from_slice(&name[..name.len().min(100)]);
        h[157..157 + link.len().min(100)].copy_from_slice(&link[..link.len().min(100)]);
        gnu_number(&mut h[100..108], mode.into());
        gnu_number(&mut h[108..116], owner[0].into());
        gnu_number(&mut h[116..124], owner[1].into());
        gnu_number(
            &mut h[124..136],
            (body.len() + usize::from(extended)) as i128,
        );
        gnu_number(&mut h[136..148], mtime);
        h[148..156].fill(b' ');
        h[156] = kind;
        h[257..265].copy_from_slice(b"ustar  \0");
        if !extended {
            for (name, offset) in owner_names.into_iter().zip([265, 297]) {
                h[offset..offset + name.len()].copy_from_slice(name.as_bytes());
            }
        }
        let sum: u32 = h.iter().map(|&b| u32::from(b)).sum();
        h[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        out.extend_from_slice(&h);
        out.extend_from_slice(body);
        if extended {
            out.push(0);
        }
        out.resize(out.len().next_multiple_of(512), 0);
    }
}

pub(super) fn write_member(
    out: &mut Vec<u8>,
    e: &TarEntry,
    format: &str,
    mut owner_names: [&str; 2],
) -> Result<(), String> {
    if !(-MAX_TIMESTAMP_NS..=MAX_TIMESTAMP_NS).contains(&e.mtime_ns) {
        return Err("invalid source mtime".into());
    }
    let pax = matches!(format, "pax" | "posix");
    let v7 = format == "v7";
    let mut records = String::new();
    if !v7 {
        for (name, key) in owner_names.iter_mut().zip(["uname", "gname"]) {
            if name.contains('\0') {
                return Err(format!("invalid {key}"));
            }
            if name.len() > 32 || pax && !name.is_ascii() {
                if !pax {
                    return Err(format!(
                        "name does not fit {key} field; requires PAX format"
                    ));
                }
                record(&mut records, key, name);
                *name = "";
            }
        }
    }
    if format == "gnu" {
        write_gnu_member(out, e, owner_names);
        return Ok(());
    }
    let names = if v7 {
        if e.name.len() > 100 || e.name.contains('\0') {
            return Err("name does not fit V7 header".into());
        }
        Some((e.name.as_str(), ""))
    } else {
        split_name(&e.name).filter(|_| !pax || e.name.is_ascii())
    }
    .unwrap_or_else(|| {
        record(&mut records, "path", &e.name);
        ("PaxEntry", "")
    });
    let link =
        if e.linkname.len() > 100 || pax && !e.linkname.is_ascii() || e.linkname.contains('\0') {
            if v7 {
                return Err("link does not fit V7 header".into());
            }
            record(&mut records, "linkpath", &e.linkname);
            "PaxLink"
        } else {
            &e.linkname
        };
    let mut owner = [e.uid, e.gid];
    for (id, key) in owner.iter_mut().zip(["uid", "gid"]) {
        if *id > 0o7777777 {
            record(&mut records, key, &id.to_string());
            *id = 0;
        }
    }
    let size = e.content.len();
    let header_size = if size as u64 > 0o77777777777 {
        record(&mut records, "size", &size.to_string());
        0
    } else {
        size
    };
    let mtime = if pax {
        e.mtime_ns
    } else {
        e.mtime_ns.div_euclid(1_000_000_000) * 1_000_000_000
    };
    let seconds = mtime / 1_000_000_000;
    let mtime = if mtime % 1_000_000_000 != 0 || !(0..=0o77777777777).contains(&seconds) {
        record(&mut records, "mtime", &decimal_time(mtime));
        0
    } else {
        seconds as u64
    };
    if pax && let Some(t) = e.atime_ns {
        if !(-MAX_TIMESTAMP_NS..=MAX_TIMESTAMP_NS).contains(&t) {
            return Err("invalid source atime".into());
        }
        record(&mut records, "atime", &decimal_time(t));
    }
    if !records.is_empty() {
        if !pax {
            let message = format!("metadata requires PAX format: {}", display(&e.name));
            let clipped =
                String::from_utf16_lossy(&message.encode_utf16().take(1024).collect::<Vec<_>>());
            return Err(display(&clipped));
        }
        if records.len() > 65536 {
            return Err("PAX header byte limit exceeded".into());
        }
        out.extend_from_slice(&header(
            ("PaxHeader", ""),
            "",
            b'x',
            0o644,
            owner,
            mtime,
            records.len(),
        ));
        out.extend_from_slice(records.as_bytes());
        out.resize(out.len().next_multiple_of(512), 0);
    }
    let mut block = header(names, link, e.typeflag, e.mode, owner, mtime, header_size);
    if v7 {
        block[257..].fill(0);
        if e.typeflag == b'0' {
            block[156] = 0;
        }
    } else {
        for (name, offset) in owner_names.into_iter().zip([265, 297]) {
            block[offset..offset + name.len()].copy_from_slice(name.as_bytes());
        }
    }
    block[148..156].fill(b' ');
    let sum: u32 = block.iter().map(|&b| u32::from(b)).sum();
    block[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    out.extend_from_slice(&block);
    out.extend_from_slice(&e.content);
    out.resize(out.len().next_multiple_of(512), 0);
    Ok(())
}

fn number(field: &[u8], signed: bool) -> Result<i64, &'static str> {
    let mut n: i128 = 0;
    if field[0] & 0x80 != 0 {
        n = i128::from(field[0] & 0x7f);
        for &b in &field[1..] {
            n = n * 256 + i128::from(b);
        }
        if field[0] & 0x40 != 0 {
            n -= 1_i128 << (field.len() * 8 - 1);
        }
    } else {
        let padding = |&b: &u8| b == 0 || b == b' ';
        if let Some(start) = field.iter().position(|b| !padding(b)) {
            let end = field.iter().rposition(|b| !padding(b)).unwrap();
            for &b in &field[start..=end] {
                if !(b'0'..=b'7').contains(&b) {
                    return Err("invalid octal numeric field");
                }
                n = n * 8 + i128::from(b - b'0');
            }
        }
    }
    if n.abs() >= 1 << 53 || (!signed && n < 0) {
        return Err("invalid or oversized numeric field");
    }
    Ok(n as i64)
}

fn text(bytes: &[u8]) -> Result<&str, &'static str> {
    std::str::from_utf8(bytes).map_err(|_| "invalid UTF-8 archive name or metadata")
}

fn read_pax<'a>(
    mut data: &'a [u8],
    fields: &mut std::collections::BTreeMap<&'a str, &'a str>,
    sparse_map: &mut Vec<&'a str>,
) -> Result<(), String> {
    if data.len() > 65536 {
        return Err("PAX header byte limit exceeded".into());
    }
    while !data.is_empty() {
        let space = data
            .iter()
            .take(17)
            .position(|&b| b == b' ')
            .ok_or("invalid PAX record length")?;
        if space == 0 || data[0] == b'0' || !data[..space].iter().all(u8::is_ascii_digit) {
            return Err("invalid PAX record length".into());
        }
        let length = text(&data[..space])?
            .parse::<usize>()
            .map_err(|_| "invalid PAX record framing")?;
        let record = data
            .get(space + 1..length)
            .filter(|r| r.len() >= 3)
            .and_then(|r| r.strip_suffix(b"\n"))
            .ok_or("invalid PAX record framing")?;
        data = &data[length..];
        let eq = record
            .iter()
            .position(|&b| b == b'=')
            .ok_or("invalid PAX key/value")?;
        let key = text(&record[..eq])?;
        if key.is_empty() || key.contains(['\0', '\n']) {
            return Err("invalid PAX key/value".into());
        }
        if matches!(
            key,
            "SCHILY.realsize"
                | "SCHILY.filetype"
                | "SCHILY.offset"
                | "SCHILY.dev"
                | "SCHILY.ino"
                | "SCHILY.nlink"
                | "SUN.holesdata"
                | "LIBARCHIVE.symlinktype"
        ) || key.starts_with("GNU.sparse.") && !sparse::KEYS.contains(&key)
            || key.starts_with("GNU.volume.")
        {
            return Err(format!("unsupported PAX keyword: {key}"));
        }
        if !matches!(
            key,
            "path"
                | "linkpath"
                | "size"
                | "uid"
                | "gid"
                | "mtime"
                | "atime"
                | "ctime"
                | "uname"
                | "gname"
                | "comment"
                | "charset"
                | "hdrcharset"
        ) && !sparse::KEYS.contains(&key)
        {
            continue;
        }
        let value = text(&record[eq + 1..])?;
        if value.contains('\0') {
            return Err("invalid PAX key/value".into());
        }
        if key == "hdrcharset" && !matches!(value, "" | "ISO-IR 10646 2000 UTF-8") {
            return Err("unsupported PAX header charset".into());
        }
        if matches!(key, "GNU.sparse.offset" | "GNU.sparse.numbytes") {
            let expected = if sparse_map.len().is_multiple_of(2) {
                "GNU.sparse.offset"
            } else {
                "GNU.sparse.numbytes"
            };
            if key != expected || sparse_map.len() >= 16384 {
                return Err("invalid GNU sparse map order or size".into());
            }
            sparse_map.push(value);
        }
        fields.insert(key, value);
    }
    Ok(())
}

// Copy whole records, including extended metadata and padding. Never regenerate an
// existing member: its header can carry fields our writer does not produce.
pub(super) fn copy_members(
    data: &[u8],
    ignore_zeros: bool,
    out: &mut Vec<u8>,
    mut keep: impl FnMut(&str, Option<i128>) -> bool,
) -> Result<(), String> {
    if data.starts_with(b"\x1f\x8b") || data.starts_with(b"BZh") || data.starts_with(b"\xfd7zXZ\0")
    {
        return Err("cannot modify compressed archives".into());
    }
    let trailing = read_members(data, ignore_zeros, true, |member, raw| {
        if keep(member.name, member.mtime_ns) {
            out.extend_from_slice(raw.ok_or("archive changed during preparation")?);
        }
        Ok(())
    })?;
    out.extend_from_slice(trailing);
    Ok(())
}

pub(super) struct Member<'a> {
    pub name: &'a str,
    pub linkname: &'a str,
    pub typeflag: u8,
    pub mode: u32,
    pub uid: Option<u64>,
    pub gid: Option<u64>,
    pub mtime_ns: Option<i128>,
    pub atime_ns: Option<i128>,
    pub size: u64,
    pub device: Option<(u64, u64)>,
    pub content: &'a [u8],
    pub sparse: Option<sparse::Sparse>,
}

// Return any trailing global headers so mutations retain their state for new
// members. Other extended headers must be followed by a member.
pub(super) fn read_members(
    data: &[u8],
    ignore_zeros: bool,
    mutation: bool,
    mut visit: impl FnMut(Member<'_>, Option<&[u8]>) -> Result<(), String>,
) -> Result<&[u8], String> {
    let (mut start, mut pos) = (0, 0);
    let mut pending = false;
    let mut fields = std::collections::BTreeMap::new();
    let mut global = std::collections::BTreeMap::new();
    let mut sparse_map = Vec::new();
    let (mut long_name, mut long_link) = (None, None);
    loop {
        // Ordinary reads accept EOF in the next header; payloads and mutation
        // still require complete records. The pending-header check below remains.
        if pos != 0
            && ((!mutation && data.len() - pos < 512) || (ignore_zeros && pos == data.len()))
        {
            break;
        }
        let block = data
            .get(pos..)
            .and_then(|r| r.get(..512))
            .ok_or("truncated archive")?;
        pos += 512;
        if block.iter().all(|&b| b == 0) {
            if ignore_zeros {
                if !pending {
                    start = pos;
                }
                continue;
            }
            let second = data[pos..].get(..512).ok_or("truncated archive")?;
            if second.iter().any(|&b| b != 0) {
                return Err("missing second end-of-archive block".into());
            }
            if pending {
                return Err("orphan extended header at end of archive".into());
            }
            let trailing = &data[pos + 512..];
            if mutation && trailing.iter().any(|&b| b != 0) {
                return Err(
                    "nonzero trailing archive data or concatenated archive is unsupported".into(),
                );
            }
            if mutation && !trailing.len().is_multiple_of(512) {
                return Err("truncated archive trailing record".into());
            }
            return Ok(&data[start..pos - 512]);
        }
        let expected = number(&block[148..156], false)?;
        let sum: i64 = block[..148]
            .iter()
            .chain(&block[156..])
            .map(|&b| i64::from(b))
            .sum();
        if sum + 8 * 32 != expected {
            return Err("header checksum mismatch".into());
        }
        let posix = &block[257..265] == b"ustar\x0000";
        let v7 = block[257..265].iter().all(|&b| b == 0);
        if !posix && !v7 && &block[257..265] != b"ustar  \0" {
            return Err(
                "unsupported archive format (expected V7, USTAR, PAX, or GNU basic headers)".into(),
            );
        }
        let mode = number(&block[100..108], false)?;
        let device = if !v7 {
            let major = number(&block[329..337], false)? as u64;
            let minor = number(&block[337..345], false)? as u64;
            matches!(block[156], b'3' | b'4').then_some((major, minor))
        } else {
            None
        };
        if mode > 0o7777 {
            return Err("invalid archive permission bits".into());
        }
        let mut kind = block[156];
        if matches!(kind, b'x' | b'g' | b'L' | b'K') {
            let size = usize::try_from(number(&block[124..136], false)?)
                .map_err(|_| "truncated archive")?;
            let body = data[pos..].get(..size).ok_or("truncated archive")?;
            pos += size;
            let padding = (512 - size % 512) % 512;
            if padding > data.len() - pos {
                return Err("truncated archive body".into());
            }
            pos += padding;
            if kind == b'g' {
                read_pax(body, &mut global, &mut Vec::new())?;
                if global.keys().any(|key| key.starts_with("GNU.sparse.")) {
                    return Err("global GNU sparse metadata is unsupported".into());
                }
            } else if kind == b'x' {
                read_pax(body, &mut fields, &mut sparse_map)?;
                pending = true;
            } else {
                let name = text(
                    body.strip_suffix(&[0])
                        .ok_or("invalid GNU long-name record")?,
                )?;
                if name.is_empty() || name.contains('\0') {
                    return Err("invalid empty, NUL, or non-Unicode path".into());
                }
                if kind == b'L' {
                    long_name = Some(name);
                } else {
                    long_link = Some(name);
                }
                pending = true;
            }
            continue;
        }
        for (&key, &value) in &global {
            fields.entry(key).or_insert(value);
        }
        for (&key, &value) in &fields {
            if value.is_empty() {
                continue;
            }
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            if matches!(key, "size" | "uid" | "gid")
                && !(digits(value) && value.parse::<u64>().is_ok_and(|n| n < 1 << 53))
            {
                return Err(format!("invalid PAX {key}"));
            }
            if matches!(key, "mtime" | "ctime" | "atime") && parse_time(value).is_none() {
                return Err(format!("invalid PAX {key}"));
            }
        }
        let string =
            |range: std::ops::Range<usize>| text(block[range].split(|&b| b == 0).next().unwrap());
        let prefixed;
        let name = if let Some(s) = fields
            .get("GNU.sparse.name")
            .or(fields.get("path"))
            .copied()
            .or(long_name.take())
        {
            s
        } else {
            let raw = string(0..100)?;
            let prefix = if posix { string(345..500)? } else { "" };
            if prefix.is_empty() {
                raw
            } else {
                prefixed = format!("{prefix}/{raw}");
                &prefixed
            }
        };
        if name.is_empty() {
            return Err("missing effective path".into());
        }
        let link = match fields.get("linkpath").copied().or(long_link.take()) {
            Some(s) => s,
            None => string(157..257)?,
        };
        if matches!(kind, b'1' | b'2') && link.is_empty() {
            return Err("missing effective linkpath".into());
        }
        let numeric = |key, range, signed| -> Result<Option<f64>, &'static str> {
            match fields.get(key) {
                Some(&"") => Ok(None),
                Some(s) => Ok(s.parse().ok()),
                None => Ok(Some(number(&block[range], signed)? as f64)),
            }
        };
        let mut size = numeric("size", 124..136, false)?.ok_or("missing effective size")? as u64;
        let uid = numeric("uid", 108..116, false)?.map(|n| n as u64);
        let gid = numeric("gid", 116..124, false)?.map(|n| n as u64);
        let mtime_ns = match fields.get("mtime") {
            Some(&"") => None,
            Some(value) => parse_time(value),
            None => Some(i128::from(number(&block[136..148], true)?) * 1_000_000_000),
        };
        if mtime_ns.is_some_and(|n| !(-MAX_TIMESTAMP_NS..=MAX_TIMESTAMP_NS).contains(&n)) {
            return Err("archive timestamp is outside the supported range".into());
        }
        if kind == 0 {
            kind = b'0';
        }
        let sparse = sparse::read(block, &fields, &sparse_map, data, &mut pos, &mut size)?;
        if sparse.is_some() {
            kind = b'0';
        }
        if kind == b'0' && name.ends_with('/') {
            kind = b'5';
        }
        if !matches!(kind, b'0' | b'1' | b'2' | b'3' | b'4' | b'5' | b'6') {
            return Err(format!(
                "unsupported archive entry type: {}",
                display(&char::from(kind).to_string())
            ));
        }
        if kind != b'0' && size != 0 {
            return Err("non-file entry has a nonzero payload size".into());
        }
        let available = (data.len() - pos) as u64;
        let padded = size.next_multiple_of(512);
        let end = pos + padded.min(available) as usize;
        visit(
            Member {
                name,
                linkname: link,
                typeflag: kind,
                mode: mode as u32,
                uid,
                gid,
                mtime_ns,
                atime_ns: fields.get("atime").map_or(mtime_ns, |s| parse_time(s)),
                size: sparse.as_ref().map_or(size, |s| s.size),
                device,
                content: &data[pos..pos + size.min(available) as usize],
                sparse,
            },
            (padded <= available).then(|| &data[start..end]),
        )?;
        if padded > available {
            return Err("truncated archive body".into());
        }
        pos = end;
        start = pos;
        pending = false;
        fields.clear();
        sparse_map.clear();
    }
    if pending {
        return Err("orphan extended header at end of archive".into());
    }
    Ok(&data[start..pos])
}

#[cfg(test)]
#[path = "tar_global_pax_tests.rs"]
mod global_pax_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ustar_name_limits_count_bytes_and_reject_nul() {
        for name in [
            "é".repeat(51),
            format!("{}/a", "文".repeat(52)),
            format!("dir/{}", "é".repeat(51)),
            "文\0.txt".into(),
        ] {
            assert!(split_name(&name).is_none(), "{name:?}");
        }
    }

    #[test]
    fn utf8_link_fields_keep_ustar_limits_and_pax_records() {
        for link in [
            "文.txt".to_owned(),
            "é".repeat(50),
            "é".repeat(51),
            "文\0.txt".into(),
        ] {
            let entry = TarEntry {
                name: "文.txt".into(),
                typeflag: b'2',
                mode: 0o777,
                mtime_ns: 1_000_000_000,
                atime_ns: None,
                uid: 0,
                gid: 0,
                linkname: link.clone(),
                content: Vec::new(),
            };
            let mut archive = Vec::new();
            let result = write_member(&mut archive, &entry, "ustar", ["", ""]);
            if link.len() > 100 || link.contains('\0') {
                assert!(result.unwrap_err().contains("metadata requires PAX format"));
                assert!(archive.is_empty());
                continue;
            }
            result.unwrap();
            assert_eq!(archive[156], b'2');
            assert_eq!(&archive[157..157 + link.len()], link.as_bytes());
            archive.clear();
            write_member(&mut archive, &entry, "pax", ["", ""]).unwrap();
            assert_eq!(archive[156], b'x');
            let records = std::str::from_utf8(&archive[512..1024]).unwrap();
            assert!(records.contains("path=文.txt\n"));
            assert!(records.contains(&format!("linkpath={link}\n")));
        }
    }

    #[test]
    fn ustar_malformed_utf8_fields_remain_invalid() {
        for offset in [0, 157, 345] {
            let mut block = header(("a", ""), "b", b'2', 0o777, [0, 0], 1, 0);
            block[offset] = 0xff;
            block[148..156].fill(b' ');
            let sum: u32 = block.iter().map(|&b| u32::from(b)).sum();
            block[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
            let mut archive = block.to_vec();
            archive.resize(1536, 0);
            assert_eq!(
                read_members(&archive, false, false, |_, _| panic!(
                    "invalid member visited"
                )),
                Err("invalid UTF-8 archive name or metadata".into())
            );
        }
    }

    #[test]
    fn partial_trailing_header_matches_gnu_tar() {
        let block = header(("a.txt", ""), "", b'0', 0o644, [0, 0], 0, 3);
        let mut member = block.to_vec();
        member.extend_from_slice(b"hi\n");
        member.resize(1024, 0);
        // GNU tar 1.35 lists the complete member and exits successfully.
        for trailing in [0, 1, 100, 511] {
            let mut archive = member.clone();
            archive.extend_from_slice(&block[..trailing]);
            let mut listing = String::new();
            assert_eq!(
                read_members(&archive, false, false, |entry, _| {
                    listing.push_str(entry.name);
                    listing.push('\n');
                    assert_eq!(entry.content, b"hi\n");
                    Ok(())
                }),
                Ok([].as_slice())
            );
            assert_eq!(listing, "a.txt\n");
            assert!(read_members(&archive, false, true, |_, _| Ok(())).is_err());
        }
    }

    #[test]
    fn partial_trailing_header_keeps_malformed_archives_invalid() {
        let block = header(("a.txt", ""), "", b'0', 0o644, [0, 0], 0, 3);
        let mut member = block.to_vec();
        member.extend_from_slice(b"hi\n");
        member.resize(1024, 0);
        for (archive, diagnostic) in [
            (&member[..100], "truncated archive"),
            (&member[..514], "truncated archive body"),
            (&member[..515], "truncated archive body"),
        ] {
            assert_eq!(
                read_members(archive, false, false, |_, _| Ok(())),
                Err(diagnostic.into())
            );
        }
        let mut archive = member.clone();
        let mut bad = block;
        bad[0] = 0;
        archive.extend_from_slice(&bad);
        assert_eq!(
            read_members(&archive, false, false, |_, _| Ok(())),
            Err("header checksum mismatch".into())
        );
        member.extend_from_slice(&header(("PaxHeader", ""), "", b'x', 0o644, [0, 0], 0, 0));
        member.extend_from_slice(&block[..100]);
        assert_eq!(
            read_members(&member, false, false, |_, _| Ok(())),
            Err("orphan extended header at end of archive".into())
        );
    }

    fn pax_archive(fields: &[(&str, &str)]) -> Vec<u8> {
        let mut records = String::new();
        for &(key, value) in fields {
            record(&mut records, key, value);
        }
        let mut archive =
            header(("PaxHeader", ""), "", b'x', 0o644, [0, 0], 0, records.len()).to_vec();
        archive.extend_from_slice(records.as_bytes());
        archive.resize(archive.len().next_multiple_of(512), 0);
        archive.extend_from_slice(&header(("stored", ""), "", b'0', 0o644, [0, 0], 0, 3));
        archive.extend_from_slice(b"ABC");
        archive.resize(archive.len().next_multiple_of(512), 0);
        archive.resize(archive.len() + 1024, 0);
        archive
    }

    #[test]
    fn sparse_pax_member_is_read_and_copied_without_rewriting() {
        let archive = pax_archive(&[
            ("GNU.sparse.size", "12"),
            ("GNU.sparse.numblocks", "2"),
            ("GNU.sparse.map", "2,2,8,1"),
            ("GNU.sparse.name", "sparse"),
        ]);
        let mut names = Vec::new();
        read_members(&archive, false, false, |entry, _| {
            names.push(entry.name.to_owned());
            assert_eq!(entry.size, 12);
            assert_eq!(entry.content, b"ABC");
            assert_eq!(entry.sparse.unwrap().blocks, [(2, 2), (8, 1)]);
            Ok(())
        })
        .unwrap();
        assert_eq!(names, ["sparse"]);
        let mut copied = Vec::new();
        copy_members(&archive, false, &mut copied, |_, _| true).unwrap();
        assert_eq!(copied, archive[..archive.len() - 1024]);
    }

    #[test]
    fn invalid_sparse_maps_fail_before_visiting_the_member() {
        for (key, value, error) in [
            ("GNU.sparse.map", "2,2,3,1", "invalid GNU sparse extent"),
            ("GNU.sparse.map", "2,2,12,1", "invalid GNU sparse extent"),
            (
                "GNU.sparse.map",
                "2,1,8,1",
                "GNU sparse payload size mismatch",
            ),
            ("GNU.sparse.map", "-1,2,8,1", "invalid GNU sparse number"),
            ("GNU.sparse.map", "2,2,8", "invalid GNU sparse map"),
            (
                "GNU.sparse.numblocks",
                "3",
                "GNU sparse block count mismatch",
            ),
            (
                "GNU.sparse.size",
                "9007199254740992",
                "invalid GNU sparse number",
            ),
            ("GNU.sparse.major", "2", "unsupported GNU sparse version"),
        ] {
            let archive = pax_archive(&[
                ("GNU.sparse.size", "12"),
                ("GNU.sparse.numblocks", "2"),
                ("GNU.sparse.map", "2,2,8,1"),
                (key, value),
            ]);
            assert_eq!(
                read_members(&archive, false, false, |_, _| panic!(
                    "invalid member visited"
                ))
                .unwrap_err(),
                error
            );
        }
        let archive = pax_archive(&[("GNU.sparse.size", "12")]);
        assert_eq!(
            read_members(&archive, false, false, |_, _| panic!(
                "incomplete map visited"
            ))
            .unwrap_err(),
            "missing GNU sparse block count"
        );
    }

    #[test]
    fn repeated_sparse_offsets_keep_their_order_and_truncation_is_atomic() {
        let mut archive = pax_archive(&[
            ("GNU.sparse.size", "12"),
            ("GNU.sparse.numblocks", "2"),
            ("GNU.sparse.offset", "2"),
            ("GNU.sparse.numbytes", "2"),
            ("GNU.sparse.offset", "8"),
            ("GNU.sparse.numbytes", "1"),
        ]);
        read_members(&archive, false, false, |entry, _| {
            assert_eq!(entry.sparse.unwrap().blocks, [(2, 2), (8, 1)]);
            Ok(())
        })
        .unwrap();
        archive.truncate(1538);
        assert_eq!(
            read_members(&archive, false, false, |_, _| panic!(
                "truncated member visited"
            ))
            .unwrap_err(),
            "truncated GNU sparse payload"
        );
        let archive = pax_archive(&[
            ("GNU.sparse.size", "12"),
            ("GNU.sparse.numblocks", "1"),
            ("GNU.sparse.numbytes", "3"),
            ("GNU.sparse.offset", "2"),
        ]);
        assert!(
            read_members(&archive, false, false, |_, _| panic!("invalid map visited"))
                .unwrap_err()
                .contains("map order")
        );
    }

    #[test]
    fn unsupported_metadata_and_ambiguous_mutations_remain_rejected() {
        for key in [
            "GNU.volume.size",
            "GNU.sparse.future",
            "SCHILY.realsize",
            "SCHILY.filetype",
            "SCHILY.offset",
            "SCHILY.dev",
            "SCHILY.ino",
            "SCHILY.nlink",
            "SUN.holesdata",
            "LIBARCHIVE.symlinktype",
        ] {
            let archive = pax_archive(&[(key, "1")]);
            assert_eq!(
                read_members(&archive, false, false, |_, _| panic!(
                    "unsupported member visited"
                ))
                .unwrap_err(),
                format!("unsupported PAX keyword: {key}")
            );
        }
        let mut archive = pax_archive(&[("alien", "ignored")]);
        let original = archive.clone();
        archive.extend_from_slice(&original);
        let mut copied = Vec::new();
        assert!(
            copy_members(&archive, false, &mut copied, |_, _| true)
                .unwrap_err()
                .contains("nonzero trailing")
        );
        copied.clear();
        copy_members(&archive, true, &mut copied, |_, _| true).unwrap();
        assert_eq!(copied.len(), (original.len() - 1024) * 2);
        let mut tail = original;
        tail.push(1);
        assert!(
            copy_members(&tail, false, &mut Vec::new(), |_, _| true)
                .unwrap_err()
                .contains("nonzero trailing")
        );
    }

    #[test]
    fn decimal_timestamps_keep_nanoseconds_and_supported_bounds() {
        for (text, nanos) in [
            ("0", 0),
            ("1700000000", 1_700_000_000_000_000_000),
            ("1700000000.123456789", 1_700_000_000_123_456_789),
            ("1700000000.000000001", 1_700_000_000_000_000_001),
            ("0.125", 125_000_000),
            ("-0.000000001", -1),
            ("-1700000000.123456789", -1_700_000_000_123_456_789),
            ("8640000000000", MAX_TIMESTAMP_NS),
            ("-8640000000000", -MAX_TIMESTAMP_NS),
        ] {
            assert_eq!(parse_time(text), Some(nanos), "{text}");
            assert_eq!(decimal_time(nanos), text);
        }
        assert_eq!(
            parse_time("1700000000.1234567899"),
            Some(1_700_000_000_123_456_789)
        );
        assert_eq!(parse_time("-0.0000000019"), Some(-1));
        assert_eq!(parse_time("0001.0000000000"), Some(1_000_000_000));
    }

    #[test]
    fn malformed_and_out_of_range_timestamps_are_rejected() {
        for text in [
            "",
            "-",
            "+1",
            ".1",
            "1.",
            "1.2.3",
            "NaN",
            "inf",
            "1e2",
            " 1",
            "1.000000000x",
            "8640000000000.000000001",
            "-8640000000000.000000001",
            "999999999999999999999999999999999999999999",
        ] {
            assert_eq!(parse_time(text), None, "{text}");
        }
    }
}
