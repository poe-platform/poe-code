//! Simple Type1C text labels. CFF outlines remain owned by the renderer.
use super::{Objects, Value, text};
use std::collections::BTreeMap;
#[path = "pdf_glyph_names.rs"]
mod names;

struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, size: usize) -> Option<&'a [u8]> {
        let (bytes, rest) = self.0.split_at_checked(size)?;
        self.0 = rest;
        Some(bytes)
    }
    fn number(&mut self, size: usize) -> Option<usize> {
        Some(
            self.take(size)?
                .iter()
                .fold(0, |n, b| (n << 8) | usize::from(*b)),
        )
    }
}
struct Index<'a> {
    offsets: &'a [u8],
    data: &'a [u8],
    size: usize,
    count: usize,
}
impl<'a> Index<'a> {
    fn read(reader: &mut Reader<'a>, tokens: &mut usize) -> Option<Self> {
        let count = reader.number(2)?;
        *tokens = tokens.checked_sub(count + 1)?;
        if count == 0 {
            return Some(Self {
                offsets: &[],
                data: &[],
                size: 0,
                count,
            });
        }
        let size = reader.number(1)?;
        if !(1..=4).contains(&size) {
            return None;
        }
        let offsets = reader.take((count + 1) * size)?;
        let mut previous = 1;
        for (i, offset) in offsets.chunks_exact(size).enumerate() {
            let offset = Reader(offset).number(size)?;
            if offset < previous || (i == 0 && offset != 1) {
                return None;
            }
            previous = offset;
        }
        Some(Self {
            offsets,
            data: reader.take(previous - 1)?,
            size,
            count,
        })
    }
    fn get(&self, i: usize) -> Option<&'a [u8]> {
        if i >= self.count {
            return None;
        }
        let mut r = Reader(&self.offsets[i * self.size..]);
        let start = r.number(self.size)?.checked_sub(1)?;
        let end = r.number(self.size)?.checked_sub(1)?;
        self.data.get(start..end)
    }
}
fn glyph_name(name: &str) -> Option<String> {
    if name == ".notdef" || name.is_empty() {
        return Some(String::new());
    }
    let (base, variant) = name
        .split_once('.')
        .map_or((name, false), |(base, _)| (base, true));
    let mut out = String::new();
    for part in base.split('_') {
        if !variant && matches!(part, "ff" | "fi" | "fl" | "ffi" | "ffl") {
            out.push_str(part);
        } else if let Ok(i) = names::GLYPHS.binary_search_by_key(&part, |(name, _)| *name) {
            out.push(names::GLYPHS[i].1);
        } else if part.len() == 1 {
            out.push_str(part);
        } else if let Some(hex) = part.strip_prefix("uni") {
            if hex.is_empty() || hex.len() % 4 != 0 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            for chunk in hex.as_bytes().as_chunks::<4>().0 {
                let scalar = u32::from_str_radix(std::str::from_utf8(chunk).ok()?, 16).ok()?;
                if scalar != 0 {
                    out.push(char::from_u32(scalar)?);
                }
            }
        } else if let Some(hex) = part.strip_prefix('u') {
            if !(4..=6).contains(&hex.len()) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            let scalar = u32::from_str_radix(hex, 16).ok()?;
            if scalar != 0 {
                out.push(char::from_u32(scalar)?);
            }
        } else {
            return None;
        }
    }
    Some(out)
}
fn label(name: &str, objects: &mut Objects<'_>) -> Option<String> {
    // Bound both glyph-name work and UTF-8 expansion before allocating.
    objects.tokens = objects.tokens.checked_sub(name.len() + 1)?;
    objects.remaining_bytes = objects
        .remaining_bytes
        .checked_sub(name.len().checked_mul(4)?)?;
    Some(glyph_name(name).unwrap_or_default())
}
fn embedded<'a>(bytes: &'a [u8], objects: &mut Objects<'_>) -> Option<[&'a str; 256]> {
    if bytes.get(..2)? != [1, 0] {
        return None;
    }
    let header = usize::from(*bytes.get(2)?);
    if header < 4 {
        return None;
    }
    let mut reader = Reader(bytes.get(header..)?);
    let fonts = Index::read(&mut reader, &mut objects.tokens)?;
    let tops = Index::read(&mut reader, &mut objects.tokens)?;
    if fonts.count != 1 || tops.count != 1 {
        return None;
    }
    let strings = Index::read(&mut reader, &mut objects.tokens)?;
    Index::read(&mut reader, &mut objects.tokens)?; // Global subroutines are not executed.
    let mut dict = Reader(tops.get(0)?);
    let mut stack = [None; 48];
    let mut count = 0;
    let (mut charset_at, mut encoding_at, mut charstrings_at) = (0, 0, None);
    while !dict.0.is_empty() {
        objects.tokens = objects.tokens.checked_sub(1)?;
        let byte = dict.number(1)?;
        let value = match byte {
            28 => Some(i32::from(i16::from_be_bytes(
                dict.take(2)?.try_into().ok()?,
            ))),
            29 => Some(i32::from_be_bytes(dict.take(4)?.try_into().ok()?)),
            30 => {
                loop {
                    objects.tokens = objects.tokens.checked_sub(1)?;
                    let byte = dict.number(1)?;
                    if byte >> 4 == 15 || byte & 15 == 15 {
                        break;
                    }
                    if byte >> 4 == 13 || byte & 15 == 13 {
                        return None;
                    }
                }
                None // Real operands are irrelevant to charset/encoding offsets.
            }
            32..=246 => Some(byte as i32 - 139),
            247..=250 => Some(((byte - 247) * 256 + dict.number(1)? + 108) as i32),
            251..=254 => Some(-(((byte - 251) * 256 + dict.number(1)? + 108) as i32)),
            0..=21 => {
                let op = if byte == 12 {
                    0x0c00 | dict.number(1)?
                } else {
                    byte
                };
                if op == 0x0c1e {
                    return None;
                } // ROS identifies a CID-keyed font.
                if matches!(op, 15..=17) {
                    if count != 1 {
                        return None;
                    }
                    let offset = usize::try_from(stack[0]?).ok()?;
                    match op {
                        15 => charset_at = offset,
                        16 => encoding_at = offset,
                        _ => charstrings_at = Some(offset),
                    }
                }
                count = 0;
                continue;
            }
            _ => return None,
        };
        *stack.get_mut(count)? = value;
        count += 1;
    }
    if count != 0 {
        return None;
    }
    let glyphs = Index::read(
        &mut Reader(bytes.get(charstrings_at?..)?),
        &mut objects.tokens,
    )?
    .count;
    if glyphs == 0 {
        return None;
    }
    objects.tokens = objects.tokens.checked_sub(glyphs)?;
    objects.remaining_bytes = objects
        .remaining_bytes
        .checked_sub(glyphs.checked_mul(2)?)?;
    let mut charset = Vec::with_capacity(glyphs);
    match charset_at {
        0 => {
            if glyphs > 229 {
                return None;
            }
            charset.extend(0..glyphs as u16);
        }
        1 | 2 => {
            let predefined = if charset_at == 1 {
                names::EXPERT_CHARSET.as_slice()
            } else {
                &names::EXPERT_SUBSET_CHARSET
            };
            charset.extend_from_slice(predefined.get(..glyphs)?);
        }
        _ => {
            charset.push(0);
            let mut r = Reader(bytes.get(charset_at..)?);
            let format = r.number(1)?;
            if format > 2 {
                return None;
            }
            while charset.len() < glyphs {
                let first = r.number(2)?;
                let left = if format == 0 { 0 } else { r.number(format)? };
                if left + 1 > glyphs - charset.len() || first + left > 65535 {
                    return None;
                }
                charset.extend((first..=first + left).map(|sid| sid as u16));
            }
        }
    }
    let name = |sid: u16, tokens: &mut usize| -> Option<&'a str> {
        if let Some(name) = names::STRINGS.get(usize::from(sid)) {
            return Some(name);
        }
        let bytes = strings.get(usize::from(sid) - names::STRINGS.len())?;
        *tokens = tokens.checked_sub(bytes.len())?;
        std::str::from_utf8(bytes).ok()
    };
    let mut result = [""; 256];
    if encoding_at <= 1 {
        let predefined = if encoding_at == 0 {
            &names::STANDARD
        } else {
            &names::EXPERT
        };
        objects.tokens = objects.tokens.checked_sub(glyphs.checked_mul(256)?)?;
        for sid in &charset {
            let name = name(*sid, &mut objects.tokens)?;
            if let Some(code) = predefined.iter().position(|entry| *entry == name) {
                result[code] = name;
            }
        }
    } else {
        let mut r = Reader(bytes.get(encoding_at..)?);
        let format = r.number(1)?;
        let count = r.number(1)?;
        let mut gid = 1;
        match format & 127 {
            0 => {
                objects.tokens = objects.tokens.checked_sub(count)?;
                for _ in 0..count {
                    let code = r.number(1)?;
                    result[code] = name(*charset.get(gid)?, &mut objects.tokens)?;
                    gid += 1;
                }
            }
            1 => {
                for _ in 0..count {
                    let first = r.number(1)?;
                    let left = r.number(1)?;
                    if first + left > 255 {
                        return None;
                    }
                    objects.tokens = objects.tokens.checked_sub(left + 1)?;
                    for entry in &mut result[first..=first + left] {
                        *entry = name(*charset.get(gid)?, &mut objects.tokens)?;
                        gid += 1;
                    }
                }
            }
            _ => return None,
        }
        if format & 128 != 0 {
            let count = r.number(1)?;
            objects.tokens = objects.tokens.checked_sub(count.checked_mul(glyphs)?)?;
            for _ in 0..count {
                let code = r.number(1)?;
                let sid = r.number(2)? as u16;
                if !charset.contains(&sid) {
                    return None;
                }
                result[code] = name(sid, &mut objects.tokens)?;
            }
        }
    }
    Some(result)
}

