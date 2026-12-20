// qpdf's human-readable inspection format is distinct from PDF serialization.
use super::{ObjectId, Objects, PageSource, Value};
use std::{collections::BTreeSet, fmt::Write};

#[path = "pdf_linearization_report.rs"]
mod linearization_report;

fn name(mut bytes: &[u8], out: &mut String) {
    out.push('/');
    while let Some((&byte, tail)) = bytes.split_first() {
        bytes = tail;
        let byte = if byte == b'#' {
            if bytes.len() < 2 || !bytes[..2].iter().all(u8::is_ascii_hexdigit) {
                out.push('#');
                continue;
            }
            let decoded = u8::from_str_radix(std::str::from_utf8(&bytes[..2]).unwrap(), 16).unwrap();
            bytes = &bytes[2..];
            decoded
        } else { byte };
        if !(33..=126).contains(&byte) || b"#%()/<>[]{}".contains(&byte) {
            write!(out, "#{byte:02x}").unwrap();
        } else {
            out.push(char::from(byte));
        }
    }
}

pub(super) fn display(value: &Value<'_>, out: &mut String) {
    match value {
        Value::Ref((n, g)) => write!(out, "{n} {g} R").unwrap(),
        Value::Word(w) if w.starts_with(b"/") => name(&w[1..], out),
        Value::Word(w) => {
            if let Some(n) = value.number() {
                if n == 0. {
                    out.push('0');
                } else {
                    write!(out, "{n}").unwrap();
                }
            } else {
                out.push_str(&String::from_utf8_lossy(w));
            }
        }
        Value::String { bytes, .. } => {
            let hex = bytes.iter().any(|b| !(32..=126).contains(b) && !matches!(b, 8 | 9 | 10 | 12 | 13));
            out.push(if hex { '<' } else { '(' });
            for &b in bytes {
                if hex { write!(out, "{b:02x}").unwrap(); }
                else {
                    match b {
                        8 => out.push_str("\\b"), 9 => out.push_str("\\t"), 10 => out.push_str("\\n"),
                        12 => out.push_str("\\f"), 13 => out.push_str("\\r"),
                        b'(' | b')' | b'\\' => { out.push('\\'); out.push(char::from(b)); }
                        _ => out.push(char::from(b)),
                    }
                }
            }
            out.push(if hex { '>' } else { ')' });
        }
        Value::Array(items) => {
            out.push('[');
            if !items.is_empty() { out.push(' '); }
            for (i, v) in items.iter().enumerate() {
                if i > 0 {
                    out.push(' ');
                }
                display(v, out);
            }
            out.push_str(" ]");
        }
        Value::Dict(items) => {
            let mut entries: Vec<_> = items.iter().map(|(k, v)| (super::super::pdf_string::name_bytes(k), k, v)).collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            out.push_str("<<");
            if !entries.is_empty() { out.push(' '); }
            for (i, (_, k, v)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(' ');
                }
                name(k, out);
                out.push(' ');
                display(v, out);
            }
            out.push_str(" >>");
        }
    }
}

