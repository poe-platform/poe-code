#[cfg(test)]
use crate::commands::archive::pdf_reader::Tokens;
// qpdf's JSON reports describe indexed COS objects, including unreferenced ones.
use super::super::pdf_string;
use super::{ObjectId, Objects, PageSource, Value};
use crate::commands::archive::base64_encode;
use mcp_protocol_rust::json::{self, Value as J};
use std::collections::{BTreeMap, BTreeSet};

#[path = "pdf_json_names.rs"]
mod pdf_json_names;

const INVALID: &str = "qpdf: invalid PDF object or stream\n";
const SHELL_ERROR: &str = "shell: line 1: internal error\n";
type Report = (Vec<u8>, Vec<(String, Vec<u8>)>, Vec<String>);

fn string(s: &str) -> J {
    J::String(s.encode_utf16().collect())
}
fn record<const N: usize>(items: [(&str, J); N]) -> J {
    J::Object(
        items
            .into_iter()
            .map(|(k, v)| (k.encode_utf16().collect(), v))
            .collect(),
    )
}
use pdf_string::name;
fn text(v: &Value<'_>) -> Option<String> {
    match v {
        Value::String { bytes, .. } => Some(pdf_string::decode(bytes)),
        Value::Word(w) => Some(name(w.strip_prefix(b"/")?)),
        _ => None,
    }
}
fn pdf_text(bytes: &[u8]) -> Vec<u16> {
    if let Some(rest) = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]) {
        return pdf_string::raw_json_units(rest);
    }
    if bytes.starts_with(&[0xfe, 0xff]) || bytes.starts_with(&[0xff, 0xfe]) {
        let little = bytes[0] == 0xff;
        let mut high = 0;
        let mut result = Vec::new();
        for pair in bytes[2..].as_chunks::<2>().0 {
            let unit = if little { u16::from_le_bytes([pair[0], pair[1]]) } else { u16::from_be_bytes([pair[0], pair[1]]) };
            let code = match unit {
                0xd800..=0xdbff => { high = 0x10000 + ((u32::from(unit) & 0x3ff) << 10); continue; }
                0xdc00..=0xdfff => high + (u32::from(unit) & 0x3ff),
                _ => u32::from(unit),
            };
            high = 0;
            result.extend(char::from_u32(code).unwrap_or('�').encode_utf16(&mut [0; 2]).iter().copied());
        }
        return result;
    }
    pdf_string::decode(bytes).replace('\u{7f}', "�").encode_utf16().collect()
}

fn pdf_json_string(bytes: &[u8], version: u32) -> J {
    let unicode = bytes.starts_with(&[0xfe, 0xff]) || bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    if version != 1 && !unicode {
        let non_ascii = bytes.iter().filter(|&&b| b >= 127 || (24..32).contains(&b)).count();
        if bytes.iter().any(|&b| (b < 24 && !matches!(b, 8 | 9 | 10 | 12 | 13)) || matches!(b, 127 | 173)) || non_ascii > bytes.len() / 5 {
            return string(&format!("b:{}", crate::commands::archive::hex_encode(bytes)));
        }
    }
    J::String(if version == 1 { pdf_text(bytes) } else { "u:".encode_utf16().chain(pdf_text(bytes)).collect() })
}

fn json_name(bytes: &[u8], version: u32) -> String {
    let decoded = pdf_string::name_bytes(bytes);
    if version != 1 && let Ok(text) = std::str::from_utf8(&decoded) { return format!("/{text}"); }
    let mut encoded = if version == 1 { "/".to_string() } else { "n:/".to_string() };
    for b in decoded {
        if !(33..=126).contains(&b) || b"#%()/<>[]{}".contains(&b) {
            use std::fmt::Write;
            write!(encoded, "#{b:02x}").unwrap();
        } else { encoded.push(char::from(b)); }
    }
    encoded
}

impl<'a> Objects<'a> {
    pub(super) fn normalize_json_value(&mut self, value: &mut Value<'a>) -> Option<()> {
        match value {
            Value::Ref(id) => {
                if !self.xref.contains_key(id) && !self.repaired.contains_key(id) { *value = Value::Word(b"null".as_slice().into()); }
            }
            Value::Array(items) => for item in items { self.normalize_json_value(item)?; },
            Value::Dict(items) => {
                let mut seen = BTreeSet::new();
                items.reverse();
                items.retain(|(key, _)| seen.insert(pdf_string::name_bytes(key)));
                items.reverse();
                for (_, item) in items.iter_mut() { self.normalize_json_value(item)?; }
                let keep: Option<Vec<_>> = items.iter().map(|(_, item)| self.json_value_is_null(item).map(|null| !null)).collect();
                let mut keep = keep?.into_iter();
                items.retain(|_| keep.next().unwrap());
            }
            _ => {}
        }
        Some(())
    }

    fn json_value_is_null(&mut self, value: &Value<'a>) -> Option<bool> {
        let Value::Ref(id) = value else { return Some(value.word() == Some(b"null")); };
        let mut id = *id;
        let mut seen = BTreeSet::new();
        loop {
            if (!self.xref.contains_key(&id) && !self.repaired.contains_key(&id)) || !seen.insert(id) { return Some(true); }
            let (value, _) = self.object(id)?;
            match value {
                Value::Ref(next) => id = next,
                _ => return Some(value.word() == Some(b"null")),
            }
        }
    }
}

fn cos(v: &Value<'_>, version: u32) -> J {
    match v {
        Value::Ref((n, g)) => string(&format!("{n} {g} R")),
        Value::String { bytes, .. } => pdf_json_string(bytes, version),
        Value::Word(w) => match w.as_ref() {
            b"true" => J::Bool(true),
            b"false" => J::Bool(false),
            _ if w.starts_with(b"/") => string(&json_name(&w[1..], version)),
            _ => v.number().map_or(J::Null, J::Number),
        },
        Value::Array(items) => J::Array(items.iter().map(|v| cos(v, version)).collect()),
        Value::Dict(items) => {
            let mut entries = BTreeMap::new();
            for (key, v) in items {
                entries.insert(pdf_string::name_bytes(key), (json_name(key, version).encode_utf16().collect(), cos(v, version)));
            }
            J::Object(entries.into_values().collect())
        }
    }
}

