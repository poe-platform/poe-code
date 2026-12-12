use super::{Cursor, Location, ObjectId, Objects, Value, pdf_copy::PageTree, pdf_rewrite::set};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
struct Source {
    owner: ObjectId,
    offset: usize,
}

struct Repair<'a, 'b> {
    input: &'b str,
    highest: usize,
    pages: Vec<ObjectId>,
    tree: PageTree<'a>,
    visited: BTreeSet<ObjectId>,
    warnings: String,
}

fn copy_size(value: &Value<'_>) -> Option<usize> {
    let own = std::mem::size_of::<Value<'_>>();
    match value {
        Value::Word(bytes) => own.checked_add(bytes.len()),
        Value::String { bytes, .. } => own.checked_add(bytes.len()),
        Value::Ref(_) => Some(own),
        Value::Array(values) => values.iter().try_fold(own, |size, value| size.checked_add(copy_size(value)?)),
        Value::Dict(fields) => fields.iter().try_fold(own, |size, (key, value)| size.checked_add(key.len())?.checked_add(copy_size(value)?)),
    }
}

impl<'a> Objects<'a> {
    pub(super) fn repair_catalog(&mut self, root: ObjectId) -> Option<Value<'a>> {
        let mut catalog = self.object(root)?.0;
        if self.qpdf && !catalog.get(b"Type").and_then(|kind| self.lookup_value(kind))
            .is_some_and(|(_, kind)| kind.word() == Some(b"/Catalog"))
            && let Value::Dict(fields) = &mut catalog
        {
            // Keep the logical root repair in the same object map used by
            // page repair, so every inspection path sees it without rewriting bytes.
            self.tokens = self.tokens.checked_sub(1)?;
            fields.retain(|(key, _)| key.as_ref() != b"Type");
            set(fields, b"Type", Value::Word(b"/Catalog".as_slice().into()));
            self.remaining_bytes = self.remaining_bytes.checked_sub(
                copy_size(&catalog)?.checked_add(std::mem::size_of::<(ObjectId, Value<'a>)>())?
            )?;
            self.repaired.insert(root, catalog.clone());
        }
        Some(catalog)
    }

    fn page_source(&self, owner: ObjectId) -> Option<&[u8]> {
        match self.xref.get(&owner)?.0 {
            Location::File(_) => Some(self.bytes),
            Location::Member { container, .. } => Some(self.streams.get(&container)?.bytes.as_ref()),
            Location::Missing => None,
        }
    }

    fn page_location(&self, owner: ObjectId) -> Option<Source> {
        let offset = match self.xref.get(&owner)?.0 {
            Location::File(offset) => {
                let mut cursor = Cursor(self.bytes.get(offset..)?);
                cursor.object_header()?;
                cursor.skip();
                self.bytes.len() - cursor.0.len()
            }
            Location::Member { container, ordinal } => self.streams.get(&container)?.members.get(ordinal)?.1,
            Location::Missing => return None,
        };
        Some(Source { owner, offset })
    }

    fn page_field(&mut self, source: Source, field: &[u8]) -> Option<Source> {
        let mut tokens = self.tokens;
        let result = (|| {
            let bytes = self.page_source(source.owner)?;
            let mut cursor = Cursor(bytes.get(source.offset..)?);
            if !cursor.eat(b"<<") { return None; }
            loop {
                cursor.skip();
                if cursor.eat(b">>") { return None; }
                let key = cursor.word()?;
                cursor.skip();
                if key.strip_prefix(b"/") == Some(field) {
                    return Some(Source { offset: bytes.len() - cursor.0.len(), ..source });
                }
                cursor.value(0, &mut tokens, true)?;
            }
        })();
        self.tokens = tokens;
        result
    }

    fn page_children(&mut self, source: Source) -> Option<Vec<Source>> {
        let mut tokens = self.tokens;
        let result = (|| {
            let bytes = self.page_source(source.owner)?;
            let mut cursor = Cursor(bytes.get(source.offset..)?);
            if !cursor.eat(b"[") { return None; }
            let mut children = Vec::new();
            loop {
                cursor.skip();
                if cursor.eat(b"]") { return Some(children); }
                children.push(Source { offset: bytes.len() - cursor.0.len(), ..source });
                cursor.value(0, &mut tokens, true)?;
            }
        })();
        self.tokens = tokens;
        result
    }

    fn page_warning(&mut self, state: &mut Repair<'a, '_>, source: Source, message: &str) -> Option<()> {
        // QPDF's dictionary description points just after its opening delimiter.
        let offset = source.offset.checked_add(2)?;
        let context = match self.xref.get(&source.owner)?.0 {
            Location::Member { container, .. } => format!(" object stream {container}, object {} {} at offset {offset}", source.owner.0, source.owner.1),
            _ => format!(", object {} {} at offset {offset}", source.owner.0, source.owner.1),
        };
        let line = format!("WARNING: {}{context}: {message}\n", state.input);
        self.remaining_bytes = self.remaining_bytes.checked_sub(line.len())?;
        state.warnings.push_str(&line);
        Some(())
    }

    fn repair_page_node(&mut self, node: &mut Value<'a>, source: Source, inherited: &[(Vec<u8>, Value<'a>)], depth: usize, state: &mut Repair<'a, '_>) -> Option<()> {
        if depth > 100 { return None; }
        self.tokens = self.tokens.checked_sub(1)?;
        let kind = node.get(b"Type").cloned().and_then(|value| self.resolve(&value));
        let Value::Dict(fields) = node else { return None; };
        if kind.as_ref().and_then(Value::word) != Some(b"/Pages") {
            self.page_warning(state, source, "/Type key should be /Pages but is not; overriding")?;
            set(fields, b"Type", Value::Word(b"/Pages".as_slice().into()));
        }
        for (key, value) in inherited { self.remaining_bytes = self.remaining_bytes.checked_sub(key.len().checked_add(copy_size(value)?)?)?; }
        let mut attrs = inherited.to_vec();
        for key in [b"MediaBox".as_slice(), b"Resources", b"Rotate", b"CropBox"] {
            if let Some(value) = node.get(key).cloned() {
                let resolved = self.resolve(&value);
                let valid = match key {
                    b"Resources" => matches!(resolved, Some(Value::Dict(_))),
                    b"MediaBox" => matches!(resolved, Some(Value::Array(ref values)) if values.len() == 4 && values.iter().all(|v| self.resolve(v).and_then(|v| v.number()).is_some())),
                    _ => resolved.is_some(),
                };
                if valid { attrs.retain(|(name, _)| name != key); attrs.push((key.to_vec(), value)); }
            }
        }
        let kids_value = node.get(b"Kids")?.clone();
        let mut kids = match self.resolve(&kids_value)? { Value::Array(values) => values, _ => return None };
        let kids_source = match kids_value.reference() {
            Some(id) => self.page_location(id)?,
            None => self.page_field(source, b"Kids")?,
        };
        let locations = self.page_children(kids_source)?;
        for (index, kid) in kids.iter_mut().enumerate() {
            let mut value = match self.resolve(kid)? {
                value @ Value::Dict(_) => value,
                _ => {
                    let context = kid.reference().map_or_else(String::new, |id| format!("object {} {}: ", id.0, id.1));
                    let warning = format!("WARNING: {context}Pages tree includes non-dictionary object; ignoring\n");
                    self.remaining_bytes = self.remaining_bytes.checked_sub(warning.len())?;
                    state.warnings.push_str(&warning);
                    continue;
                }
            };
            let original = kid.reference();
            let location = match original { Some(id) => self.page_location(id)?, None => *locations.get(index)? };
            let mut id = match original {
                Some(id) => id,
                None => {
                    self.page_warning(state, source, &format!("kid {index} (from 0) is direct; converting to indirect"))?;
                    state.highest = state.highest.checked_add(1)?;
                    (state.highest, 0)
                }
            };
            if !state.visited.insert(id) {
                if value.get(b"Kids").is_some() { return None; }
                self.page_warning(state, source, &format!("kid {index} (from 0) appears more than once in the pages tree; creating a new page object as a copy"))?;
                state.highest = state.highest.checked_add(1)?;
                id = (state.highest, 0);
                state.visited.insert(id);
            }
            if value.get(b"Kids").is_some() {
                self.repair_page_node(&mut value, location, &attrs, depth + 1, state)?;
                self.remaining_bytes = self.remaining_bytes.checked_sub(copy_size(&value)?)?;
                state.tree.insert(id, Some(value.clone()));
            } else {
                let has_box = attrs.iter().any(|(key, _)| key == b"MediaBox") || value.get(b"MediaBox").cloned().and_then(|v| self.resolve(&v)).is_some_and(|v| matches!(v, Value::Array(ref items) if items.len() == 4 && items.iter().all(|v| self.resolve(v).and_then(|v| v.number()).is_some())));
                let has_resources = attrs.iter().any(|(key, _)| key == b"Resources") || value.get(b"Resources").cloned().and_then(|v| self.resolve(&v)).is_some_and(|v| matches!(v, Value::Dict(_)));
                let Value::Dict(fields) = &mut value else { return None; };
                if !has_box {
                    self.page_warning(state, location, &format!("kid {index} (from 0) MediaBox is undefined; setting to letter / ANSI A"))?;
                    set(fields, b"MediaBox", Value::Array(["0", "0", "612", "792"].map(|n| Value::Word(n.as_bytes().into())).into()));
                }
                if !has_resources {
                    self.page_warning(state, location, &format!("kid {index} (from 0) Resources is missing or invalid; repairing"))?;
                    set(fields, b"Resources", Value::Dict(Vec::new()));
                }
                if value.get(b"Type").cloned().and_then(|kind| self.resolve(&kind)).as_ref().and_then(Value::word) != Some(b"/Page") {
                    self.page_warning(state, location, "/Type key should be /Page but is not; overriding")?;
                    let Value::Dict(fields) = &mut value else { return None; };
                    set(fields, b"Type", Value::Word(b"/Page".as_slice().into()));
                }
                self.remaining_bytes = self.remaining_bytes.checked_sub(copy_size(&value)?)?;
                let mut effective = value.clone();
                let Value::Dict(fields) = &mut effective else { return None; };
                for (key, attr) in &attrs {
                    if !fields.iter().any(|(name, _)| name.as_ref() == key) {
                        self.remaining_bytes = self.remaining_bytes.checked_sub(key.len().checked_add(copy_size(attr)?)?)?;
                        fields.push((key.clone().into(), attr.clone()));
                    }
                }
                state.pages.push(id);
                state.tree.insert(id, Some(effective));
            }
            self.remaining_bytes = self.remaining_bytes.checked_sub(std::mem::size_of::<Value<'a>>() * 2)?;
            self.repaired.insert(id, value);
            let order = self.xref.len();
            self.xref.entry(id).or_insert((Location::Missing, order));
            *kid = Value::Ref(id);
        }
        if let Some(id) = kids_value.reference() { self.repaired.insert(id, Value::Array(kids)); }
        else if let Value::Dict(fields) = node { set(fields, b"Kids", Value::Array(kids)); }
        Some(())
    }

    pub(super) fn repair_pages(&mut self, root: ObjectId, reserved: usize, input: &str) -> Option<(Vec<ObjectId>, PageTree<'a>, String)> {
        let mut catalog = self.object(root)?.0;
        let pages_value = catalog.get(b"Pages")?.clone();
        let mut pages = self.resolve(&pages_value)?;
        let source = match pages_value.reference() {
            Some(id) => self.page_location(id)?,
            None => self.page_field(self.page_location(root)?, b"Pages")?,
        };
        let mut state = Repair { input, highest: self.xref.keys().next_back()?.0.max(reserved), pages: Vec::new(), tree: BTreeMap::new(), visited: BTreeSet::from([root]), warnings: String::new() };
        if let Some(id) = pages_value.reference() { state.visited.insert(id); }
        self.repair_page_node(&mut pages, source, &[], 0, &mut state)?;
        if let Some(id) = pages_value.reference() {
            self.repaired.insert(id, pages.clone());
            state.tree.insert(id, Some(pages));
        } else if let Value::Dict(fields) = &mut catalog { set(fields, b"Pages", pages); }
        self.repaired.insert(root, catalog.clone());
        state.tree.insert(root, Some(catalog));
        Some((state.pages, state.tree, state.warnings))
    }
}