impl<'a> PageSource<'a> {
    pub(in crate::commands::archive) fn encryption_description(&self) -> String {
        self.objects.security.as_ref().map_or_else(|| "File is not encrypted\n".into(), |s| s.description())
    }
    // Inspect encoded bytes, including streams unrelated to the selected pages.
    // The first linearization dictionary follows revision order, not object number.
    pub(super) fn validate_objects(&mut self) -> Option<Option<Value<'a>>> {
        let mut first = None;
        for (id, order) in self
            .objects
            .xref
            .iter()
            .map(|(id, (loc, order))| {
                (
                    *id,
                    (matches!(loc, super::super::Location::Member { .. }), *order),
                )
            })
            .collect::<Vec<_>>()
        {
            // Reconstruction can invalidate later rows in this snapshot. They
            // remain addressable as null, but are no longer physical objects.
            if matches!(self.objects.xref.get(&id)?.0, super::super::Location::Missing) && !self.objects.repaired.contains_key(&id) { continue; }
            let (node, mut cursor) = self.objects.object(id)?;
            cursor.skip();
            if cursor.0.starts_with(b"stream") {
                self.objects.stream(&node, cursor)?;
            } else if !cursor.0.starts_with(b"endobj") {
                return None;
            } else if node.get(b"Linearized").is_some()
                && first.as_ref().is_none_or(|(pos, _)| order < *pos)
            {
                first = Some((order, node));
            }
        }
        let header = self.objects.bytes[..self.objects.bytes.len().min(1024)].windows(5).position(|w| w == b"%PDF-")?;
        Some(first.map(|(_, node)| node).filter(|node| {
            node.get(b"Linearized").and_then(Value::number).is_some_and(|n| n.floor() == 1.)
                && node.get(b"L").and_then(Value::number) == Some((self.objects.bytes.len() - header) as f64)
        }))
    }

    pub(in crate::commands::archive) fn qpdf_linearization(
        &mut self, input: &str, show: bool, warnings: &mut String,
    ) -> Option<String> {
        if !super::super::is_linearized(self.objects.bytes) { return Some(format!("{input} is not linearized\n")); }
        let Some(dict) = self.validate_objects()? else { return Some(format!("{input} is not linearized\n")); };
        let before = warnings.len();
        linearization_report::check(self, input, &dict, show, warnings)?;
        if show { linearization_report::report(self, input, &dict) }
        else { Some(if warnings.len() == before { format!("{input}: no linearization errors\n") } else { String::new() }) }
    }

    pub(in crate::commands::archive) fn qpdf_content_error(&mut self) -> Option<String> {
        for (page_index, &id) in self.pages.iter().enumerate() {
            let page = self.objects.page_dict(id, &self.tree)?;
            let Some(contents) = page.get(b"Contents") else { continue; };
            let (_, value, stream) = self.objects.lookup_object(contents)?;
            if stream.is_some() { continue; }
            let Value::Array(members) = value else { continue; };
            for (index, member) in members.iter().enumerate() {
                let (_, _, stream) = self.objects.lookup_object(member)?;
                if stream.is_none() {
                    return Some(format!("ERROR: page {}: page object {} {}: item index {index} (from 0): ignoring non-stream in an array of streams\nqpdf: errors detected\n", page_index + 1, id.0, id.1));
                }
            }
        }
        Some(String::new())
    }

    pub(in crate::commands::archive) fn qpdf_summary(
        &mut self,
        input: &str,
        check: bool,
        warnings: &mut String,
    ) -> Option<String> {
        if !check {
            let pages = self.catalog.get(b"Pages").and_then(|v| self.objects.resolve(v))?;
            let count = pages.get(b"Count").and_then(|v| self.objects.resolve(v))?.number()?;
            return Some(format!("{count}\n"));
        }
        let dict = self.validate_objects()?;
        let count = self.len();
        if let Some(values) = &dict { linearization_report::check(self, input, values, false, warnings)?; }
        if check {
            let mut version = if input.is_empty() { "1.3".to_string() } else { super::super::header_version(self.objects.bytes)? };
            let mut level = Some(self.catalog.clone());
            for key in [b"Extensions".as_slice(), b"ADBE", b"ExtensionLevel"] {
                level = level.and_then(|v| v.get(key).cloned()).and_then(|v| self.objects.resolve(&v));
            }
            if let Some(level) = level.and_then(|v| v.number()).filter(|v| *v != 0.) {
                write!(version, " extension level {level}").unwrap();
            }
            let state = if dict.is_some() {
                "linearized"
            } else {
                "not linearized"
            };
            let clean = if !warnings.is_empty() || count == 0 || self.objects.recovered_trailer.is_some() || !self.objects.recovered_objects.is_empty() || !self.objects.recovered_streams.is_empty() || !self.objects.recovery_diagnostics.is_empty() { "" }
                else { "No syntax or stream encoding errors found; the file may still contain\nerrors that qpdf cannot detect\n" };
            return Some(format!(
                "checking {input}\nPDF Version: {version}\n{}File is {state}\n{clean}", self.encryption_description()
            ));
        }
        Some(format!("{count}\n"))
    }

    pub(in crate::commands::archive) fn qpdf_object(
        &mut self,
        selector: &str,
        raw: bool,
        filtered: bool,
        input: &str,
        warnings: &mut String,
    ) -> Option<(String, bool)> {
        if selector == "trailer" {
            // The merged security/catalog trailer omits xref-stream fields.
            // Inspection exposes the selected recovered or latest strict dictionary.
            let bytes = self.objects.bytes;
            let original = self.objects.recovered_trailer.clone().or_else(|| {
                super::super::last_xref(bytes).and_then(|offset| {
                    let header = bytes[..bytes.len().min(1024)].windows(5).position(|w| w == b"%PDF-")?;
                    self.objects.xref_revision(offset.checked_add(header)?, &mut |_, _| {})
                })
            });
            let mut trailer = original.unwrap_or_else(|| self.trailer.clone());
            self.objects.normalize_json_value(&mut trailer)?;
            let mut text = String::new();
            display(&trailer, &mut text);
            text.push('\n');
            return Some((text, false));
        }
        let (number, generation) = selector.split_once(',').unwrap_or((selector, "0"));
        let integer = |value: &str| crate::commands::archive::qpdf_decimal(value)
            .filter(|n| n.is_finite() && *n >= 0. && *n <= 9_007_199_254_740_991. && *n <= usize::MAX as f64)
            .map(|n| n as usize);
        let Some(number) = integer(number) else { return Some(("null\n".into(), false)); };
        if number == 0 { return Some((String::new(), false)); }
        let Some(generation) = integer(generation) else { return Some(("null\n".into(), false)); };
        let id = (number, generation);
        if !self.objects.xref.contains_key(&id) {
            if generation == 0 && let Some(Some(node)) = self.tree.get(&id) {
                let mut text = String::new();
                display(node, &mut text);
                text.push('\n');
                return Some((text, false));
            }
            return Some(("null\n".into(), false));
        }
        let (mut node, mut cursor) = self.objects.object(id)?;
        let mut warn_name = |name: &[u8], slash: usize| -> Option<()> {
            if name.iter().enumerate().any(|(at, &byte)| {
                byte == b'#' && name.get(at + 1..at + 3).is_none_or(|pair| !pair.iter().all(u8::is_ascii_hexdigit))
            }) {
                let offset = (name.as_ptr() as usize).checked_sub(self.objects.bytes.as_ptr() as usize)
                    .and_then(|offset| offset.checked_sub(slash))
                    .filter(|&offset| offset < self.objects.bytes.len());
                let position = offset.map_or_else(String::new, |offset| format!(", offset {offset}"));
                let warning = format!("WARNING: {input} (object {} {}{position}): name with stray # will not work with PDF >= 1.2\n", id.0, id.1);
                self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(warning.len())?;
                warnings.push_str(&warning);
            }
            Some(())
        };
        let mut pending = vec![(&node, None)];
        while let Some((value, key)) = pending.pop() {
            if let Some(key) = key { warn_name(key, 1)?; }
            match value {
                Value::Word(word) if word.starts_with(b"/") => warn_name(word, 0)?,
                Value::Array(items) => pending.extend(items.iter().rev().map(|value| (value, None))),
                Value::Dict(items) => pending.extend(items.iter().rev().map(|(key, value)| (value, Some(key.as_ref())))),
                _ => {}
            }
        }
        cursor.skip();
        let mut out = String::new();
        if cursor.0.starts_with(b"stream") {
            if !raw && !filtered {
                self.objects.normalize_json_value(&mut node)?;
                out.push_str("Object is stream.  Dictionary:\n");
                display(&node, &mut out);
                out.push('\n');
                return Some((out, false));
            }
            let offset = self.objects.stream_offset(cursor)?;
            let bytes = self.objects.raw_stream(id, &mut node, cursor)?;
            if filtered {
                let data = match self.objects.decode(&node, bytes) {
                    Some(data) => data,
                    None => {
                        let Some(error) = self.objects.decode_error.take() else {
                            warnings.push_str(&format!("WARNING: {input}, stream object {} {}: unable to filter stream data\n", id.0, id.1));
                            return None;
                        };
                        if error == "input stream is complete but output may still be valid" {
                            warnings.push_str(&format!("WARNING: {input} (offset {offset}): {error}\n"));
                        } else {
                            warnings.push_str(&format!("WARNING: {input} (offset {offset}): error decoding stream data for object {} {}: {error}\n", id.0, id.1));
                        }
                        return Some((String::new(), true));
                    }
                };
                return Some((crate::vfs::bytes_to_stream_string(&data), true));
            }
            if raw {
                return Some((crate::vfs::bytes_to_stream_string(&bytes), true));
            }
            out.push_str("Object is stream.  Dictionary:\n");
            display(&node, &mut out);
        } else {
            self.objects.normalize_json_value(&mut node)?;
            display(&node, &mut out);
        }
        out.push('\n');
        Some((out, false))
    }

    pub(in crate::commands::archive) fn qpdf_xref(&mut self) -> Option<String> {
        let mut out = String::new();
        let bytes = self.objects.bytes;
        let header = bytes[..bytes.len().min(1024)].windows(5).position(|w| w == b"%PDF-")?;
        for id in self.objects.xref.keys().copied().collect::<Vec<_>>() {
            match self.objects.xref[&id].0 {
                super::super::Location::Missing => (),
                super::super::Location::File(offset) => writeln!(out,
                    "{}/{}: uncompressed; offset = {}", id.0, id.1, offset.checked_sub(header)?).ok()?,
                super::super::Location::Member { .. } if self.objects.recovered_trailer.as_ref().is_some_and(|trailer| trailer.get(b"Type").and_then(Value::word) != Some(b"/XRef")) => {
                    let (node, _) = self.objects.object(id)?;
                    let kind = match &node {
                        Value::Dict(_) => "dict", Value::Array(_) => "array",
                        Value::String { .. } => "string", Value::Ref(_) => "ref",
                        Value::Word(word) if word.starts_with(b"/") => "name",
                        Value::Word(word) if matches!(word.as_ref(), b"true" | b"false") => "boolean",
                        Value::Word(word) if word.as_ref() == b"null" => "null",
                        Value::Word(_) => "number",
                    };
                    writeln!(out, "{}/{}: uncompressed; type = {kind}", id.0, id.1).ok()?;
                }
                super::super::Location::Member { container, ordinal } => writeln!(out,
                    "{}/0: compressed; stream = {container}, index = {ordinal}", id.0).ok()?,
            }
        }
        for &id in &self.pages {
            if !self.objects.xref.contains_key(&id) {
                writeln!(out, "{}/0: uncompressed; type = dict", id.0).ok()?;
            }
        }
        Some(out)
    }

    pub(in crate::commands::archive) fn qpdf_pages(&mut self, images: bool) -> Option<String> {
        let mut out = String::new();
        for (i, &id) in self.pages.iter().enumerate() {
            writeln!(out, "page {}: {} {} R", i + 1, id.0, id.1).ok()?;
            let page = self.objects.page_dict(id, &self.tree)?;
            if images {
                let image_start = out.len();
                let mut owner = &page;
                let mut parents = BTreeSet::new();
                while owner.get(b"Resources").is_none() {
                    let Some(id) = owner.get(b"Parent").and_then(Value::reference) else {
                        break;
                    };
                    if !parents.insert(id) {
                        break;
                    }
                    let Some(parent) = self.tree.get(&id).and_then(Option::as_ref) else {
                        break;
                    };
                    owner = parent;
                }
                if let Some(res) = owner.get(b"Resources") {
                    image_lines(&mut self.objects, res, &mut BTreeSet::new(), 0, &mut out)?;
                }
                if out.len() > image_start { out.insert_str(image_start, "  images:\n"); }
            }
            out.push_str("  content:\n");
            if let Some(contents) = page.get(b"Contents") {
                let items = match contents {
                    Value::Array(v) => v.as_slice(),
                    v => std::slice::from_ref(v),
                };
                for (n, g) in items.iter().filter_map(Value::reference) {
                    writeln!(out, "    {n} {g} R").ok()?;
                }
            }
        }
        Some(out)
    }
}

