//! Simple name-keyed CFF metadata, encoding, and reusable Type 2 outlines.
use super::{Objects, Value, text};
use crate::commands::archive::pdf_reader::Tokens;
use std::collections::BTreeMap;
#[path = "pdf_glyph_names.rs"]
mod names;
#[path = "pdf_type2.rs"]
mod type2;
use std::{cell::RefCell, ops::Range, rc::Rc};
pub(in super::super) use type2::Segment;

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
    fn read(reader: &mut Reader<'a>, tokens: &mut Tokens) -> Option<Self> {
        let count = reader.number(2)?;
        tokens.consume(count + 1)?;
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
pub(super) fn glyph_name(name: &str) -> Option<String> {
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
    objects.tokens.consume(name.len() + 1)?;
    objects.remaining_bytes = objects
        .remaining_bytes
        .checked_sub(name.len().checked_mul(4)?)?;
    Some(glyph_name(name).unwrap_or_default())
}
struct Embedded<'a> {
    encoding: [&'a str; 256],
    names: Vec<&'a str>,
    charstrings: Index<'a>,
    local: Index<'a>,
    global: Index<'a>,
    matrix: [f64; 6],
}
fn dictionary(
    bytes: &[u8],
    tokens: &mut Tokens,
    mut emit: impl FnMut(usize, &[f64]) -> Option<()>,
) -> Option<()> {
    let mut r = Reader(bytes);
    let mut stack = [0.; 48];
    let mut count = 0;
    while !r.0.is_empty() {
        tokens.consume(1)?;
        let b = r.number(1)?;
        let n = match b {
            28 => f64::from(i16::from_be_bytes(r.take(2)?.try_into().ok()?)),
            29 => f64::from(i32::from_be_bytes(r.take(4)?.try_into().ok()?)),
            30 => {
                let mut text = [0u8; 64];
                let mut len = 0;
                'real: loop {
                    tokens.consume(1)?;
                    let byte = r.number(1)?;
                    for nibble in [byte >> 4, byte & 15] {
                        let value: &[u8] = match nibble {
                            0..=9 => {
                                *text.get_mut(len)? = b'0' + nibble as u8;
                                len += 1;
                                continue;
                            }
                            10 => b".",
                            11 => b"e",
                            12 => b"e-",
                            14 => b"-",
                            15 => break 'real,
                            _ => return None,
                        };
                        for b in value {
                            *text.get_mut(len)? = *b;
                            len += 1;
                        }
                    }
                }
                let n = std::str::from_utf8(&text[..len])
                    .ok()?
                    .parse::<f64>()
                    .ok()?;
                if !n.is_finite() {
                    return None;
                }
                n
            }
            32..=246 => b as f64 - 139.,
            247..=250 => ((b - 247) * 256 + r.number(1)? + 108) as f64,
            251..=254 => -(((b - 251) * 256 + r.number(1)? + 108) as f64),
            0..=21 => {
                let op = if b == 12 { 0x0c00 | r.number(1)? } else { b };
                emit(op, &stack[..count])?;
                count = 0;
                continue;
            }
            _ => return None,
        };
        *stack.get_mut(count)? = n;
        count += 1;
    }
    (count == 0).then_some(())
}
fn offset(n: f64) -> Option<usize> {
    (n >= 0. && n <= u32::MAX as f64 && n.fract() == 0.).then_some(n as usize)
}
fn embedded<'a>(bytes: &'a [u8], objects: &mut Objects<'_>) -> Option<Embedded<'a>> {
    if bytes.get(..2)? != [1, 0] {
        return None;
    }
    let header = usize::from(*bytes.get(2)?);
    if header < 4 || !(1..=4).contains(bytes.get(3)?) {
        return None;
    }
    let mut reader = Reader(bytes.get(header..)?);
    let fonts = Index::read(&mut reader, &mut objects.tokens)?;
    let tops = Index::read(&mut reader, &mut objects.tokens)?;
    if fonts.count != 1 || tops.count != 1 {
        return None;
    }
    let strings = Index::read(&mut reader, &mut objects.tokens)?;
    let global = Index::read(&mut reader, &mut objects.tokens)?;
    let (mut charset_at, mut encoding_at, mut charstrings_at) = (0, 0, None);
    let mut matrix = [0.001, 0., 0., 0.001, 0., 0.];
    let mut private = None;
    dictionary(tops.get(0)?, &mut objects.tokens, |op, args| {
        match op {
            0x0c1e => return None,                 // ROS identifies a CID-keyed font.
            0x0c06 if args != [2.] => return None, // Only Type 2 CharStrings.
            0x0c07 => matrix = args.try_into().ok()?,
            15..=17 => {
                let [n] = args else {
                    return None;
                };
                let n = offset(*n)?;
                match op {
                    15 => charset_at = n,
                    16 => encoding_at = n,
                    _ => charstrings_at = Some(n),
                }
            }
            18 => {
                let [size, at] = args else {
                    return None;
                };
                private = Some((offset(*size)?, offset(*at)?));
            }
            _ => {}
        }
        Some(())
    })?;
    let mut local = Index::read(&mut Reader(&[0, 0]), &mut objects.tokens)?;
    if let Some((size, at)) = private {
        let mut subrs = None;
        dictionary(
            bytes.get(at..at.checked_add(size)?)?,
            &mut objects.tokens,
            |op, args| {
                if op == 19 {
                    let [n] = args else {
                        return None;
                    };
                    subrs = Some(at.checked_add(offset(*n)?)?);
                }
                Some(())
            },
        )?;
        if let Some(at) = subrs {
            local = Index::read(&mut Reader(bytes.get(at..)?), &mut objects.tokens)?;
        }
    }
    let charstrings = Index::read(
        &mut Reader(bytes.get(charstrings_at?..)?),
        &mut objects.tokens,
    )?;
    let glyphs = charstrings.count;
    if glyphs == 0 {
        return None;
    }
    objects.tokens.consume(glyphs)?;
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
    let name = |sid: u16, tokens: &mut Tokens| -> Option<&'a str> {
        if let Some(name) = names::STRINGS.get(usize::from(sid)) {
            return Some(name);
        }
        let bytes = strings.get(usize::from(sid) - names::STRINGS.len())?;
        tokens.consume(bytes.len())?;
        std::str::from_utf8(bytes).ok()
    };
    let mut result = [""; 256];
    if encoding_at <= 1 {
        let predefined = if encoding_at == 0 {
            &names::STANDARD
        } else {
            &names::EXPERT
        };
        objects.tokens.consume(glyphs.checked_mul(256)?)?;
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
                objects.tokens.consume(count)?;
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
                    objects.tokens.consume(left + 1)?;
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
            objects.tokens.consume(count.checked_mul(glyphs)?)?;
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
    objects.remaining_bytes = objects
        .remaining_bytes
        .checked_sub(glyphs.checked_mul(std::mem::size_of::<&str>())?)?;
    let names = charset
        .iter()
        .map(|sid| name(*sid, &mut objects.tokens))
        .collect::<Option<Vec<_>>>()?;
    Some(Embedded {
        encoding: result,
        names,
        charstrings,
        local,
        global,
        matrix,
    })
}

