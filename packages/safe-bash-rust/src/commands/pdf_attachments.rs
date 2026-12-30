// Edit the EmbeddedFiles name tree without rebuilding pages or renumbering
// existing objects: outlines, annotations and unrelated name trees keep their refs.
use super::{
    ObjectId, Objects, Value, index,
    pdf_rewrite::{encode, set, write_stream},
    pdf_string::{decode as text, encode as string},
};
use std::collections::{BTreeMap, BTreeSet};

pub(in super::super) struct AddAttachment {
    pub path: String,
    pub key: String,
    pub filename: String,
    pub description: String,
    pub replace: bool,
}

pub(in super::super) struct CopyAttachments {
    pub path: String,
    pub prefix: String,
    pub password: String,
}

pub(in super::super) struct AttachmentMetadata<'a> {
    description: Option<Value<'a>>,
    stream: Dict<'a>,
}

pub(in super::super) const INVALID_SOURCE: &str = "invalid attachment source";

const INVALID: &str = "invalid PDF attachment tree";
const TOO_LARGE: &str = "PDF output byte limit exceeded";
use super::Dict;

fn child<'a>(
    objects: &mut Objects<'a>,
    parent: &Value<'a>,
    key: &[u8],
    next: &mut usize,
) -> Result<(Option<ObjectId>, Dict<'a>), String> {
    if let Some(child) = parent.get(key)
        && let Some(Value::Dict(entries)) = objects.resolve(child)
    {
        return Ok((child.reference(), entries));
    }
    let id = *next;
    *next = id.checked_add(1).ok_or(TOO_LARGE)?;
    Ok((Some((id, 0)), vec![]))
}

fn store_child<'a>(
    bodies: &mut BTreeMap<ObjectId, Vec<u8>>,
    id: Option<ObjectId>,
    value: Value<'a>,
) -> Result<Value<'a>, String> {
    if let Some(id) = id {
        let mut body = vec![];
        encode(&value, &mut body)?;
        bodies.insert(id, body);
        Ok(Value::Ref(id))
    } else {
        Ok(value)
    }
}