pub(super) fn read<'a>(
    bytes: &[u8],
    encoding: Option<&Value<'a>>,
    objects: &mut Objects<'a>,
) -> Option<BTreeMap<u16, String>> {
    let base = match encoding {
        Some(Value::Dict(_)) => match encoding?.get(b"BaseEncoding") {
            Some(value) => Some(objects.resolve(value)?),
            None => None,
        },
        Some(value) => Some(value.clone()),
        None => None,
    };
    let labels = match base.as_ref().and_then(Value::word) {
        None => embedded(bytes, objects)?,
        Some(b"/StandardEncoding") => names::STANDARD,
        Some(b"/MacRomanEncoding") => names::MAC_ROMAN,
        Some(b"/MacExpertEncoding") => names::MAC_EXPERT,
        Some(b"/WinAnsiEncoding") => [""; 256],
        _ => return None,
    };
    objects.remaining_bytes = objects.remaining_bytes.checked_sub(256 * 96)?;
    let winansi = base.as_ref().and_then(Value::word) == Some(b"/WinAnsiEncoding");
    let mut map = BTreeMap::new();
    for (code, name) in labels.iter().enumerate() {
        let value = if winansi {
            objects.remaining_bytes = objects.remaining_bytes.checked_sub(4)?;
            text(&[code as u8])
        } else {
            label(name, objects)?
        };
        map.insert(code as u16, value);
    }
    if let Some(value) = encoding.and_then(|e| e.get(b"Differences")) {
        let Value::Array(values) = objects.resolve(value)? else {
            return None;
        };
        let mut code = 0u16;
        for value in values {
            if let Some(n) = value.number() {
                if !(0. ..=255.).contains(&n) || n.fract() != 0. {
                    return None;
                }
                code = n as u16;
            } else {
                if code > 255 {
                    return None;
                }
                let name = std::str::from_utf8(value.word()?.strip_prefix(b"/")?).ok()?;
                map.insert(code, label(name, objects)?);
                code += 1;
            }
        }
    }
    Some(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Three endchar programs, explicit charset fi/fl, encoding byte codes 2/3.
    const CFF: &[u8] = &[
        1, 0, 4, 4, 0, 1, 1, 1, 2, b'F', 0, 1, 1, 1, 7, 164, 15, 169, 16, 173, 17, 0, 0, 0, 0, 0,
        0, 109, 0, 110, 0, 2, 2, 3, 0, 3, 1, 1, 2, 3, 4, 14, 14, 14,
    ];
    #[test]
    fn cff_work_and_retained_labels_obey_pdf_budgets() {
        let mut objects = Objects::new(&[]);
        let map = read(CFF, None, &mut objects).unwrap();
        assert_eq!(map[&2], "fi");
        assert_eq!(map[&3], "fl");
        assert_eq!(map[&4], "");
        for limit in [0, 1, 10] {
            let mut objects = Objects::new(&[]);
            objects.tokens = limit;
            assert!(read(CFF, None, &mut objects).is_none());
        }
        for limit in [0, 5, 256 * 96] {
            let mut objects = Objects::new(&[]);
            objects.remaining_bytes = limit;
            assert!(read(CFF, None, &mut objects).is_none());
        }
    }
    #[test]
    fn glyph_labels_preserve_scalars_and_reject_invalid_names() {
        for (name, expected) in [
            ("fi", "fi"),
            ("ffl", "ffl"),
            ("fi.alt", "ﬁ"),
            ("f_f_i", "ffi"),
            ("uni00660069", "fi"),
            ("u1F600", "😀"),
            ("Aring", "Å"),
            ("uni212B", "Å"),
            (".notdef", ""),
        ] {
            assert_eq!(glyph_name(name).as_deref(), Some(expected), "{name}");
        }
        for name in [
            "uniD800",
            "uniGGGG",
            "uni004",
            "u110000",
            "uDFFF",
            "unknownGlyph",
            "f_unknownGlyph",
        ] {
            assert!(glyph_name(name).is_none(), "{name}");
        }
    }
    #[test]
    fn indexes_reject_invalid_sizes_offsets_and_truncation() {
        for bytes in [
            &[0, 1, 0][..],
            &[0, 1, 5],
            &[0, 1, 1, 0, 1],
            &[0, 1, 1, 2, 1],
            &[0, 1, 1, 1, 3, 14],
            &[0, 2, 1, 1, 3, 2, 14],
        ] {
            assert!(
                Index::read(&mut Reader(bytes), &mut 100).is_none(),
                "{bytes:?}"
            );
        }
    }
}
