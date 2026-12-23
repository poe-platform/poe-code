// QPDF JSON is a map of indirect objects, not a list of page drawing streams.
use super::{
    ObjectId, Value, index,
    pdf_rewrite::{encode, write_stream},
    pdf_string,
};
use mcp_protocol_rust::json::{self, Value as J};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    fmt::Write as _,
    io::Write,
};
const LARGE: &str = "PDF output byte limit exceeded";
const BAD: &str = "invalid PDF object graph";
fn object_like(v: &J) -> bool {
    matches!(v, J::Object(_) | J::Array(_))
}
fn reference(s: &str) -> Option<ObjectId> {
    let mut parts = s
        .strip_prefix("obj:")
        .unwrap_or(s)
        .trim()
        .split(' ')
        .filter(|s| !s.is_empty());
    let mut unsigned = || {
        let p = parts.next()?;
        p.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| p.parse::<usize>().ok())
            .flatten()
    };
    let id = unsigned()?;
    let gen_no = unsigned()?;
    (matches!(parts.next(), Some("R" | "obj"))
        && parts.next().is_none()
        && id > 0
        && id <= 2147483647
        && gen_no <= 65535)
        .then_some((id, gen_no))
}
fn pdf_name(units: &[u16]) -> Vec<u8> {
    let mut out = String::new();
    for &n in units {
        if (33..=126).contains(&n) && !b"#()<>[]{}/%".contains(&(n as u8)) {
            out.push(char::from(n as u8))
        } else {
            write!(out, "#{n:02X}").unwrap()
        }
    }
    out.into_bytes()
}
fn cos(v: &J, memory: &super::Memory) -> Result<Value<'static>, String> {
    if let Some(memory) = memory {
        // Keep converted objects charged after the temporary JSON tree is freed.
        // A node covers minimum Vec capacity, sorting scratch, and a BTree node
        // (up to 11 entries plus its edge) even for a one-property dictionary.
        let node = 12 * size_of::<(Cow<'_, [u8]>, Value<'_>, usize)>();
        let bytes = match v {
            // UTF-8 conversion (up to 3 bytes/unit), PDF name escaping (5),
            // cloned dictionary keys and UTF-16/hex encoding, including growth
            // overlap, fit within 32 bytes per source UTF-16 unit.
            J::String(s) => s.len().saturating_mul(32),
            J::Array(a) => a.len().saturating_mul(node),
            J::Object(entries) => entries.iter().fold(0usize, |n, (key, _)| {
                n.saturating_add(node)
                    .saturating_add(key.len().saturating_mul(32))
            }),
            _ => 0,
        };
        memory.reserve(node.saturating_add(bytes))?;
    }
    let w = |s: Vec<u8>| Value::Word(s.into());
    Ok(match v {
        J::Null => w(b"null".to_vec()),
        J::Bool(b) => w(b.to_string().into_bytes()),
        J::Number(n) => {
            if !n.is_finite() {
                return Err(format!(
                    "Invalid non-finite PDF number: {}",
                    if n.is_sign_negative() {
                        "-Infinity"
                    } else {
                        "Infinity"
                    }
                ));
            }
            let s = if n.fract() == 0. {
                json::stringify(v)
            } else {
                let s = format!("{n:.6}");
                let s = s.trim_end_matches('0').trim_end_matches('.');
                if s == "-0" { "0".into() } else { s.into() }
            };
            w(s.into_bytes())
        }
        J::String(units) => {
            let s = String::from_utf16_lossy(units);
            if let Some(name) = s
                .strip_prefix("n:")
                .map(|s| s.strip_prefix('/').unwrap_or(s))
                .or_else(|| s.strip_prefix('/'))
            {
                let skip = s.len() - name.len();
                let mut key = vec![b'/'];
                key.extend(pdf_name(&units[skip..]));
                w(key)
            } else if let Some(h) = s.strip_prefix("b:") {
                let chars: Vec<_> = h.trim().encode_utf16().collect();
                let bytes = chars
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|p| {
                        let s = String::from_utf16_lossy(p);
                        let s = s.trim_start();
                        let digits = s.trim_start_matches(['+', '-']);
                        let digits =
                            &digits[..digits.bytes().take_while(|c| c.is_ascii_hexdigit()).count()];
                        let n = u8::from_str_radix(digits, 16).unwrap_or(0);
                        if s.starts_with('-') {
                            n.wrapping_neg()
                        } else {
                            n
                        }
                    })
                    .collect();
                Value::String { bytes, hex: true }
            } else if let Some(r) = reference(&s) {
                Value::Ref(r)
            } else {
                let t = s.strip_prefix("u:").unwrap_or(&s);
                let value = pdf_string::encode(t);
                if matches!(value, Value::String { hex: true, .. }) {
                    Value::String {
                        hex: true,
                        bytes: [0xfe, 0xff]
                            .into_iter()
                            .chain(
                                units[if s.starts_with("u:") { 2 } else { 0 }..]
                                    .iter()
                                    .flat_map(|n| n.to_be_bytes()),
                            )
                            .collect(),
                    }
                } else {
                    value
                }
            }
        }
        J::Array(a) => Value::Array(a.iter().map(|v| cos(v, memory)).collect::<Result<_, _>>()?),
        J::Object(entries) => {
            let mut dict: super::Dict = vec![];
            let mut keys = BTreeMap::new();
            let mut ordered: Vec<_> = entries.iter().collect();
            ordered.sort_by_key(|(k, _)| {
                let s = String::from_utf16_lossy(k);
                s.parse::<u32>()
                    .ok()
                    .filter(|n| n.to_string() == s)
                    .unwrap_or(u32::MAX)
            });
            for (k, v) in ordered {
                let skip = if k.starts_with(&[110, 58, 47]) {
                    3
                } else {
                    usize::from(k.first() == Some(&47))
                };
                let k = pdf_name(&k[skip..]);
                let v = cos(v, memory)?;
                if let Some(&i) = keys.get(&k) {
                    let (_, old): &mut (_, Value) = &mut dict[i];
                    *old = v
                } else {
                    keys.insert(k.clone(), dict.len());
                    dict.push((k.into(), v))
                }
            }
            Value::Dict(dict)
        }
    })
}