impl<'a> Objects<'a> {
    pub(super) fn attachment_details(&mut self, spec: &Value<'a>, out: &mut String) -> Option<()> {
        use std::fmt::Write;
        self.tokens.reserve(spec.allocation_bytes())?;
        let spec = self.resolve(spec)?;
        // Reserve formatting storage before creating decoded strings.
        self.tokens.reserve(spec.allocation_bytes())?;
        let mut text_field = |parent: &Value<'a>, key: &[u8]| {
            match parent.get(key).and_then(|value| self.resolve(value)) {
                Some(Value::String { bytes, .. }) => {
                    self.tokens.reserve(bytes.len().saturating_mul(8).saturating_add(64))?;
                    Some(text(&bytes))
                }
                _ => None,
            }
        };
        if let Some(description) = text_field(&spec, b"Desc").filter(|text| !text.is_empty()) {
            writeln!(out, "  description: {description}").ok()?;
        }
        let preferred = [b"UF".as_slice(), b"F", b"DOS", b"Mac", b"Unix"]
            .into_iter().find_map(|key| text_field(&spec, key)).unwrap_or_default();
        writeln!(out, "  preferred name: {preferred}\n  all names:").ok()?;
        for key in ["DOS", "F", "Mac", "UF", "Unix"] {
            if let Some(name) = text_field(&spec, key.as_bytes()) {
                writeln!(out, "    /{key} -> {name}").ok()?;
            }
        }
        writeln!(out, "  all data streams:").ok()?;
        let embedded = spec.get(b"EF").and_then(|value| self.resolve(value))?;
        for key in ["DOS", "F", "Mac", "UF", "Unix"] {
            let Some(reference) = embedded.get(key.as_bytes()) else { continue; };
            let Some(stream @ Value::Dict(_)) = self.resolve(reference) else { continue; };
            self.tokens.reserve(stream.allocation_bytes())?;
            let (number, generation) = reference.reference().unwrap_or((0, 0));
            writeln!(out, "    /{key} -> {number},{generation}").ok()?;
            let params = stream.get(b"Params").and_then(|value| self.resolve(value));
            for (key, label) in [(b"CreationDate".as_slice(), "creation date"), (b"ModDate", "modification date")] {
                let value = params.as_ref().and_then(|params| params.get(key)).and_then(|value| self.resolve(value));
                let date = match value {
                    Some(Value::String { bytes, .. }) => {
                        self.tokens.reserve(bytes.len().saturating_mul(8).saturating_add(64))?;
                        text(&bytes)
                    }
                    _ => String::new(),
                };
                writeln!(out, "      {label}: {date}").ok()?;
            }
            let subtype = stream.get(b"Subtype").and_then(|value| self.resolve(value));
            let mime = match subtype.as_ref().and_then(Value::word).and_then(|word| word.strip_prefix(b"/")) {
                Some(bytes) => {
                    self.tokens.reserve(bytes.len().saturating_mul(8).saturating_add(64))?;
                    super::pdf_string::name(bytes)
                }
                None => String::new(),
            };
            writeln!(out, "      mime type: {mime}").ok()?;
            let checksum = params.as_ref().and_then(|params| params.get(b"CheckSum")).and_then(|value| self.resolve(value));
            let checksum = match checksum {
                Some(Value::String { bytes, .. }) => {
                    self.tokens.reserve(bytes.len().saturating_mul(4).saturating_add(64))?;
                    crate::commands::archive::hex_encode(&bytes)
                }
                _ => String::new(),
            };
            writeln!(out, "      checksum: {checksum}").ok()?;
        }
        Some(())
    }

    pub(super) fn filespec(
        &mut self,
        spec: &Value<'a>,
        fallback: &[u8],
    ) -> Option<(Vec<u8>, ObjectId)> {
        let spec = self.resolve(spec)?;
        let ef = self.resolve(spec.get(b"EF")?)?;
        let stream = [b"UF".as_slice(), b"F", b"DOS", b"Mac", b"Unix"]
            .iter()
            .find_map(|k| ef.get(k))?
            .reference()?;
        let name = match spec
            .get(b"UF")
            .or_else(|| spec.get(b"F"))
            .and_then(|v| self.resolve(v))
        {
            Some(Value::String { bytes: s, .. }) => s,
            _ => fallback.to_vec(),
        };
        Some((name, stream))
    }
}

// Metadata references belong to the donor, so resolve them before writing into
// the target's object namespace. Bound cycles and charge retained copies.
fn metadata<'a>(
    objects: &mut Objects<'a>,
    value: &Value<'a>,
    depth: usize,
) -> Result<Value<'a>, String> {
    if depth > 128 {
        return Err(INVALID.into());
    }
    if let Some(memory) = &objects.tokens.memory {
        memory.reserve(value.allocation_bytes())?;
    }
    let value = objects.resolve(value).ok_or(INVALID)?;
    Ok(match value {
        Value::Ref(_) => return metadata(objects, &value, depth + 1),
        Value::Array(items) => Value::Array(
            items.iter().map(|v| metadata(objects, v, depth + 1)).collect::<Result<_, _>>()?,
        ),
        Value::Dict(entries) => Value::Dict(
            entries.into_iter().map(|(key, value)| {
                Ok((key, metadata(objects, &value, depth + 1)?))
            }).collect::<Result<_, String>>()?,
        ),
        value => value,
    })
}