// Bound the indented representation as it is produced; nested arrays can be
// much larger as JSON than they are in the PDF. Scalar encoding follows JS.
fn pretty(v: &J, depth: usize, out: &mut Vec<u8>, limit: usize) -> Result<(), &'static str> {
    let pad = |out: &mut Vec<u8>, d: usize| {
        if d * 2 + 1 > limit.saturating_sub(out.len()) {
            return Err(SHELL_ERROR);
        }
        out.push(b'\n');
        out.extend(std::iter::repeat_n(b' ', d * 2));
        Ok(())
    };
    let size = match v {
        J::Object(a) => a.len(),
        J::Array(a) => a.len(),
        J::String(units) => {
            out.push(b'"');
            for decoded in char::decode_utf16(units.iter().copied()) {
                match decoded {
                    Err(error) if (0xdc80..=0xdcff).contains(&error.unpaired_surrogate()) => out.push((error.unpaired_surrogate() - 0xdc00) as u8),
                    other => match other.unwrap_or('�') {
                        '"' => out.extend_from_slice(b"\\\""),
                        '\\' => out.extend_from_slice(b"\\\\"),
                        '\u{8}' => out.extend_from_slice(b"\\b"),
                        '\t' => out.extend_from_slice(b"\\t"),
                        '\n' => out.extend_from_slice(b"\\n"),
                        '\u{c}' => out.extend_from_slice(b"\\f"),
                        '\r' => out.extend_from_slice(b"\\r"),
                        c if c < ' ' => {
                            use std::io::Write;
                            write!(out, "\\u{:04x}", u32::from(c)).map_err(|_| SHELL_ERROR)?;
                        }
                        c => out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
                    }
                }
                if out.len() >= limit { return Err(SHELL_ERROR); }
            }
            out.push(b'"');
            return if out.len() <= limit { Ok(()) } else { Err(SHELL_ERROR) };
        }
        _ => {
            let s = json::stringify(v);
            if s.len() > limit.saturating_sub(out.len()) {
                return Err(SHELL_ERROR);
            }
            out.extend_from_slice(s.as_bytes());
            return Ok(());
        }
    };
    let obj = matches!(v, J::Object(_));
    out.push(if obj { b'{' } else { b'[' });
    for i in 0..size {
        if i > 0 {
            out.push(b',');
        }
        pad(out, depth + 1)?;
        let item = match v {
            J::Array(a) => &a[i],
            J::Object(a) => {
                pretty(&J::String(a[i].0.clone()), depth + 1, out, limit)?;
                out.extend_from_slice(b": ");
                &a[i].1
            }
            _ => unreachable!(),
        };
        pretty(item, depth + 1, out, limit)?;
    }
    if size != 0 {
        pad(out, depth)?;
    }
    out.push(if obj { b'}' } else { b']' });
    if out.len() > limit {
        return Err(SHELL_ERROR);
    }
    Ok(())
}

#[path = "pdf_json_pages.rs"]
mod pdf_json_pages;

fn attachment_date(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if !bytes.starts_with(b"D:") || bytes.len() < 16 || !bytes[2..16].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let zone = if bytes.len() > 16 && bytes[16] != b'Z' {
        if bytes.len() != 23 || !matches!(bytes[16], b'+' | b'-') || bytes[19] != b'\'' || bytes[22] != b'\''
            || !bytes[17..19].iter().chain(&bytes[20..22]).all(u8::is_ascii_digit) {
            return None;
        }
        format!("{}:{}", &value[16..19], &value[20..22])
    } else {"Z".into()};
    Some(format!("{}-{}-{}T{}:{}:{}{zone}", &value[2..6], &value[6..8], &value[8..10], &value[10..12], &value[12..14], &value[14..16]))
}

impl<'a> PageSource<'a> {
    fn json_attachment(&mut self, reference: &Value<'a>) -> J {
        let spec = self.objects.resolve(reference);
        let embedded = spec.as_ref().and_then(|s| s.get(b"EF")).and_then(|v| self.objects.resolve(v));
        let mut names = BTreeMap::new();
        let mut streams = BTreeMap::new();
        let mut preferred_name = J::Null;
        let mut preferred_contents = string("null");
        let mut name_priority = usize::MAX;
        let mut contents_priority = usize::MAX;
        let mut keys = vec![b"UF".as_slice(), b"F", b"Unix", b"DOS", b"Mac"];
        if let Some(Value::Dict(entries)) = &embedded {
            keys.extend(entries.iter().map(|(key, _)| key.as_ref()).filter(|key| !matches!(*key, b"UF" | b"F" | b"Unix" | b"DOS" | b"Mac")));
        }
        for key in keys {
            let decoded_key = pdf_string::name_bytes(key);
            let priority = match decoded_key.as_slice() {
                b"UF" => 0, b"F" => 1, b"Unix" => 2, b"DOS" => 3, b"Mac" => 4,
                _ => usize::MAX,
            };
            let standard = priority != usize::MAX;
            let label: Vec<u16> = [u16::from(b'/')].into_iter().chain(pdf_string::raw_json_units(&decoded_key)).collect();
            if standard && let Some(Value::String {bytes, ..}) = spec.as_ref().and_then(|s| s.get(key)).and_then(|v| self.objects.resolve(v)) {
                let name = string(&pdf_string::decode(&bytes));
                if priority < name_priority { preferred_name = name.clone(); name_priority = priority; }
                names.insert(label.clone(), name);
            }
            let Some(stream_ref) = embedded.as_ref().and_then(|e| e.get(key)) else {continue};
            let Some(stream @ Value::Dict(_)) = self.objects.resolve(stream_ref) else {continue};
            if priority < contents_priority && let Value::Ref((n, g)) = stream_ref {
                preferred_contents = string(&format!("{n} {g} R"));
                contents_priority = priority;
            }
            let params = stream.get(b"Params").and_then(|v| self.objects.resolve(v));
            let checksum = match params.as_ref().and_then(|p| p.get(b"CheckSum")).and_then(|v| self.objects.resolve(v)) {
                Some(Value::String {bytes, ..}) if !bytes.is_empty() => string(&bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()),
                _ => J::Null,
            };
            let date = match params.as_ref().and_then(|p| p.get(b"CreationDate")).and_then(|v| self.objects.resolve(v)) {
                Some(Value::String {bytes, ..}) => attachment_date(&pdf_string::decode(&bytes)).map_or(J::Null, |s| string(&s)),
                _ => J::Null,
            };
            let mime = match stream.get(b"Subtype").and_then(|v| self.objects.resolve(v)) {
                Some(Value::Word(w)) if w.starts_with(b"/") && w.len() > 1 => string(&name(&w[1..])),
                _ => J::Null,
            };
            streams.insert(label, record([
                ("checksum", checksum), ("creationdate", date.clone()), ("mimetype", mime),
                // Native qpdf uses CreationDate for both date fields.
                ("modificationdate", date),
            ]));
        }
        let description = match spec.as_ref().and_then(|s| s.get(b"Desc")).and_then(|v| self.objects.resolve(v)) {
            Some(Value::String {bytes, ..}) if !bytes.is_empty() => string(&pdf_string::decode(&bytes)),
            _ => J::Null,
        };
        let mut filespec = String::new();
        super::pdf_inspect::display(reference, &mut filespec);
        record([
            ("description", description),
            ("filespec", string(&filespec)),
            ("names", J::Object(names.into_iter().collect())),
            ("preferredcontents", preferred_contents), ("preferredname", if matches!(preferred_name, J::Null) { string("") } else { preferred_name }),
            ("streams", J::Object(streams.into_iter().collect())),
        ])
    }