// Retain slices as offsets into the one owned font buffer, without copying
// individual charstrings or keeping self-referential borrows.
struct StoredIndex {
    offsets: Range<usize>,
    data: Range<usize>,
    size: usize,
    count: usize,
}
impl StoredIndex {
    fn new(index: &Index<'_>, bytes: &[u8]) -> Option<Self> {
        let range = |slice: &[u8]| {
            if slice.is_empty() {
                return Some(0..0);
            }
            let at = (slice.as_ptr() as usize).checked_sub(bytes.as_ptr() as usize)?;
            Some(at..at.checked_add(slice.len())?)
        };
        Some(Self {
            offsets: range(index.offsets)?,
            data: range(index.data)?,
            size: index.size,
            count: index.count,
        })
    }
    fn get<'a>(&self, bytes: &'a [u8]) -> Index<'a> {
        Index {
            offsets: &bytes[self.offsets.clone()],
            data: &bytes[self.data.clone()],
            size: self.size,
            count: self.count,
        }
    }
}
pub(in super::super) struct Font {
    pub(super) bytes: Vec<u8>,
    glyphs: [u16; 256],
    charstrings: StoredIndex,
    local: StoredIndex,
    global: StoredIndex,
    pub(in super::super) matrix: [f64; 6],
    outlines: RefCell<BTreeMap<u16, Rc<Vec<Segment>>>>,
}
impl Font {
    pub(super) fn new<'a>(
        bytes: Vec<u8>,
        encoding: Option<&Value<'a>>,
        objects: &mut Objects<'a>,
    ) -> Option<Self> {
        let embedded = embedded(&bytes, objects)?;
        let base = match encoding {
            Some(Value::Dict(_)) => match encoding?.get(b"BaseEncoding") {
                Some(v) => Some(objects.resolve(v)?),
                None => None,
            },
            Some(value) => Some(value.clone()),
            None => None,
        };
        let mut labels = match base.as_ref().and_then(Value::word) {
            None => embedded.encoding,
            Some(b"/StandardEncoding") => names::STANDARD,
            Some(b"/MacRomanEncoding") => names::MAC_ROMAN,
            Some(b"/MacExpertEncoding") => names::MAC_EXPERT,
            Some(b"/WinAnsiEncoding") => {
                let mut labels = [""; 256];
                for (code, label) in labels.iter_mut().enumerate().skip(32) {
                    let code = match code {
                        160 => 32,
                        173 => 45,
                        127 | 129 | 141 | 143 | 144 | 157 => 149,
                        _ => code,
                    };
                    let unicode = text(&[code as u8]).chars().next()?;
                    objects.tokens.consume(names::STRINGS.len())?;
                    *label = names::STRINGS
                        .iter()
                        .copied()
                        .chain(["Euro"])
                        .find(|name| {
                            names::GLYPHS
                                .binary_search_by_key(name, |(name, _)| *name)
                                .is_ok_and(|i| names::GLYPHS[i].1 == unicode)
                        })
                        .unwrap_or("");
                }
                labels
            }
            _ => return None,
        };
        let differences = encoding
            .and_then(|v| v.get(b"Differences"))
            .map(|v| objects.resolve(v));
        let differences = match differences {
            Some(Some(Value::Array(v))) => v,
            None => vec![],
            _ => return None,
        };
        let mut code = 0usize;
        for value in &differences {
            if let Some(n) = value.number() {
                code = offset(n)?;
                if code > 255 {
                    return None;
                }
            } else {
                *labels.get_mut(code)? =
                    std::str::from_utf8(value.word()?.strip_prefix(b"/")?).ok()?;
                code += 1;
            }
        }
        objects.remaining_bytes = objects
            .remaining_bytes
            .checked_sub(std::mem::size_of::<Self>())?;
        objects
            .tokens
            .consume(256usize.checked_mul(embedded.names.len())?)?;
        let glyphs = std::array::from_fn(|code| {
            embedded
                .names
                .iter()
                .position(|name| !labels[code].is_empty() && *name == labels[code])
                .unwrap_or(0) as u16
        });
        let charstrings = StoredIndex::new(&embedded.charstrings, &bytes)?;
        let local = StoredIndex::new(&embedded.local, &bytes)?;
        let global = StoredIndex::new(&embedded.global, &bytes)?;
        let matrix = embedded.matrix;
        Some(Self {
            bytes,
            glyphs,
            charstrings,
            local,
            global,
            matrix,
            outlines: RefCell::new(BTreeMap::new()),
        })
    }
    pub(in super::super) fn outline(
        &self,
        code: u16,
        objects: &mut Objects<'_>,
    ) -> Option<Rc<Vec<Segment>>> {
        let gid = *self.glyphs.get(usize::from(code))?;
        if let Some(path) = self.outlines.borrow().get(&gid) {
            return Some(Rc::clone(path));
        }
        let path = type2::decode(
            self.charstrings.get(&self.bytes).get(usize::from(gid))?,
            &self.local.get(&self.bytes),
            &self.global.get(&self.bytes),
            objects,
        )?;
        objects.remaining_bytes = objects.remaining_bytes.checked_sub(128)?;
        let path = Rc::new(path);
        self.outlines.borrow_mut().insert(gid, Rc::clone(&path));
        Some(path)
    }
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
        None => embedded(bytes, objects)?.encoding,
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
    fn glyph_aliases_reuse_outlines_without_recharging_decoding() {
        let mut objects = Objects::new(&[], &Default::default());
        let encoding = Value::Dict(vec![(
            b"Differences".as_slice().into(),
            Value::Array(vec![
                Value::Word(b"2".as_slice().into()),
                Value::Word(b"/fi".as_slice().into()),
                Value::Word(b"/fi".as_slice().into()),
            ]),
        )]);
        let font = Font::new(CFF.to_vec(), Some(&encoding), &mut objects).unwrap();
        let first = font.outline(2, &mut objects).unwrap();
        let remaining = objects.remaining_bytes;
        let work = objects.tokens.remaining;
        let alias = font.outline(3, &mut objects).unwrap();
        assert!(Rc::ptr_eq(&first, &alias));
        assert_eq!(objects.remaining_bytes, remaining);
        assert_eq!(objects.tokens.remaining, work);
        assert_eq!(font.outlines.borrow().len(), 1);
    }
    #[test]
    fn cff_work_and_retained_labels_obey_pdf_budgets() {
        let mut objects = Objects::new(&[], &Default::default());
        let map = read(CFF, None, &mut objects).unwrap();
        assert_eq!(map[&2], "fi");
        assert_eq!(map[&3], "fl");
        assert_eq!(map[&4], "");
        for limit in [0, 1, 10] {
            let mut objects = Objects::new(&[], &Default::default());
            objects.tokens = Tokens::new(limit);
            assert!(read(CFF, None, &mut objects).is_none());
        }
        for limit in [0, 5, 256 * 96] {
            let mut objects = Objects::new(&[], &Default::default());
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
                Index::read(&mut Reader(bytes), &mut Tokens::new(100)).is_none(),
                "{bytes:?}"
            );
        }
    }
}