fn parser_allocation(input: &[u8]) -> usize {
    // Count source bytes inside strings separately, without allocating or
    // validating JSON. The existing parser remains the grammar authority.
    let (mut quoted, mut escaped) = (false, false);
    let (mut units, mut structure) = (0usize, 0usize);
    for &byte in input {
        if quoted {
            if escaped {
                escaped = false;
            } else if byte == b'"' {
                quoted = false;
                continue;
            } else if byte == b'\\' {
                escaped = true;
            }
            units += 1;
        } else if !matches!(byte, b' ' | b'\t' | b'\r' | b'\n') {
            structure += 1;
            quoted = byte == b'"';
        }
    }
    // Each source byte bounds one UTF-16 unit: 3 capacities during Vec growth
    // (old + replacement = 6 bytes), plus the parser's cloned object key (2).
    // Each non-string byte conservatively bounds a value/property/container.
    // Cover Vec growth and the explicit parser stack, plus HashMap buckets
    // (key, index, control byte), minimum capacity and rehash overlap. Charging
    // punctuation too covers minimum allocations for tiny/empty containers.
    let node = 3
        * (size_of::<J>()
            + size_of::<(json::JsonString, J)>()
            + size_of::<HashMap<json::JsonString, usize>>()
            + size_of::<json::JsonString>())
        + 8 * (size_of::<(json::JsonString, usize)>() + 1);
    units
        .saturating_mul(8)
        .saturating_add(structure.saturating_mul(node))
}