    pub(in crate::commands::archive) fn qpdf_json(
        &mut self,
        version: u32,
        inline_images:Option<(u64,bool)>,
        keys: &[String],
        selectors: &[Option<ObjectId>],
        (mode, decode_level): (&str, &str),
        (input, prefix, destination): (&str, &str, Option<&str>),
        limit: usize,
    ) -> Result<Report, &'static str> {
        let include = |key: &str| keys.is_empty() || keys.iter().any(|k| k == key);
        let include_objects = include(if version == 1 { "objects" } else { "qpdf" });
        let include_info = version == 1 && include("objectinfo");
        if ["pages", "pagelabels", "acroform", "outlines"].iter().any(|key| include(key)) || inline_images.is_some() {
            let root = self.trailer.get(b"Root").and_then(Value::reference).ok_or(INVALID)?;
            self.objects.require_page_tree(root, &self.catalog)?;
            (self.pages, self.tree) = self.objects.page_tree(root, &self.catalog, 0).ok_or(INVALID)?;
        }
        if include_objects || include_info {
            self.validate_objects().ok_or(INVALID)?;
        }
        let mut ids: Vec<_> = self.objects.xref.iter().filter_map(|(id, (location, _))|
            (!matches!(location, super::super::Location::Missing) || self.objects.repaired.contains_key(id) || self.objects.warned_objects.contains(id)).then_some(*id)).collect();
        ids.extend(
            self.pages
                .iter()
                .filter(|id| !self.objects.xref.contains_key(id)),
        );
        let mut highest = ids.iter().map(|id| id.0).max().unwrap_or(0);
        let mut edits=BTreeMap::new();
        let mut warnings = Vec::new();
        let mut edited_pages=BTreeSet::new();
        if let Some((minimum,compress))=inline_images{
            let mut state=super::pdf_stamp::LayerState::default();
            state.counts=self.objects.reference_counts(&self.pages,&self.tree);
            let mut next=highest.checked_add(1).ok_or(SHELL_ERROR)?;
            let mut left=limit;
            state.externalize_images(&mut self.objects,&self.pages,&mut self.tree,&mut edits,&mut next,&mut left,minimum,compress).map_err(|_|SHELL_ERROR)?;
            state.finish(&mut edits,left).map_err(|_|SHELL_ERROR)?;
            ids.extend(edits.keys().copied().filter(|id|id.0>highest));
            highest=next-1;
            edited_pages.extend(self.pages.iter().copied());
        }
        let named_files = if include("attachments") {
            self.qpdf_named_files(&mut edits, &mut highest, input, None, true, &mut warnings).ok_or(INVALID)?
        } else { Vec::new() };
        ids.extend(edits.keys().copied());
        let mut pages = Vec::new();
        // Newly externalized streams and repaired name-tree nodes participate
        // in reference validation before the serialized edits are consumed.
        for (&id, bytes) in &edits {
            if self.objects.xref.get(&id).is_some_and(|row| !matches!(row.0, super::super::Location::Missing)) { continue; }
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(bytes.len()).ok_or(SHELL_ERROR)?;
            let value = super::super::Cursor(bytes).value(0, &mut self.objects.tokens, true).ok_or(INVALID)?.into_owned();
            self.objects.repaired.insert(id, value);
        }
        if include("pages") {
            for index in 0..self.pages.len() { pages.push(self.json_page(index, version, &edits).ok_or(INVALID)?); }
        }
        let mut objects = Vec::new();
        let mut object_info = Vec::new();
        let mut files = Vec::new();
        let mut remaining = limit;
        let mut inline_budget = limit;
        ids.sort_unstable();
        ids.dedup();
        for id in ids {
            if !include_objects && !include_info { continue; }
            if !selectors.is_empty() && !selectors.contains(&Some(id)) {
                continue;
            }
            let mut decoded_dict = None;
            let mut stream_offset = 0;
            let (mut v, stream) = if let Some(body)=edits.remove(&id){
                let mut c=super::super::Cursor(&body);
                let v=c.value(0,&mut self.objects.tokens,true).ok_or(INVALID)?.into_owned();c.skip();
                let raw=if c.0.is_empty(){None}else{
                    let b=c.0.strip_prefix(b"stream\n").and_then(|s|s.strip_suffix(b"\nendstream")).ok_or(INVALID)?;
                    Some(b.to_vec().into())
                };
                (v,raw)
            }else if edited_pages.contains(&id) && let Some(Some(v))=self.tree.get(&id){
                (v.clone(),None)
            }else if self.objects.xref.contains_key(&id) {
                let (v, mut c) = self.objects.object(id).ok_or(INVALID)?;
                c.skip();
                let stream = if c.0.starts_with(b"stream") {
                    if version == 2 && mode != "none" && include_objects {
                        stream_offset = self.objects.stream_offset(c).ok_or(INVALID)?;
                        let mut dict = v.clone();
                        let bytes = self.objects.raw_stream(id, &mut dict, c).ok_or(INVALID)?;
                        decoded_dict = Some(dict);
                        Some(bytes)
                    } else { Some(std::borrow::Cow::Borrowed(b"".as_slice())) }
                } else {
                    None
                };
                (v, stream)
            } else {
                (
                    self.tree.get(&id).and_then(|v| v.clone()).ok_or(INVALID)?,
                    None,
                )
            };
            self.objects.normalize_json_value(&mut v).ok_or(SHELL_ERROR)?;
            if include_info {
                let mut value = |key| v.get(key).and_then(|v| self.objects.resolve(v)).map_or(J::Null, |v| cos(&v, version));
                object_info.push((format!("{} {} R", id.0, id.1).encode_utf16().collect(), record([("stream", record([
                    ("filter", if stream.is_some() { value(b"Filter") } else { J::Null }),
                    ("is", J::Bool(stream.is_some())),
                    ("length", if stream.is_some() { value(b"Length") } else { J::Null }),
                ]))])));
            }
            if !include_objects { continue; }
            let obj = if version == 1 { cos(&v, version) } else if let Some(bytes) = stream {
                let mut fields = Vec::new();
                if mode != "none" {
                    let dict = decoded_dict.as_ref().unwrap_or(&v);
                    let filter = dict.get(b"Filter").cloned().and_then(|v| self.objects.filter_value(v));
                    let filters = match filter { Some(Value::Array(items)) => items, Some(value) => vec![value], None => vec![] };
                    let mut filtered = decode_level != "none";
                    for filter in filters {
                        let filter = self.objects.filter_value(filter).ok_or(INVALID)?;
                        filtered &= match filter.word() {
                            Some(b"/FlateDecode" | b"/Fl" | b"/LZWDecode" | b"/LZW" | b"/ASCIIHexDecode" | b"/AHx" | b"/ASCII85Decode" | b"/A85") => true,
                            Some(b"/RunLengthDecode" | b"/RL") => matches!(decode_level, "specialized" | "all"),
                            _ => false,
                        };
                    }
                    let data = if filtered {
                        match self.objects.decode(dict, bytes.clone()) {
                            Some(data) => data,
                            None => {
                                let error = self.objects.decode_error.take().ok_or(SHELL_ERROR)?;
                                if error == "input stream is complete but output may still be valid" {
                                    warnings.push(format!("WARNING: {input} (offset {stream_offset}): {error}\n"));
                                    std::borrow::Cow::Owned(Vec::new())
                                } else {
                                    warnings.push(format!("WARNING: {input} (offset {stream_offset}): error decoding stream data for object {} {}: {error}\n", id.0, id.1));
                                    warnings.push(format!("WARNING: {input} (offset {stream_offset}): stream will be re-processed without filtering to avoid data loss\n"));
                                    filtered = false;
                                    bytes
                                }
                            }
                        }
                    } else { bytes };
                    if filtered && let Some(dict) = decoded_dict {
                        v = dict;
                        self.objects.normalize_json_value(&mut v).ok_or(SHELL_ERROR)?;
                    }
                    if let Value::Dict(entries) = &mut v {
                        entries.retain(|(key, _)| key.as_ref() != b"Length" && (!filtered || !matches!(key.as_ref(), b"Filter" | b"DecodeParms")));
                    }
                    if mode == "inline" {
                        inline_budget = inline_budget
                            .checked_sub(data.len().div_ceil(3).checked_mul(4).ok_or(SHELL_ERROR)?)
                            .ok_or(SHELL_ERROR)?;
                        fields.push((
                            "data".encode_utf16().collect(),
                            string(&base64_encode(&data)),
                        ));
                    } else {
                        let path = format!("{prefix}-{}", id.0);
                        fields.push(("datafile".encode_utf16().collect(), string(&path)));
                        // The stream must decode within its limit even when the
                        // report replaces it at publication.
                        if data.len() > limit {
                            return Err(SHELL_ERROR);
                        }
                        if Some(path.as_str()) == destination {
                            files.push((path, Vec::new()));
                        } else {
                            remaining = remaining.checked_sub(data.len()).ok_or(SHELL_ERROR)?;
                            files.push((path, data.into_owned()));
                        }
                    }
                }
                fields.push(("dict".encode_utf16().collect(), cos(&v, version)));
                record([("stream", J::Object(fields))])
            } else {
                record([("value", cos(&v, version))])
            };
            objects.push((
                format!("{}{} {} R", if version == 1 { "" } else { "obj:" }, id.0, id.1).encode_utf16().collect(),
                obj,
            ));
        }
        if include_objects && (selectors.is_empty() || selectors.contains(&None)) {
            let bytes = self.objects.bytes;
            let mut trailer = self.objects.recovered_trailer.clone().or_else(|| {
                super::super::last_xref(bytes).and_then(|offset| {
                    let header = bytes[..bytes.len().min(1024)].windows(5).position(|w| w == b"%PDF-")?;
                    self.objects.xref_revision(offset.checked_add(header)?, &mut |_, _| {})
                })
            }).unwrap_or_else(|| self.trailer.clone());
            self.objects.normalize_json_value(&mut trailer).ok_or(SHELL_ERROR)?;
            let value = cos(&trailer, version);
            objects.push(("trailer".encode_utf16().collect(), if version == 1 { value } else { record([("value", value)]) }));
        }