fn image_lines<'a>(
    objects: &mut Objects<'a>,
    resources: &Value<'a>,
    seen: &mut BTreeSet<ObjectId>,
    depth: usize,
    out: &mut String,
) -> Option<()> {
    if depth > 128 {
        return None;
    }
    let Some(Value::Dict(entries)) = objects
        .resolve(resources)?
        .get(b"XObject")
        .and_then(|v| objects.resolve(v))
    else {
        return Some(());
    };
    for (key, item) in entries {
        let reference = item.reference();
        let Some(dict) = objects.resolve(&item) else {
            continue;
        };
        match dict.get(b"Subtype").and_then(Value::word) {
            Some(b"/Image") => {
                out.push_str("    /");
                out.push_str(&super::super::pdf_string::name(&key));
                out.push_str(": ");
                if let Some((n, g)) = reference {
                    write!(out, "{n} {g} R").ok()?;
                } else {
                    out.push_str("inline");
                }
                let dimension = |k: &[u8]| dict.get(k).and_then(Value::number).unwrap_or(0.);
                writeln!(out, ", {} x {}", dimension(b"Width"), dimension(b"Height")).ok()?;
            }
            Some(b"/Form") if reference.is_none_or(|r| seen.insert(r)) => {
                if let Some(res) = dict.get(b"Resources") {
                    image_lines(objects, res, seen, depth + 1, out)?;
                }
            }
            _ => {}
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use mcp_protocol_rust::json::{self, Value as J};

    #[test]
    fn qpdf_lazy_inspections_do_not_repair_unused_objects() {
        let fixture = json::parse(include_bytes!("../../tests/fixtures/recovered-offsets.json"), json::Limits::default()).unwrap();
        let J::Object(cases) = fixture.get("cases").unwrap() else { panic!() };
        for (name, case) in cases {
            let J::String(pdf) = case.get("pdf").unwrap() else { panic!() };
            let bytes = crate::commands::archive::base64_decode(&String::from_utf16_lossy(pdf)).unwrap();
            let reports = case.get("reports").unwrap();
            for flags in ["--show-npages", "--show-xref", "--show-object=3", "--show-encryption"] {
                let Some(report) = reports.get(flags) else { continue; };
                if report.get("status") != Some(&J::Number(0.)) { continue; }
                let J::String(expected) = report.get("stdout").unwrap() else { panic!() };
                let expected = crate::commands::archive::base64_decode(&String::from_utf16_lossy(expected)).unwrap();
                let mut source = PageSource::qpdf_inspection(&bytes, "", None, &Default::default()).unwrap();
                let actual = match flags {
                    "--show-npages" => source.qpdf_summary("in.pdf", false, &mut String::new()).unwrap(),
                    "--show-xref" => source.qpdf_xref().unwrap(),
                    "--show-object=3" => source.qpdf_object("3", false, false, "in.pdf", &mut String::new()).unwrap().0,
                    _ => source.encryption_description(),
                };
                assert_eq!(actual.as_bytes(), expected, "{name:?}/{flags}");
                assert!(source.objects.recovered_trailer.is_none(), "{name:?}/{flags}");
            }
        }
    }
}