struct Object<'a> {
    id: ObjectId,
    order: usize,
    value: Value<'a>,
    data: Option<Cow<'a, [u8]>>,
}
#[derive(Default)]
pub(in super::super) struct JsonDocument<'a> {
    pub(in super::super) memory: super::Memory,
    objects: BTreeMap<usize, Object<'a>>,
    root: Option<ObjectId>,
    info: Option<ObjectId>,
    ordinal: usize,
    external_bytes: usize,
}
impl<'a> JsonDocument<'a> {
    pub(in super::super) fn from_pdf(
        bytes: &'a [u8],
        password: &str,
        memory: super::Memory,
        limits: &crate::ShellLimits,
    ) -> Result<Self, String> {
        let (mut o, trailer) = index(bytes, password, true, limits, memory.clone())?;
        let mut doc = Self {
            memory,
            root: trailer.get(b"Root").and_then(Value::reference),
            info: trailer.get(b"Info").and_then(Value::reference),
            ..Default::default()
        };
        let mut ids: Vec<_> = o
            .xref
            .iter()
            .map(|(&id, (loc, order))| {
                ((matches!(loc, super::Location::Member { .. }), *order), id)
            })
            .collect();
        ids.sort_unstable();
        for (_, id) in ids {
            let (mut v, mut c) = o.object(id).ok_or(BAD)?;
            c.skip();
            let data = if c.0.starts_with(b"stream") {
                Some(o.raw_stream(id, &mut v, c).ok_or(BAD)?)
            } else {
                None
            };
            doc.put(id, v, data)
        }
        Ok(doc)
    }
    fn put(&mut self, id: ObjectId, value: Value<'a>, data: Option<Cow<'a, [u8]>>) {
        let order = self.objects.get(&id.0).map_or_else(
            || {
                self.ordinal += 1;
                self.ordinal
            },
            |o| o.order,
        );
        self.objects.insert(
            id.0,
            Object {
                id,
                order,
                value,
                data,
            },
        );
    }
    pub(in super::super) fn apply(
        &mut self,
        input: &[u8],
        read: &mut impl FnMut(&str) -> Result<Option<Vec<u8>>, String>,
        limit: usize,
    ) -> Result<(), String> {
        let memory = self.memory.clone();
        let input = input.strip_prefix(&[239, 187, 191]).unwrap_or(input);
        // Lossy normalization can expand a byte to three UTF-8 bytes; account
        // for old/new String capacity before allocating it. Valid UTF-8 borrows.
        let _normalized = memory
            .as_ref()
            .map(|m| {
                m.reserve_temporary(if std::str::from_utf8(input).is_err() {
                    input.len().saturating_mul(9)
                } else {
                    0
                })
            })
            .transpose()?;
        let input = String::from_utf8_lossy(input);
        let _parsed = memory
            .as_ref()
            .map(|m| m.reserve_temporary(parser_allocation(input.as_bytes())))
            .transpose()?;
        let root = json::parse(
            input.as_bytes(),
            json::Limits {
                max_bytes: input.len(),
                max_depth: 100,
                max_nodes: limit,
            },
        )
        .map_err(|e| syntax(&input, e))?;
        if !object_like(&root) {
            return Err("Invalid QPDF JSON root".into());
        }
        let section = match root.get("qpdf") {
            Some(J::Array(a)) => a.get(1).filter(|v| object_like(v) || **v == J::Null),
            _ => None,
        }
        .or_else(|| root.get("objects").filter(|v| object_like(v)))
        .filter(|v| **v != J::Null)
        .ok_or("Missing QPDF JSON objects section")?;
        let mut root_ref = None;
        if let J::Object(entries) = section {
            for (key, entry) in entries {
                let _key = memory
                    .as_ref()
                    .map(|m| m.reserve_temporary(key.len().saturating_mul(9)))
                    .transpose()?;
                let key = String::from_utf16_lossy(key);
                if key == "trailer" {
                    if let Some(v) = entry.get("value") {
                        let v = cos(v, &memory)?;
                        root_ref = v.get(b"Root").and_then(Value::reference).or(root_ref);
                        self.info = v.get(b"Info").and_then(Value::reference).or(self.info)
                    }
                    continue;
                }
                let Some(id) = reference(&key) else { continue };
                if let Some(memory) = &memory {
                    memory.reserve(12 * size_of::<(usize, Object<'_>)>())?;
                }
                if let Some(stream) = entry.get("stream").filter(|v| object_like(v)) {
                    for name in ["data", "datafile"] {
                        if stream
                            .get(name)
                            .is_some_and(|value| !matches!(value, J::String(_)))
                        {
                            return Err(format!("\"stream.{name}\" must be a string"));
                        }
                    }
                    if stream.get("data").is_some() && stream.get("datafile").is_some() {
                        return Err(
                            "\"stream\" must have exactly one of \"data\" or \"datafile\"".into(),
                        );
                    }
                    let dict = match stream.get("dict").map(|v| cos(v, &memory)).transpose()? {
                        Some(Value::Dict(d)) => d,
                        _ => vec![],
                    };
                    let data = if let Some(J::String(s)) = stream.get("data") {
                        // At most three decoded bytes per four source units,
                        // including unpadded input. Allocate once, while the
                        // source UTF-16 tree and previous graph remain charged.
                        let capacity = s.len() / 4 * 3 + s.len() % 4 * 3 / 4;
                        if let Some(memory) = &memory {
                            memory.reserve(capacity)?;
                        }
                        let mut data = Vec::with_capacity(capacity);
                        let (mut acc, mut bits) = (0u16, 0);
                        let (mut characters, mut padding) = (0, 0);
                        for &c in s {
                            if c == 32 {
                                continue;
                            }
                            characters = (characters + 1) % 4;
                            if c == 61 {
                                if if padding == 0 {
                                    bits != 2 && bits != 4
                                } else {
                                    padding != 1 || bits != 4
                                } {
                                    return Err("base64 decode: invalid input".into());
                                }
                                padding += 1;
                                continue;
                            }
                            if padding != 0 {
                                return Err("base64 decode: invalid input".into());
                            }
                            let n = match c {
                                65..=90 => c - 65,
                                97..=122 => c - 97 + 26,
                                48..=57 => c - 48 + 52,
                                43 | 45 => 62,
                                47 | 95 => 63,
                                _ => return Err("base64 decode: invalid input".into()),
                            };
                            acc = (acc << 6) | n;
                            bits += 6;
                            if bits >= 8 {
                                bits -= 8;
                                data.push((acc >> bits) as u8);
                            }
                        }
                        // QPDF permits omitted trailing padding, but not a lone sextet.
                        if characters == 1 {
                            return Err("base64 decode: invalid input".into());
                        }
                        Cow::Owned(data)
                    } else if let Some(J::String(path)) = stream.get("datafile") {
                        let _path = memory
                            .as_ref()
                            .map(|m| m.reserve_temporary(path.len().saturating_mul(9)))
                            .transpose()?;
                        let name = String::from_utf16_lossy(path);
                        let bytes = read(&name)?
                            .ok_or_else(|| format!("cannot open stream datafile {name}"))?;
                        self.external_bytes = self
                            .external_bytes
                            .checked_add(bytes.len())
                            .filter(|n| *n <= limit)
                            .ok_or(LARGE)?;
                        Cow::Owned(bytes)
                    } else {
                        self.objects
                            .get_mut(&id.0)
                            .and_then(|o| o.data.take())
                            .ok_or(
                                "new \"stream\" must have exactly one of \"data\" or \"datafile\"",
                            )?
                    };
                    self.put(id, Value::Dict(dict), Some(data))
                } else if let Some(v) = entry.get("value") {
                    if *v == J::Null {
                        self.objects.remove(&id.0);
                    } else {
                        self.put(id, cos(v, &memory)?, None)
                    }
                }
            }
        }
        self.root = root_ref
            .or_else(|| {
                self.objects
                    .values()
                    .filter(|o| {
                        o.data.is_none()
                            && o.value.get(b"Type").and_then(Value::word) == Some(b"/Catalog")
                    })
                    .min_by_key(|o| o.order)
                    .map(|o| o.id)
            })
            .or(self.root);
        Ok(())
    }
    pub(in super::super) fn save(self, limit: usize) -> Result<Vec<u8>, String> {
        let (rn, rg) = self.root.ok_or("missing trailer /Root")?;
        let size = self.objects.last_key_value().map_or(1, |(n, _)| n + 1);
        if size > limit / 20 {
            return Err(LARGE.into());
        }
        if let Some(memory) = &self.memory {
            memory.reserve(size.saturating_mul(128))?;
        }
        let mut rows = vec![(0, 65535); size];
        let mut out = b"%PDF-1.7\n%\xc2\x81\xc2\x81\xc2\x81\xc2\x81\n\n".to_vec();
        for (n, o) in self.objects {
            if let Some(memory) = &self.memory {
                memory.reserve(o.value.allocation_bytes())?;
            }
            rows[n] = (out.len(), o.id.1);
            writeln!(out, "{n} {} obj", o.id.1).unwrap();
            if let Some(data) = o.data {
                write_stream(&mut out, o.value, &data, None, limit, &self.memory)?
            } else {
                encode(&o.value, &mut out)?
            };
            out.extend_from_slice(b"\nendobj\n\n");
            if out.len() > limit {
                return Err(LARGE.into());
            }
        }
        let offset = out.len();
        if rows.len() * 20 > limit.saturating_sub(offset) {
            return Err(LARGE.into());
        }
        writeln!(out, "xref\n0 {size}").unwrap();
        for (pos, g) in rows {
            writeln!(
                out,
                "{pos:010} {g:05} {} ",
                if pos == 0 { 'f' } else { 'n' }
            )
            .unwrap()
        }
        write!(out, "trailer\n<<\n/Size {size}\n/Root {rn} {rg} R\n").unwrap();
        if let Some((n, g)) = self.info {
            writeln!(out, "/Info {n} {g} R").unwrap()
        }
        write!(out, ">>\n\nstartxref\n{offset}\n%%EOF").unwrap();
        if out.len() > limit {
            Err(LARGE.into())
        } else {
            Ok(out)
        }
    }
}

// The JSON parser reports a byte offset. On a failure only, recover the
// surrounding grammar and UTF-16 position used by JSON.parse diagnostics.
fn syntax(input: &str, e: json::Error) -> String {
    use json::ErrorKind::*;
    if matches!(e.kind, ByteLimit | DepthLimit | NodeLimit | InvalidLimits) {
        return "QPDF JSON input limit exceeded".into();
    }
    let bytes = input.as_bytes();
    let mut pos = e.offset.min(bytes.len());
    let mut parents = vec![];
    let mut last = b' '; // k: complete key, v: complete value, or literal punctuation
    let mut quoted = false;
    let mut key = false;
    let mut slash = false;
    let mut hex = 0;
    let mut i = 0;
    let mut zero = None;
    while i < pos {
        let b = bytes[i];
        i += 1;
        if quoted {
            if hex > 0 {
                hex -= 1
            } else if slash {
                slash = false;
                if b == b'u' {
                    hex = 4
                }
            } else if b == b'\\' {
                slash = true
            } else if b == b'"' {
                quoted = false;
                last = if key { b'k' } else { b'v' }
            }
            continue;
        }
        match b {
            b' ' | b'\r' | b'\n' | b'\t' => (),
            b'{' | b'[' => {
                parents.push(b);
                last = b
            }
            b'}' | b']' => {
                parents.pop();
                last = b'v'
            }
            b':' | b',' => last = b,
            b'"' => {
                quoted = true;
                key = parents.last() == Some(&b'{') && matches!(last, b'{' | b',')
            }
            _ => {
                let start = i - 1;
                while i < pos && !b"{}[],:\" \r\n\t".contains(&bytes[i]) {
                    i += 1
                }
                if matches!(&bytes[start..i], b"0" | b"-0") {
                    zero = Some(i)
                }
                last = b'v'
            }
        }
    }
    let ch = bytes.get(pos).copied();
    let stem = if quoted {
        if hex > 0 {
            Some("Bad Unicode escape in JSON")
        } else if slash && ch.is_some() {
            Some("Bad escaped character in JSON")
        } else if ch.is_some() {
            Some("Bad control character in string literal in JSON")
        } else if !slash {
            Some("Unterminated string in JSON")
        } else {
            None
        }
    } else if e.kind == InvalidNumber {
        let prefix = &bytes[..pos];
        if prefix.ends_with(b".") {
            Some("Unterminated fractional number in JSON")
        } else if prefix.ends_with(b"-")
            && !matches!(prefix.get(pos.wrapping_sub(2)), Some(b'e' | b'E'))
        {
            Some("No number after minus sign in JSON")
        } else {
            Some("Exponent part is missing a number in JSON")
        }
    } else if zero == Some(pos) && ch.is_some_and(|b| b.is_ascii_digit()) {
        Some("Unexpected number in JSON")
    } else if e.kind == TrailingData {
        Some("Unexpected non-whitespace character after JSON")
    } else if last == b'k' {
        Some("Expected ':' after property name in JSON")
    } else if last == b'{' {
        Some("Expected property name or '}' in JSON")
    } else if last == b',' && parents.last() == Some(&b'{') {
        Some("Expected double-quoted property name in JSON")
    } else if last == b'v' && parents.last() == Some(&b'{') {
        Some("Expected ',' or '}' after property value in JSON")
    } else if last == b'v' && parents.last() == Some(&b'[') {
        Some("Expected ',' or ']' after array element in JSON")
    } else {
        None
    };
    if stem.is_none() && !quoted {
        if matches!(input, "undefined" | "NaN" | "Infinity" | "[object Object]") {
            return format!("\"{input}\" is not valid JSON");
        }
        let literal: &[u8] = match ch {
            Some(b't') => b"true",
            Some(b'f') => b"false",
            Some(b'n') => b"null",
            _ => b"",
        };
        pos += literal
            .iter()
            .zip(&bytes[pos..])
            .take_while(|(a, b)| a == b)
            .count();
    }
    let prefix = &input[..pos];
    let at = prefix.encode_utf16().count();
    if let Some(stem) = stem {
        let mut line = 1;
        let mut column = 1;
        let mut cr = false;
        for u in prefix.encode_utf16() {
            match u {
                13 => {
                    line += 1;
                    column = 1
                }
                10 => {
                    if !cr {
                        line += 1
                    };
                    column = 1
                }
                _ => column += 1,
            }
            cr = u == 13
        }
        return format!("{stem} at position {at} (line {line} column {column})");
    }
    if pos == input.len() {
        return "Unexpected end of JSON input".into();
    }
    let units = input.encode_utf16().count();
    let excerpt = if units <= 20 {
        format!("\"{input}\"")
    } else {
        let start = at.saturating_sub(10);
        let end = (at + 10).min(units);
        let window: Vec<_> = input.encode_utf16().skip(start).take(end - start).collect();
        format!(
            "{}\"{}\"{}",
            if at >= 10 { "..." } else { "" },
            String::from_utf16_lossy(&window),
            if end < units { "..." } else { "" }
        )
    };
    let c = String::from_utf16_lossy(&[input[pos..].encode_utf16().next().unwrap()]);
    format!("Unexpected token '{c}', {excerpt} is not valid JSON")
}

#[cfg(test)]
mod admission_tests {
    use super::*;
    use crate::budget::alloc::AllocationGuard;
    mod fixture {
        include!("../../tests/fixtures/qpdf-json-admission.rs");
    }

    #[test]
    fn exact_eight_mib_image_update_fits_with_live_operands() {
        let samples = fixture::samples();
        let input = fixture::update(&samples);
        let hash = |bytes: &[u8]| {
            safe_bash_checksum_engine::sha256_bytes(bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        assert_eq!(
            hash(fixture::INPUT),
            "fddc9e5cb19ebff4ffa7927f3f5f55ac24c9350f0e8ebabf2d4fd12b7903f950"
        );
        assert_eq!(input.len(), 11_185_095);
        assert_eq!(
            hash(input.as_bytes()),
            "5b83671623a13af57b150f10cb486eda2caf6626c464e28a94f1c7a335ea62c6"
        );
        assert_eq!(
            hash(&samples),
            "4adba8e8bec75580fe30cea0a0f177df597a5a1b5437d996ace32d8474fc91c8"
        );
        for limit in [128 << 20, 1 << 20] {
            let guard = AllocationGuard::new(limit);
            let operands = guard.scope();
            if limit == 128 << 20 {
                // The command's source/read buffers remain live during apply.
                operands.reserve(32 << 20).unwrap();
            }
            let mut doc = JsonDocument::from_pdf(
                fixture::INPUT,
                "",
                Some(guard.scope()),
                &Default::default(),
            )
            .unwrap();
            let result = doc.apply(input.as_bytes(), &mut |_| unreachable!(), 16 << 20);
            if limit == 128 << 20 {
                result.unwrap();
                assert_eq!(doc.objects[&5].data.as_deref().unwrap(), samples);
                let image = &doc.objects[&5].value;
                for (key, value) in [
                    (b"Width".as_slice(), 2048.),
                    (b"Height", 4096.),
                    (b"BitsPerComponent", 8.),
                ] {
                    assert_eq!(image.get(key).and_then(Value::number), Some(value));
                }
                for (key, value) in [
                    (b"Type".as_slice(), b"/XObject".as_slice()),
                    (b"Subtype", b"/Image"),
                    (b"ColorSpace", b"/DeviceGray"),
                    (b"Interpolate", b"false"),
                    (b"Intent", b"/RelativeColorimetric"),
                ] {
                    assert_eq!(image.get(key).and_then(Value::word), Some(value));
                }
                let mut decode = vec![];
                encode(image.get(b"Decode").unwrap(), &mut decode).unwrap();
                assert_eq!(decode, b"[ 0 1 ]");
                assert!(image.get(b"Filter").is_none());
                assert_eq!(doc.root, Some((1, 0)));
                assert_eq!(doc.info, Some((7, 0)));
                let original =
                    JsonDocument::from_pdf(fixture::INPUT, "", None, &Default::default()).unwrap();
                for id in [1, 2, 3, 4, 6, 7] {
                    let mut before = vec![];
                    let mut after = vec![];
                    encode(&original.objects[&id].value, &mut before).unwrap();
                    encode(&doc.objects[&id].value, &mut after).unwrap();
                    assert_eq!(after, before);
                    assert_eq!(doc.objects[&id].data, original.objects[&id].data);
                }
                assert!(guard.current_bytes() < 42 << 20);
            } else {
                assert!(result.is_err());
                assert!(doc.memory.as_ref().unwrap().failed());
            }
            drop(doc);
            drop(operands);
            assert_eq!(guard.current_bytes(), 0);
        }
    }

    #[test]
    fn string_payload_and_small_nodes_have_different_admission_costs() {
        let payload = "A".repeat(64 * 1024);
        let input = format!(r#"{{"objects":{{"obj:1 0 R":{{"stream":{{"data":"{payload}"}}}}}}}}"#);
        let guard = AllocationGuard::new(1 << 20);
        let memory = guard.scope();
        let mut doc = JsonDocument {
            memory: Some(memory.clone()),
            ..Default::default()
        };
        doc.apply(input.as_bytes(), &mut |_| panic!("inline stream"), 1 << 20)
            .unwrap();
        assert_eq!(doc.objects[&1].data.as_deref().unwrap(), vec![0; 48 * 1024]);
        // The parsed UTF-16 string is gone, but the decoded stream is still owned.
        assert!(guard.current_bytes() >= 48 * 1024);
        assert!(guard.current_bytes() < 128 * 1024);
        drop(doc);
        drop(memory);
        assert_eq!(guard.current_bytes(), 0);

        let nodes = format!(
            r#"{{"objects":{{}},"ignored":[{}null]}}"#,
            "null,".repeat(input.len() / 5)
        );
        let mut doc = JsonDocument {
            memory: Some(guard.scope()),
            ..Default::default()
        };
        assert!(
            doc.apply(nodes.as_bytes(), &mut |_| unreachable!(), 1 << 20)
                .is_err()
        );
        assert!(doc.memory.as_ref().unwrap().failed());
        drop(doc);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn parser_admission_releases_on_syntax_error_and_respects_other_owners() {
        let input = format!(
            r#"{{"objects":{{}},"ignored":"{}"}}"#,
            "x".repeat(64 * 1024)
        );
        let guard = AllocationGuard::new(1 << 20);
        let other = guard.scope();
        other.reserve(768 * 1024).unwrap();
        let mut doc = JsonDocument {
            memory: Some(guard.scope()),
            ..Default::default()
        };
        assert!(
            doc.apply(input.as_bytes(), &mut |_| unreachable!(), 1 << 20)
                .is_err()
        );
        assert!(doc.memory.as_ref().unwrap().failed());
        drop(doc);
        assert_eq!(guard.current_bytes(), 768 * 1024);
        drop(other);
        let mut doc = JsonDocument {
            memory: Some(guard.scope()),
            ..Default::default()
        };
        let error = doc
            .apply(
                &input.as_bytes()[..input.len() - 2],
                &mut |_| unreachable!(),
                1 << 20,
            )
            .unwrap_err();
        assert!(error.contains("Unterminated string"), "{error}");
        assert!(!doc.memory.as_ref().unwrap().failed());
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn escaped_strings_and_lossy_utf8_keep_parser_semantics_and_release_scratch() {
        let escaped = format!(
            r#"{{"objects":{{}},"ignored":"{}"}}"#,
            r#"\\\"{{}},\uD800 Ω"#.repeat(1024)
        );
        for input in [escaped.as_bytes(), b"{\"objects\":{},\"ignored\":\"\xff\"}"] {
            let guard = AllocationGuard::new(1 << 20);
            let mut doc = JsonDocument {
                memory: Some(guard.scope()),
                ..Default::default()
            };
            doc.apply(input, &mut |_| unreachable!(), 1 << 20).unwrap();
            assert_eq!(guard.current_bytes(), 0);
        }
    }

    #[test]
    fn converted_strings_are_admitted_while_the_json_source_is_live() {
        let input = format!(
            r#"{{"objects":{{"obj:1 0 R":{{"value":"u:{}"}}}}}}"#,
            "x".repeat(64 * 1024)
        );
        for limit in [1 << 20, 4 << 20] {
            let guard = AllocationGuard::new(limit);
            let mut doc = JsonDocument {
                memory: Some(guard.scope()),
                ..Default::default()
            };
            let result = doc.apply(input.as_bytes(), &mut |_| unreachable!(), 1 << 20);
            if limit == 1 << 20 {
                assert!(result.is_err());
                assert!(doc.memory.as_ref().unwrap().failed());
            } else {
                result.unwrap();
                let Value::String { bytes, .. } = &doc.objects[&1].value else {
                    panic!("PDF string")
                };
                assert_eq!(bytes, &vec![b'x'; 64 * 1024]);
                assert!(guard.current_bytes() >= bytes.len());
            }
            drop(doc);
            assert_eq!(guard.current_bytes(), 0);
        }
    }
}