        let version_text = super::super::header_version(self.objects.bytes).ok_or(INVALID)?;
        let mut labels = Vec::new();
        for (index, label) in if include("pagelabels") { self
            .objects
            .tree_pairs(self.catalog.get(b"PageLabels"), b"Nums")
            .ok_or(INVALID)? } else { Vec::new() }
        {
            let Some(i) = self.objects.resolve(&index).and_then(|v| v.number()) else {
                continue;
            };
            let Some(v @ Value::Dict(_)) = self.objects.resolve(&label) else {
                continue;
            };
            let start = v.get(b"St").and_then(|v| self.objects.resolve(v)).and_then(|v| v.number()).unwrap_or(1.);
            let mut label = vec![("/St".encode_utf16().collect::<Vec<_>>(), J::Number(start))];
            if let Some(prefix @ Value::String { .. }) = v.get(b"P").and_then(|v| self.objects.resolve(v)) {
                label.push(("/P".encode_utf16().collect(), cos(&prefix, version)));
            }
            if let Some(style @ Value::Word(_)) = v.get(b"S").and_then(|v| self.objects.resolve(v))
                && style.word().is_some_and(|w| w.starts_with(b"/")) {
                label.push(("/S".encode_utf16().collect(), cos(&style, version)));
            }
            label.sort_by(|a, b| a.0.cmp(&b.0));
            labels.push(record([("index", J::Number(i)), ("label", J::Object(label))]));
        }
        let mut attachments = BTreeMap::new();
        for (key, spec) in named_files {
            attachments.insert(pdf_string::decode(&key), self.json_attachment(&spec));
        }
        let mut attachments: Vec<_> = attachments.into_iter().collect();
        attachments.sort_by_key(|(k, _)| {
            k.parse::<u32>()
                .ok()
                .filter(|n| n.to_string() == *k)
                .unwrap_or(u32::MAX)
        });
        let attachments = J::Object(
            attachments
                .into_iter()
                .map(|(k, v)| (k.encode_utf16().collect(), v))
                .collect(),
        );
        let outlines = if include("outlines") { self.json_outlines(version).ok_or(INVALID)? } else { J::Array(Vec::new()) };
        let form = if include("acroform") { self.json_form(version, input, &mut warnings).ok_or(INVALID)? } else { J::Null };
        let encrypt = if let Some(security) = &self.objects.security { security.json_report(version) } else {
            record([
                ("capabilities", record([
                    ("accessibility", J::Bool(true)), ("extract", J::Bool(true)),
                    (if version == 1 { "moddifyannotations" } else { "modify" }, J::Bool(true)),
                    (if version == 1 { "modify" } else { "modifyannotations" }, J::Bool(true)), ("modifyassembly", J::Bool(true)), ("modifyforms", J::Bool(true)),
                    ("modifyother", J::Bool(true)), ("printhigh", J::Bool(true)), ("printlow", J::Bool(true)),
                ])),
                ("encrypted", J::Bool(false)), ("ownerpasswordmatched", J::Bool(false)),
                ("parameters", record([
                    ("P", J::Number(0.)), ("R", J::Number(0.)), ("V", J::Number(0.)), ("bits", J::Number(0.)),
                    ("filemethod", string("none")), ("key", J::Null), ("method", string("none")),
                    ("streammethod", string("none")), ("stringmethod", string("none")),
                ])), ("recovereduserpassword", J::Null), ("userpasswordmatched", J::Bool(false)),
            ])
        };
        let mut sections = vec![
            ("pages", J::Array(pages)), ("pagelabels", J::Array(labels)),
            ("acroform", form), ("attachments", attachments), ("encrypt", encrypt), ("outlines", outlines),
        ];
        if version == 1 {
            sections.extend([("objects", J::Object(objects)), ("objectinfo", J::Object(object_info))]);
        } else {
            sections.push(("qpdf", J::Array(vec![record([
                ("jsonversion", J::Number(2.)), ("pdfversion", string(&version_text)),
                ("pushedinheritedpageresources", J::Bool(false)),
                ("calledgetallpages", J::Bool(self.objects.recovered_trailer.is_some() && !matches!(self.objects.offset_repair, super::super::OffsetRepair::Scanned) || inline_images.is_some() || ["pages", "pagelabels", "acroform", "outlines"].iter().any(|k| include(k)))),
                ("maxobjectid", J::Number(highest as f64)),
            ]), J::Object(objects)])));
        }
        let mut fields = vec![("version".encode_utf16().collect(), J::Number(version as f64)),
            ("parameters".encode_utf16().collect(), record([("decodelevel", string(decode_level))]))];
        for (key, value) in sections { if include(key) { fields.push((key.encode_utf16().collect(), value)); } }
        let report = J::Object(fields);
        let mut output = Vec::new();
        pretty(
            &report,
            0,
            &mut output,
            remaining.checked_sub(1).ok_or(SHELL_ERROR)?,
        )?;
        output.push(b'\n');
        Ok((output, files, warnings))
    }
}

