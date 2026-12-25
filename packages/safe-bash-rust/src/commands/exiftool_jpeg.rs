use std::collections::{BTreeMap, BTreeSet};

#[path = "exiftool_xmp.rs"]
mod xmp;

type Result<T> = std::result::Result<T, &'static str>;

// Names shared by the command's JPEG implementation. Directory pointers and
// unknown fields are retained at their original TIFF offsets.
const TAGS: &[(u16, &str, bool)] = &[
    (0x010e, "ImageDescription", false),
    (0x010f, "Make", false),
    (0x0110, "Model", false),
    (0x0112, "Orientation", false),
    (0x011a, "XResolution", false),
    (0x011b, "YResolution", false),
    (0x0128, "ResolutionUnit", false),
    (0x0131, "Software", false),
    (0x0132, "ModifyDate", false),
    (0x013b, "Artist", false),
    (0x8298, "Copyright", false),
    (0x9003, "DateTimeOriginal", true),
    (0x9004, "CreateDate", true),
    (0x9286, "UserComment", true),
];
fn tag(name: &str) -> Option<(u16, bool)> {
    let name = match name {
        "Author" => "Artist",
        "Description" => "ImageDescription",
        "DateTime" => "ModifyDate",
        _ => name,
    };
    TAGS.iter()
        .find(|(_, n, _)| n.eq_ignore_ascii_case(name))
        .map(|&(id, _, sub)| (id, sub))
}
pub(super) fn writable(name: &str) -> bool {
    name.eq_ignore_ascii_case("Comment")
        || name.eq_ignore_ascii_case("Title")
        || tag(name).is_some()
}

pub(super) fn print_value(name: &str, value: String) -> String {
    match (name, value.as_str()) {
        ("Orientation", "1") => "Horizontal (normal)",
        ("Orientation", "2") => "Mirror horizontal",
        ("Orientation", "3") => "Rotate 180",
        ("Orientation", "4") => "Mirror vertical",
        ("Orientation", "5") => "Mirror horizontal and rotate 270 CW",
        ("Orientation", "6") => "Rotate 90 CW",
        ("Orientation", "7") => "Mirror horizontal and rotate 90 CW",
        ("Orientation", "8") => "Rotate 270 CW",
        ("ResolutionUnit", "1") => "None",
        ("ResolutionUnit", "2") => "inches",
        ("ResolutionUnit", "3") => "cm",
        _ => return value,
    }
    .to_owned()
}

struct Segment {
    start: usize,
    end: usize,
    marker: u8,
    payload: usize,
}
impl Segment {
    fn xmp<'a>(&self, bytes: &'a [u8]) -> Option<&'a [u8]> {
        (self.marker == 0xe1)
            .then(|| bytes[self.payload..self.end].strip_prefix(xmp::HEADER))
            .flatten()
    }

    fn exif(&self, bytes: &[u8]) -> bool {
        self.marker == 0xe1 && bytes[self.payload..self.end].starts_with(b"Exif\0\0")
    }
}
fn segments(bytes: &[u8]) -> Result<Vec<Segment>> {
    if !bytes.starts_with(b"\xff\xd8") {
        return Err("Invalid JPEG signature");
    }
    let mut parts = Vec::new();
    let mut p = 2;
    while p < bytes.len() {
        let start = p;
        if bytes[p] != 255 {
            return Err("Invalid JPEG marker");
        }
        while bytes.get(p) == Some(&255) {
            p += 1;
        }
        let marker = *bytes.get(p).ok_or("Truncated JPEG marker")?;
        p += 1;
        if marker == 0xd9 {
            return Ok(parts);
        }
        if marker == 0 {
            return Err("Invalid JPEG marker");
        }
        if marker == 1 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        let size = u16::from_be_bytes(
            bytes
                .get(p..p.saturating_add(2))
                .ok_or("Truncated JPEG segment")?
                .try_into()
                .unwrap(),
        ) as usize;
        if size < 2 || size > bytes.len() - p {
            return Err("Truncated JPEG segment");
        }
        parts.push(Segment {
            start,
            end: p + size,
            marker,
            payload: p + 2,
        });
        p += size;
        if marker == 0xda {
            if !bytes[p..].windows(2).any(|v| v == b"\xff\xd9") {
                return Err("JPEG missing EOI");
            }
            return Ok(parts);
        }
    }
    Err("JPEG missing EOI")
}