impl CopyAttachments {
    pub(in super::super) fn visit<'a>(
        &self,
        bytes: &'a [u8],
        memory: super::Memory,
        mut visit: impl FnMut(String, String, AttachmentMetadata<'a>, &[u8]) -> Result<(), String>,
    ) -> Result<(), String> {
        let (mut src, trailer) = index(bytes, &self.password, false, &Default::default(), memory).map_err(|error| {
            if error == super::PASSWORD {
                format!("{}: invalid password", self.path)
            } else {
                INVALID_SOURCE.to_string()
            }
        })?;
        let catalog = src
            .resolve(trailer.get(b"Root").ok_or(INVALID)?)
            .ok_or(INVALID)?;
        let names = catalog.get(b"Names").and_then(|v| src.resolve(v));
        for (i, (key, spec)) in src
            .tree_pairs(
                names.as_ref().and_then(|d| d.get(b"EmbeddedFiles")),
                b"Names",
            )
            .ok_or(INVALID)?
            .into_iter()
            .enumerate()
        {
            let orig = match src.resolve(&key) {
                Some(Value::String { bytes: v, .. }) => v,
                _ => format!("att_{}", 2 * i).into_bytes(),
            };
            let Some((filename, id)) = src.filespec(&spec, &orig) else {
                continue;
            };
            let spec = src.resolve(&spec).ok_or(INVALID)?;
            let description = spec.get(b"Desc")
                .map(|value| metadata(&mut src, value, 0)).transpose()?;
            let stream = src.object(id).ok_or(INVALID)?.0;
            let mut fields = Vec::new();
            for key in [b"Subtype".as_slice(), b"Params"] {
                if let Some(value) = stream.get(key) {
                    fields.push((key.into(), metadata(&mut src, value, 0)?));
                }
            }
            let key = format!("{}{}", self.prefix, text(&orig));
            let data = src.decoded_stream(id).ok_or(INVALID)?;
            visit(key, text(&filename), AttachmentMetadata { description, stream: fields }, &data)?;
        }
        Ok(())
    }
}

// Keep each key with its filespec, and preserve encounter order for equal keys.
// Malformed compatibility arrays retain their original token order.
fn sorted_names<'a>(
    objects: &mut Objects<'a>,
    names: Vec<Value<'a>>,
) -> Result<Vec<Value<'a>>, String> {
    if names.len() < 4 || names.len() % 2 != 0 {
        return Ok(names);
    }
    let memory = objects.tokens.memory.clone();
    let _storage = memory
        .as_ref()
        .map(|memory| {
            memory.reserve_temporary(
                (names.len() / 2)
                    .saturating_mul(std::mem::size_of::<(Option<Vec<u8>>, [Value; 2])>())
                    .saturating_mul(3),
            )
        })
        .transpose()?;
    let mut pairs = Vec::with_capacity(names.len() / 2);
    let mut names = names.into_iter();
    while let (Some(key), Some(spec)) = (names.next(), names.next()) {
        // Direct strings are cloned by resolve; indirect strings are charged by the parser.
        if let (Some(memory), Value::String { bytes, .. }) = (&memory, &key) {
            memory.reserve(bytes.len())?;
        }
        let bytes = match objects.resolve(&key) {
            Some(Value::String { bytes, .. }) => Some(bytes),
            _ => None,
        };
        pairs.push((bytes, [key, spec]));
    }
    if pairs.iter().all(|(key, _)| key.is_some()) {
        pairs.sort_by(|a, b| a.0.cmp(&b.0));
    }
    Ok(pairs.into_iter().flat_map(|(_, pair)| pair).collect())
}