#[cfg(test)]
mod tests {
    use crate::commands::archive::base64_decode;
    use crate::vfs::{fuse_runtime as io, stream_string_to_bytes};
    use mcp_protocol_rust::json::{self, Value};

    fn text(value: &Value) -> String {
        let Value::String(units) = value else { panic!("expected fixture string") };
        String::from_utf16_lossy(units)
    }

    #[test]
    fn qpdf_page_tree_repairs_match_native_diagnostics() {
        let fixture = json::parse(include_bytes!("../../tests/fixtures/page-tree-repairs.json"), json::Limits::default()).unwrap();
        let Value::Object(cases) = fixture.get("cases").unwrap() else { panic!() };
        let mut failures = Vec::new();
        for (name, case) in cases {
            let name = String::from_utf16_lossy(name);
            let bytes = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
            let (mut shell, _) = crate::Shell::with_memory_fs();
            shell.exec("cd /").unwrap();
            io::run_fuse_future(io::write_fuse_file(shell.fs().as_ref(), b"/in.pdf", &bytes, &Default::default())).unwrap();
            let reports = case.get("reports").unwrap();
            for flags in ["--show-pages", "--json --json-key=pages --json-key=qpdf"] {
                let Some(expected) = reports.get(flags) else { continue; };
                let actual = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
                let Value::Number(status) = expected.get("status").unwrap() else { panic!() };
                let stderr = text(expected.get("stderr").unwrap());
                if (actual.exit_code, actual.stderr.as_str()) != (*status as i32, stderr.as_str()) {
                    failures.push(format!("{name}/{flags}: status={}, stderr={:?}; expected status={status}, stderr={stderr:?}", actual.exit_code, actual.stderr));
                }
                let expected = base64_decode(&text(expected.get("stdout").unwrap())).unwrap();
                let actual = stream_string_to_bytes(&actual.stdout);
                if actual != expected { failures.push(format!("{name}/{flags}: output={}; expected={}", String::from_utf8_lossy(&actual), String::from_utf8_lossy(&expected))); }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}