impl<'a> PageSource<'a> {
    fn json_form(&mut self, version: u32, input: &str, warnings: &mut Vec<String>) -> Option<J> {
        let form = self
            .catalog
            .get(b"AcroForm")
            .and_then(|v| self.objects.resolve(v));
        let need = form
            .as_ref()
            .and_then(|v| v.get(b"NeedAppearances"))
            .and_then(|v| self.objects.resolve(v))
            .is_some_and(|v| v.word() == Some(b"true"));
        let mut fields = Vec::new();
        if let Some(form @ Value::Dict(_)) = &form {
            let mut reachable = BTreeSet::new();
            let mut pending = match form.get(b"Fields").and_then(|v| self.objects.resolve(v)) {
                Some(Value::Array(fields)) => fields,
                _ => Vec::new(),
            };
            while let Some(field) = pending.pop() {
                self.objects.tokens.consume(1)?;
                if field.reference().is_some_and(|id| !reachable.insert(id)) { continue; }
                if let Some(Value::Array(kids)) = self.objects.resolve(&field)
                    .and_then(|field| field.get(b"Kids").and_then(|v| self.objects.resolve(v))) {
                    pending.extend(kids);
                }
            }
            for (index, &id) in self.pages.iter().enumerate() {
                let page = self.objects.page_dict(id, &self.tree)?;
                if let Some(Value::Array(annotations)) = page.get(b"Annots").and_then(|v| self.objects.resolve(v)) {
                    for annotation in annotations {
                        let field = self.objects.json_field(&annotation, index + 1, form, version)?;
                        if !matches!(field, J::Null) {
                            if annotation.reference().is_none_or(|id| !reachable.contains(&id)) {
                                let warning = format!("WARNING: {input}: this widget annotation is not reachable from /AcroForm in the document catalog\n");
                                self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(warning.len())?;
                                warnings.push(warning);
                            }
                            fields.push(field);
                        }
                    }
                }
            }
        }
        Some(record([
            ("fields", J::Array(fields)),
            ("hasacroform", J::Bool(matches!(form, Some(Value::Dict(_))))),
            ("needappearances", J::Bool(need)),
        ]))
    }