pub(super) fn edit<'a>(
    objects: &mut Objects<'a>,
    catalog: &mut Value<'a>,
    remove: &[String],
    add: &[AddAttachment],
    copies: &[CopyAttachments],
    mut read: impl FnMut(&str) -> Option<Vec<u8>>,
    limit: usize,
    mut next: usize,
) -> Result<BTreeMap<ObjectId, Vec<u8>>, String> {
    let mut changed = BTreeMap::new();
    let (names_id, names) = child(objects, catalog, b"Names", &mut next)?;
    let names = Value::Dict(names);
    let (tree_id, mut tree) = child(objects, &names, b"EmbeddedFiles", &mut next)?;
    let flatten = !add.is_empty() || !remove.is_empty();
    let mut pairs = Vec::new();
    let root_count = match tree
        .iter()
        .find(|(k, _)| k.as_ref() == b"Names")
        .and_then(|(_, v)| objects.resolve(v))
    {
        Some(Value::Array(v)) => v.len() / 2,
        _ => 0,
    };
    let mut descendant_pairs = Vec::new();
    for (i, (key, spec)) in objects
        .tree_pairs(names.get(b"EmbeddedFiles"), b"Names")
        .ok_or(INVALID)?
        .into_iter()
        .enumerate()
    {
        let resolved = match objects.resolve(&key) {
            Some(Value::String { bytes: v, .. }) => text(&v),
            _ => String::new(),
        };
        if i < root_count {
            pairs.push((resolved, key, spec));
        } else if flatten {
            descendant_pairs.push((resolved, key, spec));
        }
    }
    let memory = objects.tokens.memory.clone();
    let mut remaining = limit;
    let mut file =
        |filename: &str, metadata: AttachmentMetadata<'_>, data: &[u8]| -> Result<Value<'static>, String> {
            let AttachmentMetadata { description, stream: mut fields } = metadata;
            if let Some(memory) = &memory { memory.reserve(filename.len().saturating_mul(32).saturating_add(description.as_ref().map_or(0, Value::allocation_bytes)).saturating_add(4096))?; }
            let stream = next;
            next = next.checked_add(2).ok_or(TOO_LARGE)?;
            set(&mut fields, b"Type", Value::Word(b"/EmbeddedFile".as_slice().into()));
            if !fields.iter().any(|(key, _)| key.as_ref() == b"Params") {
                fields.push((b"Params".into(), Value::Dict(vec![
                    (b"Size".into(), Value::Word(data.len().to_string().into_bytes().into())),
                ])));
            }
            let mut body = Vec::new();
            write_stream(&mut body, Value::Dict(fields), data, None, remaining, &memory)?;
            remaining = remaining.checked_sub(body.len()).ok_or(TOO_LARGE)?;
            changed.insert((stream, 0), body);
            let spec = stream + 1;
            let name = string(filename);
            let mut dict: Dict = vec![
                (b"Type".into(), Value::Word(b"/Filespec".as_slice().into())),
                (b"F".into(), name.clone()),
                (b"UF".into(), name),
                (
                    b"EF".into(),
                    Value::Dict(vec![
                        (b"F".into(), Value::Ref((stream, 0))),
                        (b"UF".into(), Value::Ref((stream, 0))),
                    ]),
                ),
            ];
            if let Some(description) = description {
                dict.push((b"Desc".into(), description.into_owned()));
            }
            store_child(&mut changed, Some((spec, 0)), Value::Dict(dict))
        };
    let mut copied = false;
    for source in copies {
        let bytes = read(&source.path).ok_or_else(|| format!("cannot open {}", source.path))?;
        source.visit(&bytes, memory.clone(), |key, filename, metadata, data| {
            if pairs.iter().any(|(k, _, _)| k == &key) {
                return Err(format!("duplicate attachment key {key}"));
            }
            let spec = file(&filename, metadata, data)?;
            pairs.push((key.clone(), string(&key), spec));
            copied = true;
            Ok(())
        })?;
    }
    pairs.append(&mut descendant_pairs);
    for key in remove {
        let position = pairs.iter().position(|(candidate, _, _)| candidate == key)
            .ok_or_else(|| format!("attachment {key} not found"))?;
        pairs.remove(position);
    }
    for a in add {
        let data = read(&a.path).ok_or_else(|| format!("cannot open attachment {}", a.path))?;
        let pos = pairs.iter().position(|(key, _, _)| key == &a.key);
        if pos.is_some() && !a.replace {
            return Err(format!("duplicate attachment key {}", a.key));
        }
        let metadata = AttachmentMetadata {
            description: (!a.description.is_empty()).then(|| string(&a.description)),
            stream: Vec::new(),
        };
        let spec = file(&a.filename, metadata, &data)?;
        if let Some(i) = pos {
            pairs[i].2 = spec;
        } else {
            pairs.push((a.key.clone(), string(&a.key), spec));
        }
    }
    if flatten || copied {
        if flatten {
            tree.retain(|(k, _)| k.as_ref() != b"Kids");
        }
        set(
            &mut tree,
            b"Names",
            Value::Array(sorted_names(
                objects,
                pairs.into_iter().flat_map(|(_, k, s)| [k, s]).collect(),
            )?),
        );
        let Value::Dict(mut names) = names else {
            unreachable!()
        };
        set(
            &mut names,
            b"EmbeddedFiles",
            store_child(&mut changed, tree_id, Value::Dict(tree))?,
        );
        let Value::Dict(catalog) = catalog else {
            return Err(INVALID.into());
        };
        set(
            catalog,
            b"Names",
            store_child(&mut changed, names_id, Value::Dict(names))?,
        );
    }
    Ok(changed)
}