struct Tiff<'a> {
    bytes: &'a [u8],
    little: bool,
}
impl<'a> Tiff<'a> {
    fn new(bytes: &'a [u8]) -> Result<Self> {
        let little = match bytes.get(..2) {
            Some(b"II") => true,
            Some(b"MM") => false,
            _ => return Err("Invalid EXIF byte order"),
        };
        let t = Self { bytes, little };
        if t.short(2)? != 42 {
            return Err("Invalid EXIF header");
        }
        t.directory(t.long(4)? as usize)?;
        Ok(t)
    }
    fn short(&self, p: usize) -> Result<u16> {
        let b = self
            .bytes
            .get(p..p.saturating_add(2))
            .ok_or("Truncated EXIF value")?
            .try_into()
            .unwrap();
        Ok(if self.little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    }
    fn long(&self, p: usize) -> Result<u32> {
        let b = self
            .bytes
            .get(p..p.saturating_add(4))
            .ok_or("Truncated EXIF value")?
            .try_into()
            .unwrap();
        Ok(if self.little {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    }
    fn directory(&self, p: usize) -> Result<(BTreeMap<u16, usize>, u32)> {
        if p < 8 {
            return Err("Invalid EXIF directory");
        }
        let count = self.short(p)? as usize;
        let next = self.long(p + 2 + count * 12)?;
        let mut entries = BTreeMap::new();
        for e in (p + 2..p + 2 + count * 12).step_by(12) {
            if entries.insert(self.short(e)?, e).is_some() {
                return Err("Duplicate EXIF tag");
            }
            self.value(e)?;
        }
        Ok((entries, next))
    }
    fn value(&self, e: usize) -> Result<(usize, &'a [u8])> {
        let width = match self.short(e + 2)? {
            1 | 2 | 6 | 7 => 1,
            3 | 8 => 2,
            4 | 9 | 11 | 13 => 4,
            5 | 10 | 12 => 8,
            _ => return Err("Unsupported EXIF field type"),
        };
        let length = (self.long(e + 4)? as usize)
            .checked_mul(width)
            .ok_or("Invalid EXIF value length")?;
        let start = if length <= 4 {
            e + 8
        } else {
            self.long(e + 8)? as usize
        };
        let end = start
            .checked_add(length)
            .ok_or("Invalid EXIF value length")?;
        Ok((
            start,
            self.bytes.get(start..end).ok_or("Truncated EXIF value")?,
        ))
    }
    fn sub(&self, root: &BTreeMap<u16, usize>) -> Result<usize> {
        match root.get(&0x8769) {
            None => Ok(0),
            Some(&e) => {
                if self.short(e + 2)? != 4 || self.long(e + 4)? != 1 {
                    return Err("Invalid ExifIFD pointer");
                }
                Ok(self.long(e + 8)? as usize)
            }
        }
    }
    fn text(&self, e: usize) -> Result<String> {
        let (start, raw) = self.value(e)?;
        Ok(match self.short(e + 2)? {
            2 => {
                let value =
                    String::from_utf8_lossy(raw.split(|&c| c == 0).next().unwrap_or_default());
                // ExifTool strips trailing ASCII whitespace from Make, Model and Artist,
                // including binary/numeric reads. ImageDescription preserves it.
                if matches!(self.short(e)?, 0x010f | 0x0110 | 0x013b) {
                    value
                        .trim_end_matches([' ', '\t', '\n', '\r', '\x0b', '\x0c'])
                        .to_owned()
                } else {
                    value.into_owned()
                }
            }
            3 if raw.len() >= 2 => self.short(start)?.to_string(),
            4 if raw.len() >= 4 => self.long(start)?.to_string(),
            5 if raw.len() >= 8 && self.long(start + 4)? != 0 => {
                let n = self.long(start)?;
                let d = self.long(start + 4)?;
                // ExifTool rounds TIFF rationals with %.10g (including exponent spelling).
                safe_bash_command_awk::format(f64::from(n) / f64::from(d), 'g', 10, false, |_| {
                    true
                })?
            }
            7 if raw.starts_with(b"UNICODE\0") => {
                let units = raw[8..]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|b| {
                        if self.little {
                            u16::from_le_bytes([b[0], b[1]])
                        } else {
                            u16::from_be_bytes([b[0], b[1]])
                        }
                    })
                    .collect::<Vec<_>>();
                String::from_utf16(&units)
                    .map_err(|_| "Invalid EXIF Unicode")?
                    .trim_end_matches('\0')
                    .to_owned()
            }
            7 if raw.len() >= 8 => String::from_utf8_lossy(&raw[8..])
                .trim_end_matches('\0')
                .to_owned(),
            _ => return Err("Unsupported EXIF value"),
        })
    }
}
fn put_short(bytes: &mut [u8], p: usize, v: u16, le: bool) {
    bytes[p..p + 2].copy_from_slice(&if le { v.to_le_bytes() } else { v.to_be_bytes() });
}
fn put_long(bytes: &mut [u8], p: usize, v: u32, le: bool) {
    bytes[p..p + 4].copy_from_slice(&if le { v.to_le_bytes() } else { v.to_be_bytes() });
}

pub(super) fn inspect(
    bytes: &[u8],
    budget: &crate::ExecutionBudget,
    mut store: impl FnMut(&str, String, &str),
) -> std::result::Result<(), String> {
    for part in segments(bytes)? {
        if let Some(packet) = part.xmp(bytes)
            && let Some(title) = xmp::title(packet, budget)?
        {
            store("Title", title, "XMP-dc");
        }
        if part.marker == 0xfe {
            store(
                "Comment",
                String::from_utf8_lossy(&bytes[part.payload..part.end]).into_owned(),
                "JPEG",
            );
        }
        if !part.exif(bytes) {
            continue;
        }
        inspect_tiff(&bytes[part.payload + 6..part.end], &mut store)?;
    }
    Ok(())
}

pub(super) fn inspect_tiff(bytes: &[u8], mut store: impl FnMut(&str, String, &str)) -> Result<()> {
    let t = Tiff::new(bytes)?;
    let (root, _) = t.directory(t.long(4)? as usize)?;
    let sub = t.sub(&root)?;
    for (entries, group, is_sub) in [
        (root, "IFD0", false),
        (
            if sub == 0 {
                BTreeMap::new()
            } else {
                t.directory(sub)?.0
            },
            "ExifIFD",
            true,
        ),
    ] {
        for &(id, name, child) in TAGS {
            if child == is_sub
                && let Some(&e) = entries.get(&id)
            {
                store(name, t.text(e)?, group);
            }
        }
    }
    Ok(())
}

struct Value {
    kind: u16,
    count: u32,
    bytes: Vec<u8>,
}
// ExifTool resolves exact descriptions first, then unambiguous partial matches.
// Numeric-looking labels use this same conversion unless -n or TAG# was given.
pub(super) fn convert_write_values(updates: &mut Vec<(String, String)>, numeric: bool) -> String {
    let mut warnings = String::new();
    updates.retain_mut(|(name, value)| {
        let end = name.trim_end_matches(['+', '-']).len();
        let raw = name[..end].ends_with('#');
        if raw {
            name.remove(end - 1);
        }
        if numeric || raw || value.is_empty() {
            return true;
        }
        let labels: &[&str] = match name.as_str() {
            "Orientation" => &[
                "Horizontal (normal)",
                "Mirror horizontal",
                "Rotate 180",
                "Mirror vertical",
                "Mirror horizontal and rotate 270 CW",
                "Rotate 90 CW",
                "Mirror horizontal and rotate 90 CW",
                "Rotate 270 CW",
            ],
            "ResolutionUnit" => &["None", "inches", "cm"],
            _ => return true,
        };
        if let Some(index) = labels
            .iter()
            .position(|label| label.eq_ignore_ascii_case(value))
        {
            *value = (index + 1).to_string();
            return true;
        }
        let lower = value.to_ascii_lowercase();
        let mut matches = labels
            .iter()
            .enumerate()
            .filter(|(_, label)| label.to_ascii_lowercase().contains(&lower));
        let first = matches.next();
        let ambiguous = matches.next().is_some();
        if let Some((index, _)) = first
            && !ambiguous
        {
            *value = (index + 1).to_string();
            return true;
        }
        let reason = if ambiguous {
            "matches more than one PrintConv"
        } else {
            "not in PrintConv"
        };
        warnings.push_str(&format!("Warning: Can't convert IFD0:{name} ({reason})\n"));
        false
    });
    warnings
}

fn encode(id: u16, value: &str, little: bool) -> Result<Option<Value>> {
    if value.contains('\0') {
        return Err("EXIF text cannot contain NUL");
    }
    if value.is_empty() {
        return Ok(None);
    }
    if value.len() > 65500 {
        return Err("EXIF segment too large");
    }
    let (kind, count, bytes) = match id {
        0x0112 | 0x0128 => {
            let max = if id == 0x0112 { 8 } else { 3 };
            let v = value
                .parse::<u16>()
                .ok()
                .filter(|v| (1..=max).contains(v))
                .ok_or("Invalid EXIF orientation or resolution unit")?;
            let mut b = vec![0; 2];
            put_short(&mut b, 0, v, little);
            (3, 1, b)
        }
        0x011a | 0x011b => {
            let (n, d) = if let Some((n, d)) = value.split_once('/') {
                (
                    n.parse::<u32>().map_err(|_| "Invalid EXIF resolution")?,
                    d.parse::<u32>().map_err(|_| "Invalid EXIF resolution")?,
                )
            } else {
                let v = value
                    .parse::<f64>()
                    .map_err(|_| "Invalid EXIF resolution")?;
                if !v.is_finite() || v <= 0. || v > u32::MAX as f64 {
                    return Err("Invalid EXIF resolution");
                }
                let mut n = v;
                let mut d = 1u32;
                while n.fract() != 0. && d < 1_000_000 {
                    n *= 10.;
                    d *= 10;
                }
                if n.round() > u32::MAX as f64 {
                    return Err("Invalid EXIF resolution");
                }
                (n.round() as u32, d)
            };
            if n == 0 || d == 0 {
                return Err("Invalid EXIF resolution");
            }
            let (mut a, mut b) = (n, d);
            while b != 0 {
                (a, b) = (b, a % b);
            }
            let mut b = vec![0; 8];
            put_long(&mut b, 0, n / a, little);
            put_long(&mut b, 4, d / a, little);
            (5, 1, b)
        }
        0x9286 => {
            let mut b = if value.is_ascii() {
                b"ASCII\0\0\0".to_vec()
            } else {
                b"UNICODE\0".to_vec()
            };
            if value.is_ascii() {
                b.extend_from_slice(value.as_bytes());
            } else {
                for c in value.encode_utf16() {
                    b.extend_from_slice(&if little {
                        c.to_le_bytes()
                    } else {
                        c.to_be_bytes()
                    });
                }
            }
            (7, b.len() as u32, b)
        }
        _ => {
            let mut b = value.as_bytes().to_vec();
            b.push(0);
            (2, b.len() as u32, b)
        }
    };
    Ok(Some(Value { kind, count, bytes }))
}

fn append_directory(
    bytes: &mut Vec<u8>,
    t: &Tiff<'_>,
    old: &BTreeMap<u16, usize>,
    next: u32,
    updates: &BTreeMap<u16, Option<Value>>,
) -> Result<usize> {
    let mut entries = old
        .iter()
        .filter(|(id, _)| !updates.contains_key(id))
        .map(|(&id, &e)| (id, t.bytes[e..e + 12].to_vec()))
        .collect::<BTreeMap<_, _>>();
    for (&id, value) in updates {
        if value.is_some() {
            entries.insert(id, vec![0; 12]);
        }
    }
    let offset = bytes.len() + bytes.len() % 2;
    let size = offset
        + 6
        + entries.len() * 12
        + updates
            .values()
            .flatten()
            .filter(|v| v.bytes.len() > 4)
            .map(|v| v.bytes.len() + v.bytes.len() % 2)
            .sum::<usize>();
    if size > 65527 {
        return Err("EXIF segment too large");
    }
    bytes.resize(size, 0);
    put_short(bytes, offset, entries.len() as u16, t.little);
    put_long(bytes, offset + 2 + entries.len() * 12, next, t.little);
    let mut cursor = offset + 6 + entries.len() * 12;
    for (i, (id, entry)) in entries.iter().enumerate() {
        let e = offset + 2 + i * 12;
        bytes[e..e + 12].copy_from_slice(entry);
        if let Some(Some(v)) = updates.get(id) {
            put_short(bytes, e, *id, t.little);
            put_short(bytes, e + 2, v.kind, t.little);
            put_long(bytes, e + 4, v.count, t.little);
            if v.bytes.len() <= 4 {
                bytes[e + 8..e + 8 + v.bytes.len()].copy_from_slice(&v.bytes);
            } else {
                put_long(bytes, e + 8, cursor as u32, t.little);
                bytes[cursor..cursor + v.bytes.len()].copy_from_slice(&v.bytes);
                cursor += v.bytes.len() + v.bytes.len() % 2;
            }
        }
    }
    Ok(offset)
}

pub(super) fn edit_tiff(
    base: Option<&[u8]>,
    updates: &[(String, String)],
    budget: &crate::ExecutionBudget,
) -> std::result::Result<Vec<u8>, String> {
    let base = base.unwrap_or(b"II\x2a\0\x08\0\0\0\0\0\0\0\0\0");
    if base.len() > 65527 {
        return Err("EXIF segment too large".into());
    }
    budget.check_cancelled()?;
    let memory = budget.alloc_guard.scope();
    // Bound the directory maps, retained values, masks and replacement buffer.
    memory.reserve(base.len().saturating_mul(24).saturating_add(1024))?;
    let t = Tiff::new(base)?;
    let root_offset = t.long(4)? as usize;
    let (root, next) = t.directory(root_offset)?;
    let sub_offset = t.sub(&root)?;
    let (sub, sub_next) = if sub_offset == 0 {
        (BTreeMap::new(), 0)
    } else {
        t.directory(sub_offset)?
    };
    let mut root_updates = BTreeMap::new();
    let mut sub_updates = BTreeMap::new();
    for (name, value) in updates {
        budget.tick_loop()?;
        memory.reserve(value.len().saturating_mul(4).saturating_add(128))?;
        let (id, child) =
            tag(name).ok_or_else(|| format!("EXIF tag write not yet supported: {name}"))?;
        let encoded = encode(id, value, t.little)?;
        if child {
            sub_updates.insert(id, encoded);
        } else {
            root_updates.insert(id, encoded);
        }
    }
    // Rebuild known values and directories; trim only their contiguous
    // tail. Opaque metadata and all its offsets remain untouched.
    let mut reclaim = vec![false; base.len()];
    let mut protected = vec![false; base.len()];
    for (offset, entries, changes, child) in [
        (root_offset, &root, &mut root_updates, false),
        (sub_offset, &sub, &mut sub_updates, true),
    ] {
        if offset == 0 {
            continue;
        }
        reclaim[offset..offset + 6 + entries.len() * 12].fill(true);
        for (&id, &e) in entries {
            budget.tick_loop()?;
            let (start, raw) = t.value(e)?;
            if TAGS.iter().any(|&(i, _, c)| i == id && c == child) {
                if !changes.contains_key(&id) {
                    changes.insert(
                        id,
                        Some(Value {
                            kind: t.short(e + 2)?,
                            count: t.long(e + 4)?,
                            bytes: raw.to_vec(),
                        }),
                    );
                }
                if raw.len() > 4 {
                    reclaim[start..start + raw.len()].fill(true);
                    if raw.len() % 2 != 0 && base.get(start + raw.len()) == Some(&0) {
                        reclaim[start + raw.len()] = true;
                    }
                }
            } else if raw.len() > 4 {
                protected[start..start + raw.len()].fill(true);
            }
        }
    }
    // Protect linked directories (GPS, interoperability, thumbnails) and
    // their values even when they overlap the directories being rebuilt.
    let mut pending = vec![next as usize, sub_next as usize];
    for entries in [&root, &sub] {
        for (&id, &e) in entries {
            budget.tick_loop()?;
            if matches!(id, 0x8825 | 0xa005 | 0x014a) && matches!(t.short(e + 2)?, 4 | 13) {
                let (start, raw) = t.value(e)?;
                for p in (start..start + raw.len()).step_by(4) {
                    budget.tick_loop()?;
                    memory.reserve(std::mem::size_of::<usize>())?;
                    pending.push(t.long(p)? as usize);
                }
            }
        }
    }
    let mut visited = BTreeSet::new();
    while let Some(offset) = pending.pop() {
        budget.tick_loop()?;
        if offset == 0 || !visited.insert(offset) {
            continue;
        }
        memory.reserve(64)?;
        let (entries, next) = t.directory(offset)?;
        protected[offset..offset + 6 + entries.len() * 12].fill(true);
        pending.push(next as usize);
        for (&id, &e) in &entries {
            budget.tick_loop()?;
            let (start, raw) = t.value(e)?;
            protected[start..start + raw.len()].fill(true);
            if matches!(id, 0x8769 | 0x8825 | 0xa005 | 0x014a) && matches!(t.short(e + 2)?, 4 | 13)
            {
                for p in (start..start + raw.len()).step_by(4) {
                    budget.tick_loop()?;
                    memory.reserve(std::mem::size_of::<usize>())?;
                    pending.push(t.long(p)? as usize);
                }
            }
        }
    }
    let mut end = base.len();
    while end > 8 && reclaim[end - 1] && !protected[end - 1] {
        end -= 1;
    }
    let mut bytes = base[..end].to_vec();
    if sub_offset != 0 || !sub_updates.is_empty() {
        let at = append_directory(&mut bytes, &t, &sub, sub_next, &sub_updates)?;
        let mut pointer = vec![0; 4];
        put_long(&mut pointer, 0, at as u32, t.little);
        root_updates.insert(
            0x8769,
            Some(Value {
                kind: 4,
                count: 1,
                bytes: pointer,
            }),
        );
    }
    let at = append_directory(&mut bytes, &t, &root, next, &root_updates)?;
    put_long(&mut bytes, 4, at as u32, t.little);
    budget.check_cancelled()?;
    Ok(bytes)
}

pub(super) fn edit(
    input: &[u8],
    updates: &[(String, String)],
    budget: &crate::ExecutionBudget,
) -> std::result::Result<Vec<u8>, String> {
    let parts = segments(input)?;
    let all =
        updates.len() == 1 && updates[0].0.eq_ignore_ascii_case("all") && updates[0].1.is_empty();
    let rewrite = updates.iter().any(|(k, _)| tag(k).is_some());
    let exif = parts.iter().filter(|p| p.exif(input)).collect::<Vec<_>>();
    if !all && rewrite && exif.len() > 1 {
        return Err("Multiple EXIF directories not yet supported for writes".into());
    }
    let mut replacement = Vec::new();
    let mut comment = None;
    let mut title = None;
    if !all {
        for (name, value) in updates {
            if name.eq_ignore_ascii_case("Title") {
                title = Some(value.as_str());
            } else if name.eq_ignore_ascii_case("Comment") {
                if value.len() > 65533 {
                    return Err("JPEG comment too large".into());
                }
                comment = Some(value.as_bytes());
            } else if tag(name).is_none() {
                return Err(format!("JPEG tag write not yet supported: {name}"));
            }
        }
        if let Some(value) = title {
            let packets = parts
                .iter()
                .filter_map(|p| p.xmp(input))
                .collect::<Vec<_>>();
            if packets.len() > 1 {
                return Err("Multiple XMP packets not yet supported for writes".into());
            }
            if parts.iter().any(|p| {
                p.marker == 0xe1
                    && input[p.payload..p.end].starts_with(b"http://ns.adobe.com/xmp/extension/\0")
            }) {
                return Err("Extended XMP not yet supported for writes".into());
            }
            if !value.is_empty() || !packets.is_empty() {
                let packet = xmp::edit(packets.first().copied(), value, budget)?;
                replacement.extend_from_slice(&[255, 225]);
                replacement.extend_from_slice(
                    &((packet.len() + xmp::HEADER.len() + 2) as u16).to_be_bytes(),
                );
                replacement.extend_from_slice(xmp::HEADER);
                replacement.extend_from_slice(&packet);
            }
        }
        if rewrite {
            let base = exif.first().map(|p| &input[p.payload + 6..p.end]);
            let tags = updates
                .iter()
                .filter(|(name, _)| tag(name).is_some())
                .cloned()
                .collect::<Vec<_>>();
            let bytes = edit_tiff(base, &tags, budget)?;
            replacement.extend_from_slice(&[255, 225]);
            replacement.extend_from_slice(&((bytes.len() + 8) as u16).to_be_bytes());
            replacement.extend_from_slice(b"Exif\0\0");
            replacement.extend_from_slice(&bytes);
        }
        if let Some(value) = comment
            && !value.is_empty()
        {
            replacement.extend_from_slice(&[255, 254]);
            replacement.extend_from_slice(&((value.len() + 2) as u16).to_be_bytes());
            replacement.extend_from_slice(value);
        }
    }
    let removed = parts
        .iter()
        .filter(|p| {
            if all {
                (0xe1..=0xef).contains(&p.marker) || p.marker == 0xfe
            } else {
                rewrite && p.exif(input)
                    || comment.is_some() && p.marker == 0xfe
                    || title.is_some() && p.xmp(input).is_some()
            }
        })
        .collect::<Vec<_>>();
    let size =
        input.len() - removed.iter().map(|p| p.end - p.start).sum::<usize>() + replacement.len();
    if size > budget.limits.max_output_bytes {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxOutputBytes",
            budget.limits.max_output_bytes,
        )));
    }
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&input[..2]);
    out.extend_from_slice(&replacement);
    let mut start = 2;
    for p in removed {
        out.extend_from_slice(&input[start..p.start]);
        start = p.end;
    }
    out.extend_from_slice(&input[start..]);
    Ok(out)
}