    fn json_outlines(&mut self, version: u32) -> Option<J> {
        let root = self.catalog.get(b"Outlines").and_then(|v| self.objects.resolve(v));
        let first = root.as_ref().and_then(|v| v.get(b"First")).cloned();
        let named = self.objects.named_destinations(&self.catalog)?;
        let mut seen = BTreeSet::new();
        fn siblings<'a>(objects: &mut Objects<'a>, mut node: Option<Value<'a>>, named: &BTreeMap<String, Value<'a>>,
            pages: &[ObjectId], seen: &mut BTreeSet<ObjectId>, version: u32, depth: usize) -> Option<Vec<J>> {
            if depth > 64 { return None; }
            let mut rows = Vec::new();
            while let Some(reference) = node {
                objects.tokens.consume(1)?;
                if reference.reference().is_some_and(|id| !seen.insert(id)) { break; }
                let Some(value) = objects.resolve(&reference) else { break };
                let action = value.get(b"A").and_then(|v| objects.resolve(v));
                let mut dest = value.get(b"Dest").or_else(|| action.as_ref().and_then(|v| v.get(b"D"))).and_then(|v| objects.resolve(v));
                if let Some(name) = dest.as_ref().and_then(text) { dest = named.get(&name).and_then(|v| objects.resolve(v)); }
                if matches!(dest, Some(Value::Dict(_))) { dest = dest.as_ref().and_then(|v| v.get(b"D")).and_then(|v| objects.resolve(v)); }
                let target = match &dest { Some(Value::Array(items)) => items.first().and_then(Value::reference), _ => None };
                let position = target.and_then(|id| pages.iter().position(|p| *p == id));
                let title = value.get(b"Title").and_then(|v| objects.resolve(v)).and_then(|v| text(&v)).unwrap_or_default();
                let count = value.get(b"Count").and_then(|v| objects.resolve(v)).and_then(|v| v.number());
                let kids = siblings(objects, value.get(b"First").cloned(), named, pages, seen, version, depth + 1)?;
                rows.push(record([
                    ("dest", dest.as_ref().map_or(J::Null, |v| cos(v, version))),
                    ("destpageposfrom1", position.map_or(J::Null, |i| J::Number((i + 1) as f64))),
                    ("kids", J::Array(kids)), ("object", cos(&reference, version)),
                    ("open", J::Bool(count.is_none_or(|n| n >= 0.))), ("title", string(&title)),
                ]));
                node = value.get(b"Next").cloned();
            }
            Some(rows)
        }
        Some(J::Array(siblings(&mut self.objects, first, &named, &self.pages, &mut seen, version, 0)?))
    }

}
impl<'a> Objects<'a> {
    pub(super) fn named_destinations(&mut self,catalog:&Value<'a>)->Option<BTreeMap<String,Value<'a>>>{
        let mut named = BTreeMap::new();
        if let Some(names) = catalog
            .get(b"Names")
            .and_then(|v| self.resolve(v))
        {
            for (k, v) in self.tree_pairs(names.get(b"Dests"), b"Names")? {
                if let Some(k) = self.resolve(&k).and_then(|v| text(&v)) {
                    named.entry(k).or_insert(v);
                }
            }
        }
        if let Some(Value::Dict(dests)) = catalog
            .get(b"Dests")
            .and_then(|v| self.resolve(v))
        {
            for (k, v) in dests {
                named.insert(name(&k), v);
            }
        }
        Some(named)
    }
    fn destination(&mut self,raw:Option<&Value<'a>>,named:&BTreeMap<String,Value<'a>>)->Option<Value<'a>>{
        let mut dest=self.resolve(raw?);
            if let Some(Value::Dict(_)) = &dest {
                let action = dest.as_ref().and_then(|v| v.get(b"S")).and_then(|v| self.resolve(v));
                if action.as_ref().and_then(Value::word).is_some_and(|v| v != b"/GoTo") { return None; }
                dest = dest
                    .as_ref()
                    .and_then(|v| v.get(b"D").or_else(|| v.get(b"Dest")))
                    .and_then(|v| self.resolve(v));
            }
            if let Some(k) = dest.as_ref().and_then(text) {
                dest = named.get(&k).and_then(|v| self.resolve(v));
                if let Some(Value::Dict(_)) = &dest {
                    dest = dest
                        .as_ref()
                        .and_then(|v| v.get(b"D"))
                        .and_then(|v| self.resolve(v));
                }
            }
        dest.filter(|value| matches!(value, Value::Array(_)))
    }
    pub(super) fn destination_index(&mut self,raw:Option<&Value<'a>>,named:&BTreeMap<String,Value<'a>>,indices:&BTreeMap<usize,usize>,count:usize)->Option<usize>{
        let Value::Array(a)=self.destination(raw, named)? else{return None};
        let first=a.first()?;
        if let Some(id)=first.reference(){indices.get(&id.0).copied()}
        else {first.number().filter(|n|*n>=0. && *n<count as f64).map(|n|n.round() as usize)}
    }
    pub(in super::super) fn outlines(&mut self, catalog:&Value<'a>, pages:&[ObjectId]) -> Option<Vec<super::Outline>> {
        let root = catalog
            .get(b"Outlines")
            .and_then(|v| self.resolve(v));
        let mut stack: Vec<_> = root
            .as_ref()
            .and_then(|v| v.get(b"First"))
            .cloned().map(|v|(v,1usize))
            .into_iter()
            .collect();
        let mut rows = Vec::new();
        if stack.is_empty() {
            return Some(rows);
        }
        let indices: BTreeMap<_, _> = pages
            .iter()
            .enumerate()
            .rev()
            .map(|(i, id)| (id.0, i))
            .collect();
        let named=self.named_destinations(catalog)?;
        let mut seen = BTreeSet::new();
        while let Some((v,level)) = stack.pop() {
            self.tokens.consume(1)?;
            if v.reference().is_some_and(|r| !seen.insert(r)) {
                continue;
            }
            let Some(dict @ Value::Dict(_)) = self.resolve(&v) else {
                continue;
            };
            stack.extend(dict.get(b"Next").cloned().map(|x|(x,level)));
            stack.extend(dict.get(b"First").cloned().map(|x|(x,level+1)));
            let Some(Value::String { bytes, .. }) =
                dict.get(b"Title").and_then(|v| self.resolve(v))
            else {
                continue;
            };
            let title = pdf_string::decode(&bytes);
            if title.is_empty() {
                continue;
            }
            let dest=dict.get(b"Dest").or_else(||dict.get(b"A"));
            let destination = self.destination(dest, &named);
            let mut page_index = self.destination_index(destination.as_ref(), &named, &indices, pages.len());
            let mut view = Vec::new();
            if let Some(Value::Array(items)) = destination {
                if items.len() > 6 { page_index = None; }
                else if page_index.is_some() {
                    for item in items.iter().skip(1) {
                        let Some(value) = self.resolve(item) else { page_index = None; break; };
                        let valid = if view.is_empty() { value.word().is_some_and(|v| v.starts_with(b"/")) }
                            else { value.number().is_some() || value.word() == Some(b"null") };
                        if !valid { page_index = None; break; }
                        self.tokens.reserve(256 + value.word().map_or(0, |v| v.len()))?;
                        view.push(value.into_owned());
                    }
                    if view.is_empty() { view.push(Value::Word(b"/Fit".as_slice().into())); }
                }
            }
            rows.push(super::Outline { title, level, page_index, view });
        }
        Some(rows)
    }
    fn json_field(&mut self, node: &Value<'a>, page: usize, form: &Value<'a>, version: u32) -> Option<J> {
        let Some(field @ Value::Dict(_)) = self.resolve(node) else { return Some(J::Null); };
        if field.get(b"Subtype").and_then(|v| self.resolve(v)).as_ref().and_then(Value::word) != Some(b"/Widget") {
            return Some(J::Null);
        }
        let mut chain = vec![field];
        let mut seen = BTreeSet::new();
        if let Some(id) = node.reference() { seen.insert(id); }
        while let Some(parent) = chain.last()?.get(b"Parent") {
            if parent.reference().is_some_and(|id| !seen.insert(id)) { break; }
            if chain.len() >= 64 { return None; }
            self.tokens.consume(1)?;
            let Some(parent @ Value::Dict(_)) = self.resolve(parent) else { break; };
            chain.push(parent);
        }
        let field_text = |value: Option<Value<'a>>| match value {
            Some(Value::String { bytes, .. }) => pdf_string::decode(&bytes),
            _ => String::new(),
        };
        let field_name = |value: Option<Value<'a>>| value.as_ref().and_then(Value::word)
            .filter(|w| w.starts_with(b"/")).map(name).unwrap_or_default();
        let mut names = Vec::new();
        for field in chain.iter().rev() {
            let part = field_text(field.get(b"T").and_then(|v| self.resolve(v)));
            if !part.is_empty() { names.push(part); }
        }
        let fullname = names.join(".");
        self.remaining_bytes = self.remaining_bytes.checked_sub(fullname.len())?;
        let mut inherited = |key: &[u8]| chain.iter().chain(std::iter::once(form))
            .find_map(|field| field.get(key).and_then(|v| self.resolve(v)).filter(|v| v.word() != Some(b"null")));
        let fieldtype = field_name(inherited(b"FT"));
        let flags = inherited(b"Ff").as_ref().and_then(Value::number).unwrap_or(0.);
        let quadding = inherited(b"Q").as_ref().and_then(Value::number).unwrap_or(0.);
        let default = inherited(b"DV").as_ref().map_or(J::Null, |v| cos(v, version));
        let value = inherited(b"V").as_ref().map_or(J::Null, |v| cos(v, version));
        let options = if fieldtype == "/Ch" { inherited(b"Opt") } else { None };
        let mut choices = Vec::new();
        if let Some(Value::Array(options)) = options {
            for option in options {
                let option = self.resolve(&option);
                let display = match option {
                    Some(Value::Array(pair)) => pair.get(1).and_then(|v| self.resolve(v)),
                    other => other,
                };
                choices.push(string(&field_text(display)));
            }
        }
        let field = &chain[0];
        let alternative = field_text(field.get(b"TU").and_then(|v| self.resolve(v)));
        let mapping = field_text(field.get(b"TM").and_then(|v| self.resolve(v)));
        let annotationflags = field.get(b"F").and_then(|v| self.resolve(v)).as_ref().and_then(Value::number).unwrap_or(0.);
        let appearance = field_name(field.get(b"AS").and_then(|v| self.resolve(v)));
        let partial = field_text(field.get(b"T").and_then(|v| self.resolve(v)));
        let button_flags = flags as i64 as i32;
        Some(record([
            ("alternativename", string(if alternative.is_empty() { &fullname } else { &alternative })),
            ("annotation", record([("annotationflags", J::Number(annotationflags)), ("appearancestate", string(&appearance)), ("object", cos(node, version))])),
            ("choices", J::Array(choices)), ("defaultvalue", default), ("fieldflags", J::Number(flags)),
            ("fieldtype", string(&fieldtype)), ("fullname", string(&fullname)),
            ("ischeckbox", J::Bool(fieldtype == "/Btn" && button_flags & (32768 | 65536) == 0)),
            ("ischoice", J::Bool(fieldtype == "/Ch")), ("isradiobutton", J::Bool(fieldtype == "/Btn" && button_flags & 32768 != 0)),
            ("istext", J::Bool(fieldtype == "/Tx")),
            ("mappingname", string(if mapping.is_empty() { &fullname } else { &mapping })),
            ("object", cos(node, version)), ("pageposfrom1", J::Number(page as f64)),
            ("parent", field.get(b"Parent").map_or(J::Null, |v| cos(v, version))), ("partialname", string(&partial)),
            ("quadding", J::Number(quadding)), ("value", value),
        ]))
    }

}