// Allocate unique document keys, retaining filespec filenames and existing references.
pub(super) fn append<'a>(
    objects: &mut Objects<'a>,
    catalog: &mut Value<'a>,
    paths: &[String],
    pin_box: Option<[f64; 4]>,
    mode: Option<bool>,
    mut read: impl FnMut(&str) -> Option<Vec<u8>>,
    changed: &mut BTreeMap<ObjectId, Vec<u8>>,
    mut next: usize,
    mut remaining: usize,
) -> Result<Vec<Value<'a>>, String> {
    let pin = pin_box.is_some();
    let mut dictionary = |node: Option<&Value<'a>>| -> Result<_, String> {
        if let Some((id, Value::Dict(d))) = node.and_then(|v| objects.lookup_value(v)) {
            return Ok((id, node.and_then(Value::reference), d));
        }
        let id = (next, 0);
        next = next.checked_add(1).ok_or(TOO_LARGE)?;
        Ok((Some(id), None, vec![]))
    };
    let (names_id, names_link, names) = if pin {
        (None, None, vec![])
    } else {
        dictionary(catalog.get(b"Names"))?
    };
    let names = Value::Dict(names);
    let (tree_id, tree_link, mut tree) = if pin {
        (None, None, vec![])
    } else {
        dictionary(names.get(b"EmbeddedFiles"))?
    };
    let Value::Dict(mut names) = names else {
        unreachable!()
    };
    let old = tree
        .iter()
        .find(|(k, _)| k.as_ref() == b"Names")
        .map(|(_, v)| v);
    let (array_id, mut pairs) = match old.and_then(|v| objects.lookup_value(v)) {
        Some((id, Value::Array(a))) => (id, a),
        _ => (None, vec![]),
    };
    if !pin && tree.iter().any(|(key, _)| key.as_ref() == b"Kids") {
        pairs = objects.tree_pairs(Some(&Value::Dict(tree.clone())), b"Names")
            .ok_or(INVALID)?.into_iter().flat_map(|(key, spec)| [key, spec]).collect();
        tree.retain(|(key, _)| key.as_ref() != b"Kids" && key.as_ref() != b"Limits");
    }
    let mut keys = BTreeSet::new();
    if !pin {
        for pair in pairs.as_chunks::<2>().0 {
            if let Some(Value::String { bytes, .. }) = objects.resolve(&pair[0]) {
                if let Some(memory) = &objects.tokens.memory { memory.reserve(bytes.len().saturating_add(64))?; }
                keys.insert(bytes);
            }
        }
    }
    let mut annots = Vec::new();
    let mut associated = Vec::new();
    for path in paths {
        let Some(data) = read(path) else { continue };
        let filename = string(path.rsplit('/').next().unwrap_or(path));
        let data = if mode == Some(false) {
            data
        } else {
            crate::commands::codecs::zlib_compress(&data)
        };
        let len = data.len();
        if len > remaining {
            return Err(TOO_LARGE.into());
        }
        let fields = match mode {
            None => format!("/Filter /FlateDecode\n/Length {len}"),
            Some(true) => format!("/Length {len}\n/Filter /FlateDecode"),
            Some(false) => format!("/Length {len}"),
        };
        let mut stream = format!("<<\n/Type /EmbeddedFile\n{fields}\n>>\nstream\n").into_bytes();
        stream.extend(data);
        stream.extend_from_slice(b"\nendstream");
        let first = next;
        next = next.checked_add(if pin { 3 } else { 2 }).ok_or(TOO_LARGE)?;
        changed.insert((first, 0), stream);
        let mut spec_fields = vec![
            (b"Type".into(), Value::Word(b"/Filespec".as_slice().into())),
            (b"F".into(), filename.clone()),
            (b"UF".into(), filename.clone()),
            (
                b"EF".into(),
                Value::Dict(vec![(b"F".into(), Value::Ref((first, 0)))]),
            ),
        ];
        if !pin {
            spec_fields.push((b"AFRelationship".into(), Value::Word(b"/Unspecified".as_slice().into())));
        }
        let spec = store_child(
            changed,
            Some((first + 1, 0)),
            Value::Dict(spec_fields),
        )?;
        if !pin {
            let basename = path.rsplit('/').next().unwrap_or(path);
            let mut key = filename.clone();
            let mut suffix = 0;
            loop {
                let Value::String { bytes, .. } = &key else { unreachable!() };
                if !keys.contains(bytes) {
                    if let Some(memory) = &objects.tokens.memory { memory.reserve(bytes.len().saturating_add(64))?; }
                    keys.insert(bytes.clone());
                    break;
                }
                suffix += 1;
                key = string(&format!("{basename}-{suffix}"));
            }
            associated.extend([key.clone(), spec.clone()]);
            pairs.extend([key, spec.clone()]);
        }
        if let Some([left, bottom, right, top]) = pin_box {
            // Fill rows inside the visible page, shrinking icons when needed so
            // even small pages retain a separate hit area for every attachment.
            let margin = 18_f64.min((right - left) / 4.).min((top - bottom) / 4.);
            let width = right - left - 2. * margin;
            let height = top - bottom - 2. * margin;
            let columns = ((width / 27.) as usize).max(1).min(paths.len());
            let rows = paths.len().div_ceil(columns);
            let size = 27_f64.min(width / columns as f64).min(height / rows as f64);
            let column = (annots.len() % columns) as f64;
            let row = (annots.len() / columns) as f64;
            let rect = [
                left + margin + column * size,
                top - margin - (row + 1.) * size,
                left + margin + (column + 1.) * size,
                top - margin - row * size,
            ];
            let value = Value::Dict(vec![
                (b"Type".into(), Value::Word(b"/Annot".as_slice().into())),
                (
                    b"Subtype".into(),
                    Value::Word(b"/FileAttachment".as_slice().into()),
                ),
                (b"Name".into(), Value::Word(b"/PushPin".as_slice().into())),
                (b"Contents".into(), filename),
                (b"FS".into(), spec),
                (
                    b"Rect".into(),
                    Value::Array(
                        rect.into_iter()
                            .map(|n| Value::Word(n.to_string().into_bytes().into()))
                            .collect(),
                    ),
                ),
            ]);
            annots.push(store_child(changed, Some((first + 2, 0)), value)?);
        }
        for (_, body) in changed.range((first, 0)..(next, 0)) {
            remaining = remaining.checked_sub(body.len()).ok_or(TOO_LARGE)?;
        }
    }
    if pin {
        return Ok(annots);
    }
    if !associated.is_empty() {
        let (id, mut previous) = match catalog.get(b"AF").and_then(|value| objects.lookup_value(value)) {
            Some((id, Value::Array(items))) => (id, items),
            _ => (None, vec![]),
        };
        previous.extend(sorted_names(objects, associated)?.into_iter().skip(1).step_by(2));
        let associated = store_child(changed, id, Value::Array(previous))?;
        let Value::Dict(root) = catalog else { return Err(INVALID.into()) };
        set(root, b"AF", associated);
    }
    let array = store_child(changed, array_id, Value::Array(sorted_names(objects, pairs)?))?;
    if array_id.is_none() {
        set(&mut tree, b"Names", array);
    }
    let tree = store_child(changed, tree_id, Value::Dict(tree))?;
    if tree_link.is_none() {
        set(&mut names, b"EmbeddedFiles", tree);
    }
    let names = store_child(changed, names_id, Value::Dict(names))?;
    let Value::Dict(root) = catalog else {
        return Err(INVALID.into());
    };
    if names_link.is_none() {
        set(root, b"Names", names);
    }
    Ok(annots)
}

#[cfg(test)]
#[path = "pdf_attachment_order_tests.rs"]
mod pdf_attachment_order_tests;