#[cfg(test)]
mod schema_tests {
    use super::*;

    #[test]
    fn qpdf_json_valid_object_graph_matches_native() {
        use crate::vfs::fuse_runtime as fuse_io;
        let fixture = json::parse(include_bytes!("../../tests/fixtures/json-object-graph.json"), json::Limits::default()).unwrap();
        let text = |v: &J| { let J::String(s) = v else { panic!() }; String::from_utf16_lossy(s) };
        let J::Object(inputs) = fixture.get("inputs").unwrap() else { panic!() };
        let J::Array(reports) = fixture.get("reports").unwrap() else { panic!() };
        let (mut shell, _) = crate::Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        for (name, value) in inputs {
            let bytes = crate::commands::archive::base64_decode(&text(value)).unwrap();
            let path = format!("/{}", String::from_utf16_lossy(name));
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(shell.fs().as_ref(), path.as_bytes(), &bytes, &Default::default())).unwrap();
        }
        for report in reports {
            let script = text(report.get("script").unwrap());
            let got = shell.exec(&script).unwrap();
            let J::Number(status) = report.get("status").unwrap() else { panic!() };
            assert_eq!((got.exit_code, got.stderr), (*status as i32, text(report.get("stderr").unwrap())), "{script}");
            assert_eq!(crate::vfs::stream_string_to_bytes(&got.stdout), crate::commands::archive::base64_decode(&text(report.get("stdout").unwrap())).unwrap(), "{script}");
            let J::Object(files) = report.get("files").unwrap() else { panic!() };
            for (name, value) in files {
                let path = format!("/{}", String::from_utf16_lossy(name));
                let actual = fuse_io::run_fuse_future(fuse_io::read_fuse_file(shell.fs().as_ref(), path.as_bytes(), &Default::default())).unwrap();
                assert_eq!(actual, crate::commands::archive::base64_decode(&text(value)).unwrap(), "{script}: {path}");
            }
        }
    }

    fn canonical(value: J) -> J {
        match value {
            J::Object(mut entries) => {
                entries.sort_by(|a, b| a.0.cmp(&b.0));
                J::Object(entries.into_iter().map(|(k, v)| (k, canonical(v))).collect())
            }
            J::Array(values) => J::Array(values.into_iter().map(canonical).collect()),
            value => value,
        }
    }

    #[test]
    fn qpdf_json_raw_bytes_do_not_alias_private_use_text() {
        let bytes = b"\xee\x82\x80\xff\\\"\n";
        let value = J::String(pdf_string::raw_json_units(bytes));
        let mut output = Vec::new();
        let expected = b"\"\xee\x82\x80\xff\\\\\\\"\\n\"";
        pretty(&value, 0, &mut output, expected.len()).unwrap();
        assert_eq!(output, expected);
        assert!(pretty(&value, 0, &mut Vec::new(), expected.len() - 1).is_err());
    }

    #[test]
    fn native_qpdf_json_string_bytes() {
        let fixture = json::parse(include_bytes!("../../tests/fixtures/json-string-metadata.json"), json::Limits::default()).unwrap();
        let case = fixture.get("cases").unwrap().get("strings").unwrap();
        let J::String(pdf) = case.get("pdf").unwrap() else { panic!() };
        let bytes = crate::commands::archive::base64_decode(&String::from_utf16_lossy(pdf)).unwrap();
        let J::Object(reports) = case.get("reports").unwrap() else { panic!() };
        for (flags, report) in reports {
            let version = if String::from_utf16_lossy(flags).contains("--json=1") { 1 } else { 2 };
            let J::String(encoded) = report.get("stdout").unwrap() else { panic!() };
            let expected = crate::commands::archive::base64_decode(&String::from_utf16_lossy(encoded)).unwrap();
            let mut source = PageSource::open(&bytes, "", true, None, &Default::default(), None).unwrap();
            let keys = vec![if version == 1 { "objects".into() } else { "qpdf".into() }];
            let (actual, _, warnings) = source.qpdf_json(version, None, &keys, &[Some((4, 0))], ("none", "generalized"), ("", "", None), 65536).unwrap();
            assert!(warnings.is_empty());
            assert_eq!(actual, expected, "JSON version {version}");
        }
    }

    #[test]
    fn qpdf_json_budget_exhaustion_does_not_erase_valid_references() {
        let bytes = include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/compressed-pages.pdf");
        for token_limit in [true, false] {
            let mut source = PageSource::qpdf_inspection(bytes, "", None, &Default::default()).unwrap();
            if token_limit { source.objects.tokens = Tokens::new(0); }
            else { source.objects.remaining_bytes = 0; }
            let mut value = Value::Dict(vec![(b"Valid".as_slice().into(), Value::Ref((3, 0)))]);
            assert!(source.objects.normalize_json_value(&mut value).is_none());
            assert!(value.get(b"Valid").is_some(), "valid reference lost with token_limit={token_limit}");
        }
    }

    #[test]
    fn native_qpdf_json_name_bytes_and_order() {
        let value = super::super::super::Cursor(b"<< /A#ff /A#ff /A! 1 /A#20 2 >>").value(0, &mut Tokens::new(100), true).unwrap();
        assert_eq!(json::stringify(&cos(&value, 1)), r#"{"/A#20":2,"/A!":1,"/A#ff":"/A#ff"}"#);
        assert_eq!(json::stringify(&cos(&value, 2)), r#"{"/A ":2,"/A!":1,"n:/A#ff":"n:/A#ff"}"#);
    }

    #[test]
    fn native_qpdf_json_preserves_an_unsupported_filter_chain() {
        // qpdf 12.4.2 keeps the entire Flate/DCT chain at generalized level.
        let bytes = crate::commands::archive::base64_decode("JVBERi0xLjcKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9Db3VudCAwIC9LaWRzIFtdID4+CmVuZG9iagozIDAgb2JqCjw8IC9GaWx0ZXIgWy9GbGF0ZURlY29kZSAvRENURGVjb2RlXSAvTGVuZ3RoIDE2ID4+CnN0cmVhbQp4nEtLzE7NKkhNBwAOgwM+CmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDQKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExMCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9Sb290IDEgMCBSIC9TaXplIDQgPj4Kc3RhcnR4cmVmCjIxMAolJUVPRgo=").unwrap();
        let mut source = PageSource::qpdf_inspection(&bytes, "", None, &Default::default()).unwrap();
        let (report, files, warnings) = source.qpdf_json(2, None, &["qpdf".into()], &[Some((3, 0))], ("inline", "generalized"), ("", "", None), 65536).unwrap();
        assert!(files.is_empty() && warnings.is_empty());
        let report = json::parse(&report, json::Limits::default()).unwrap();
        let J::Array(qpdf) = report.get("qpdf").unwrap() else { panic!() };
        assert_eq!(json::stringify(qpdf[1].get("obj:3 0 R").unwrap()), r#"{"stream":{"data":"eJxLS8xOzSpITQcADoMDPg==","dict":{"/Filter":["/FlateDecode","/DCTDecode"]}}}"#);
    }

    #[test]
    fn native_qpdf_json_section_schemas() {
        for (oracle, bytes) in [
            (include_bytes!("../../../pdf-ast/src/fixtures/qpdf-json-sections.json").as_slice(), &include_bytes!("../../../pdf-ast/src/fixtures/qpdf-prefixed-table.pdf")[14..]),
            (include_bytes!("../../../pdf-ast/src/fixtures/qpdf-json-pages.json").as_slice(), include_bytes!("../../../pdf-ast/src/fixtures/qpdf-json-pages.pdf").as_slice()),
        ] {
        let J::Array(cases) = json::parse(oracle, json::Limits::default()).unwrap() else { panic!() };
        for case in cases {
            let J::Number(version) = case.get("version").unwrap() else { panic!() };
            let J::Array(keys) = case.get("keys").unwrap() else { panic!() };
            let keys: Vec<String> = keys.iter().map(|v| { let J::String(s) = v else { panic!() }; String::from_utf16_lossy(s) }).collect();
            let mode = match case.get("mode") { Some(J::String(s)) => String::from_utf16_lossy(s), _ => "none".into() };
            let mut source = PageSource::open(bytes, "", false, None, &Default::default(), None).unwrap();
            let (report, files, warnings) = source.qpdf_json(*version as u32, None, &keys, &[], (&mode, "generalized"), ("", "", None), 65536).unwrap();
            assert!(files.is_empty());
            assert!(warnings.is_empty());
            let actual = json::parse(&report, json::Limits::default()).unwrap();
            assert_eq!(json::stringify(&canonical(actual)), json::stringify(&canonical(case.get("expected").unwrap().clone())), "version={version}, keys={keys:?}");
        }
         }
    }
}
