use crate::commands::archive::pdf_reader::Tokens;
// Save a classic PDF with its object numbers intact and a flat page tree.
use super::{
    Value,
    attachments::{self, AddAttachment},
    index,
    pdf_copy::{encode_value, write_objects},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
};
const INVALID: &str = "invalid PDF object graph";
const TOO_LARGE: &str = "PDF output byte limit exceeded";
use super::Dict;
pub(super) fn set<'a>(dict: &mut Dict<'a>, key: &'static [u8], value: Value<'a>) {
    if let Some((_, old)) = dict.iter_mut().find(|(k, _)| *k == key) {
        *old = value;
    } else {
        dict.push((key.into(), value));
    }
}

pub(super) fn encode(v: &Value<'_>, out: &mut Vec<u8>) -> Result<(), String> {
    encode_value(v, out, 0, &mut |(n, g), out, _| {
        write!(out, "{n} {g} R").ok()
    })
    .ok_or_else(|| INVALID.into())
}

pub(super) fn write_stream(out:&mut Vec<u8>,mut dict:Value,bytes:&[u8],mode:Option<bool>,limit:usize,memory:&super::Memory)->Result<(),String>{
    // Keep the output and dictionary allowance until the operation finishes.
    if let Some(memory) = memory { memory.reserve(bytes.len().saturating_mul(4).saturating_add(dict.allocation_bytes()).saturating_add(1024))?; }
    let compressed;
    let mut data=bytes;
    if let Some(compress)=mode {
        let Value::Dict(ref mut fields)=dict else{return Err(INVALID.into())};
        fields.retain(|(k,_)|!matches!(k.as_ref(),b"Filter"|b"DecodeParms"));
        if compress {
            // The encoder workspace dies when compression returns.
            compressed = {
                let _scratch = memory.as_ref().map(|memory| memory.reserve_temporary(2 * 1024 * 1024)).transpose()?;
                crate::commands::codecs::zlib_compress(bytes)
            };
            data=&compressed;
            set(fields,b"Filter",Value::Word(b"/FlateDecode".as_slice().into()));
        }
    }
    dict.set_stream_length(data.len()).ok_or(INVALID)?;
    encode(&dict,out)?;
    if data.len().saturating_add(18)>limit.saturating_sub(out.len()){return Err(TOO_LARGE.into());}
    out.extend_from_slice(b"\nstream\n");
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    Ok(())
}

pub(super) fn compress_unfiltered_body(body: &[u8], limit: usize, tokens: &mut Tokens) -> Result<Option<Vec<u8>>, String> {
    let mut cursor = super::Cursor(body);
    let mut dict = cursor.value(0, tokens, true).ok_or(INVALID)?;
    cursor.skip();
    if !cursor.0.starts_with(b"stream") || dict.get(b"Filter").or_else(|| dict.get(b"F")).is_some() {
        return Ok(None);
    }
    let data = super::Objects::new(body, &Default::default()).stream(&dict, cursor).ok_or(INVALID)?;
    if let Value::Dict(fields) = &mut dict { fields.retain(|(key, _)| key.as_ref() != b"Length"); }
    let mut out = Vec::new();
    write_stream(&mut out, dict, data, Some(true), limit, &tokens.memory)?;
    Ok(Some(out))
}

fn normalize_content(data: &[u8], tokens: &mut Tokens) -> Result<Vec<u8>, String> {
    if !data.contains(&b'\r') { return Ok(data.to_vec()); }
    fn text(data: &[u8], out: &mut Vec<u8>) {
        let mut cr = false;
        for &byte in data {
            if !cr || byte != b'\n' { out.push(if byte == b'\r' { b'\n' } else { byte }); }
            cr = byte == b'\r';
        }
    }
    let mut out = Vec::with_capacity(data.len());
    let mut cursor = super::Cursor(data);
    let mut start = 0;
    loop {
        cursor.skip();
        if cursor.0.is_empty() { break; }
        let value = cursor.value(0, tokens, true).ok_or(INVALID)?;
        if value.word() == Some(b"BI") {
            let (_, image) = super::pdf_copy::pdf_content_edit::inline(&mut cursor, tokens, None)?;
            let offset = image.as_ptr() as usize - data.as_ptr() as usize;
            text(&data[start..offset], &mut out);
            out.extend_from_slice(image);
            start = offset + image.len();
        }
    }
    text(&data[start..], &mut out);
    Ok(out)
}

pub(in super::super) fn empty_pdf(limit: usize) -> Option<Vec<u8>> {
    write_objects(
        "1.7",
        &[
            b"<<\n/Type /Catalog\n/Pages 2 0 R\n>>".to_vec(),
            b"<<\n/Type /Pages\n/Count 0\n/Kids [ ]\n>>".to_vec(),
        ],
        limit,
    )
}

pub(in super::super) struct Layer<'a> {
    pub path: &'a str,
    pub overlay: bool,
    pub from: &'a str,
    pub to: &'a str,
    pub repeat: &'a str,
    pub password: Option<&'a str>,
}
#[derive(Default)]
pub(in super::super) struct PageEdits<'a> {
    pub memory: super::Memory,
    pub selections: Vec<(String, String, Option<&'a str>)>,
    pub password: &'a str,
    pub qpdf: bool,
    pub layers:Vec<Layer<'a>>,
    pub flatten_forms: bool,
    pub generate_appearances: bool,
    pub form_data: Option<&'a [u8]>,
    pub replacement_font: Option<&'a str>,
    pub stamp: Option<(&'a [u8], bool, bool)>,
    pub trailer_id: Option<&'a [u8]>,
    pub append_files: Option<&'a [String]>,
    pub attachment_page: Option<usize>,
    pub update: Option<&'a super::Updates>,
    pub compress_streams: Option<bool>,
    pub compress_unfiltered: bool,
    pub recompress_flate: Option<&'a str>,
    pub decode_level: &'a str,
    pub decrypt: bool,
    pub linearize: bool,
    pub qdf: bool,
    pub inline_images: Option<(u64,bool)>,
    pub optimize_images: bool,
    pub prune_resources: bool,
    pub flatten_rotation: bool,
    pub coalesce_contents: bool,
    pub flatten_annotations: Option<&'a str>,
    pub stale_appearance_warning: std::cell::Cell<bool>,
    pub rotations: std::collections::BTreeMap<&'a str, super::Rotation>,
    pub page_rotations: &'a [Option<super::Rotation>],
    pub split_pages: Option<usize>,
    pub info: bool,
    pub metadata: bool,
    pub structure: bool,
    pub acroform: bool,
    pub drop_xfa: bool,
    pub need_appearances: bool,
    pub page_labels: bool,
    pub label_specs: Vec<&'a str>,
    pub generate_object_streams: bool,
    pub normalize_content: bool,
    pub min_version: Option<&'a str>,
    pub force_version: Option<&'a str>,
}

fn page_labels(specs: &[&str], page_count: usize, limit: usize) -> Result<Vec<u8>, String> {
    let number = |n: f64| {
        if n.abs() >= 1e21 {
            format!("{n:e}").replace('e', "e+")
        } else {
            n.to_string()
        }
    };
    let integer = |s: &str| {
        s.parse::<i64>().map(|n| n as f64)
            .map_err(|_| format!("overflow/underflow converting {s} to 64-bit integer"))
    };
    let mut body = b"<<\n/Nums [ ".to_vec();
    let mut previous = None;
    for spec in specs {
        let syntax = "page label spec must be n:[D|a|A|r|R][/start[/prefix]]";
        let (page, label) = spec.split_once(':').ok_or(syntax)?;
        let digits = if page == "z" { "1" } else { page.strip_prefix('r').unwrap_or(page) };
        let mut parts = label.splitn(3, '/');
        let style = parts.next().unwrap();
        let second = parts.next().unwrap_or("");
        if digits.is_empty() || !digits.bytes().chain(second.bytes()).all(|b| b.is_ascii_digit())
            || !matches!(style, "" | "D" | "a" | "A" | "r" | "R") {
            return Err(syntax.into());
        }
        let page_number = integer(digits)?;
        let start = if second.is_empty() { 1. } else { integer(second)? };
        let index = if page == "z" { page_count as f64 - 1. }
            else if page.starts_with('r') { page_count as f64 - page_number }
            else { page_number - 1. };
        if previous.is_none() && index != 0. {
            return Err("the first page label specification must start with page 1".into());
        }
        if start < 1. {
            return Err("starting page number must be >= 1".into());
        }
        if previous.is_some_and(|p| index <= p) {
            return Err("page label specifications must be in order by first page".into());
        }
        previous = Some(index);
        let prefix = parts.next().unwrap_or("");
        let mut fields = Vec::new();
        if !style.is_empty() {
            set(&mut fields, b"S", Value::Word(format!("/{style}").into_bytes().into()));
        }
        if start != 1. {
            set(&mut fields, b"St", Value::Word(number(start).into_bytes().into()));
        }
        if !prefix.is_empty() {
            set(&mut fields, b"P", super::pdf_string::encode(prefix));
        }
        write!(body, "{} ", number(index)).unwrap();
        encode(&Value::Dict(fields), &mut body)?;
        body.push(b' ');
        if body.len() > limit {
            return Err(TOO_LARGE.into());
        }
    }
    body.extend_from_slice(b"]\n>>");
    Ok(body)
}

// Range validation needs page trees, never page contents. Keep it ahead of the
// full recovery inspection so fatal range errors cannot recover unrelated streams.
pub(in super::super) fn validate_page_ranges(
    bytes: &[u8],
    primary: Option<&str>,
    edits: &PageEdits<'_>,
    mut read: impl FnMut(&str) -> Option<Vec<u8>>,
    limits: &crate::budget::ShellLimits,
) -> Result<(), String> {
    let count = super::PageSource::open(bytes, edits.password, true, edits.memory.clone(), limits, None)
        .map_err(|error| format!("{}: {}", primary.unwrap_or("empty"), if error == super::PASSWORD { "invalid password" } else { error }))?
        .len();
    let mut counts = BTreeMap::new();
    let mut remaining = limits.max_input_bytes;
    if let Some(primary) = primary {
        remaining = remaining.checked_sub(bytes.len()).ok_or("input byte limit exceeded")?;
        counts.insert(primary, count);
    }
    let mut selected = 0usize;
    let mut available = limits.max_output_bytes / 20;
    for (name, range, password) in &edits.selections {
        let name = if name == "." { primary.ok_or("cannot open .")? } else { name };
        let count = match counts.entry(name) {
            std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let bytes = read(name).ok_or_else(|| format!("cannot open {name}"))?;
                remaining = remaining.checked_sub(bytes.len()).ok_or("input byte limit exceeded")?;
                if super::super::is_legacy_pdf(&bytes) { return Ok(()); }
                let source = super::PageSource::open(&bytes, password.unwrap_or(edits.password), true, edits.memory.clone(), limits, None)
                    .map_err(|error| format!("{name}: {}", if error == super::PASSWORD { "invalid password" } else { error }))?;
                *entry.insert(source.len())
            }
        };
        super::pdf_rotation::visit_range(range, Some(count), |_| {
            available = available.checked_sub(1).ok_or("invalid page selection")?;
            selected += 1;
            Ok(())
        }).map_err(|error| format!("parsing numeric range for {name}: {error}"))?;
    }
    let count = if edits.selections.is_empty() { count } else { selected };
    for layer in &edits.layers {
        let bytes = read(layer.path).ok_or_else(|| format!("cannot open {}", layer.path))?;
        let source = super::PageSource::open(&bytes, layer.password.unwrap_or(edits.password), false, edits.memory.clone(), limits, None)
            .map_err(|error| format!("{}: {}", layer.path, if error == super::PASSWORD { "invalid password" } else { error }))?;
        let mut available = limits.max_output_bytes / 8;
        let mode = if layer.overlay { "overlay" } else { "underlay" };
        for (range, count, context) in [
            (layer.from, source.len(), format!("{mode} file {}", layer.path)),
            (layer.to, count, format!("{mode} \"to\" pages")),
            (layer.repeat, source.len(), format!("{mode} file {}", layer.path)),
        ] {
            super::pdf_rotation::visit_range(range, Some(count), |_| {
                available = available.checked_sub(1).ok_or("invalid layer page range")?;
                Ok(())
            }).map_err(|error| format!("parsing numeric range for {context}: {error}"))?;
        }
    }
    Ok(())
}

pub(in super::super) fn rewrite(
    bytes: &[u8],
    edits: &PageEdits,
    remove: &[String],
    add: &[AddAttachment],
    copies: &[attachments::CopyAttachments],
    mut read: impl FnMut(&str) -> Option<Vec<u8>>,
    limit: usize,
    limits: &crate::ShellLimits,
) -> Result<Vec<u8>, String> {
    let (mut objects, mut trailer) = index(bytes,edits.password,edits.qpdf, limits, edits.memory.clone())?;
    objects.tokens.reserve(bytes.len().saturating_mul(4).saturating_add(4096)).ok_or(super::WORKING_MEMORY_LIMIT)?;
    let result = (|| {
    objects.preserve_hex = !edits.selections.is_empty();
    let root = trailer
        .get(b"Root")
        .and_then(Value::reference)
        .ok_or(INVALID)?;
    let mut catalog = objects.repair_catalog(root).ok_or(INVALID)?;
    let original_version = super::effective_version(bytes, &catalog).ok_or(INVALID)?;
    if edits.force_version.is_some() && let Value::Dict(fields) = &mut catalog {
        fields.retain(|(key, _)| key.as_ref() != b"Version");
    }
    objects.require_page_tree(root, &catalog)?;
    let mut first_new = objects.xref.keys().next_back().ok_or(INVALID)?.0.checked_add(1).ok_or(TOO_LARGE)?;
    let mut changed=BTreeMap::new();
    let mut edited_tree =
        if edits.optimize_images || edits.linearize || edits.inline_images.is_some() || edits.prune_resources || edits.flatten_annotations.is_some() || edits.flatten_rotation || edits.coalesce_contents || !edits.layers.is_empty() || !edits.label_specs.is_empty() || edits.generate_appearances {
            let (pages, tree) = objects.page_tree(root, &catalog, 0).ok_or(INVALID)?;
            if let Some(highest) = pages.iter().max() {
                first_new = first_new.max(highest.0.checked_add(1).ok_or(TOO_LARGE)?);
            }
            Some((pages, tree))
        } else {
            None
        };
    if let Some((pages, tree)) = &mut edited_tree
        && (edits.inline_images.is_some() || edits.prune_resources || edits.flatten_annotations.is_some() || edits.flatten_rotation || edits.coalesce_contents || !edits.layers.is_empty())
    {
        let mut state = super::pdf_copy::pdf_stamp::LayerState::default();
        let mut edit_limit = limit;
        state.counts = objects.reference_counts(pages, tree);
        let rotations = super::rotations(&edits.rotations, pages.len())?;
        if !edits.layers.is_empty() {
            for (i, r) in rotations.iter().copied().enumerate() {
                if let Some(r) = r {
                    let id = pages[i];
                    let mut page = objects.page_dict(id, tree).ok_or(INVALID)?;
                    let angle = if !r.relative { 0. } else if edits.qpdf { objects.qpdf_rotation(id)? }
                        else { super::pdf_copy::geometry(&mut objects, tree, &page).2 };
                    let Value::Dict(d) = &mut page else {
                        return Err(INVALID.into());
                    };
                    set(d, b"Rotate", r.word(angle));
                    tree.insert(id, Some(page));
                }
            }
        }
        for layer in &edits.layers {
            let bytes = read(layer.path).ok_or_else(|| format!("cannot open {}", layer.path))?;
            let mut source = super::PageSource::open(&bytes, layer.password.unwrap_or(edits.password), false, edits.memory.clone(), limits, None)
                .map_err(|error| format!("{}: {}", layer.path, if error == super::PASSWORD { "invalid password" } else { error }))?;
            let mut available = limit / 8;
            let mut list = |s: &str, count| -> Result<Vec<usize>, String> {
                let mut indices = Vec::new();
                super::pdf_rotation::visit_range(s, Some(count), |i| {
                    available = available.checked_sub(1).ok_or("invalid layer page range")?;
                    indices.push(i);
                    Ok(())
                })?;
                Ok(indices)
            };
            let mode = if layer.overlay { "overlay" } else { "underlay" };
            let source_error = |e| format!("parsing numeric range for {mode} file {}: {e}", layer.path);
            let from = list(layer.from, source.len()).map_err(source_error)?;
            let to = list(layer.to, pages.len()).map_err(|e| format!("parsing numeric range for {mode} \"to\" pages: {e}"))?;
            let repeats = if layer.repeat.is_empty() {
                None
            } else {
                Some(list(layer.repeat, source.len()).map_err(source_error)?)
            };
            if !from.is_empty() || repeats.as_ref().is_some_and(|r| !r.is_empty()) {
                let repeats = repeats.as_deref().unwrap_or(&[]);
                let count = if repeats.is_empty() { to.len().min(from.len()) } else { to.len() };
                // Underlays prepend content; visit the selected pairs backwards
                // without changing the source exhaustion or repetition mapping.
                let pairs = (0..count).map(|application| {
                    let i = if layer.overlay { application } else { count - 1 - application };
                    let source = if i < from.len() { from[i] } else { repeats[(i - from.len()) % repeats.len()] };
                    (to[i], source)
                });
                (first_new, edit_limit) = source
                    .stamp(
                        &mut objects,
                        pages,
                        tree,
                        pairs,
                        &mut state,
                        true,
                        layer.overlay,
                        first_new,
                        &mut changed,
                        edits.compress_streams,
                        edit_limit,
                    )
                    .map_err(|e| {
                        if e == TOO_LARGE {
                            e
                        } else {
                            "invalid layer source".into()
                        }
                    })?;
            }
        }
        if edits.flatten_rotation {
            objects.flatten_rotations(
                pages,
                tree,
                if edits.layers.is_empty() { &rotations } else { &[] },
                &mut changed,
                &mut first_new,
                &mut edit_limit,
                &mut state,
            )?;
        }
        if let Some(mode) = edits.flatten_annotations {
            if edits.generate_appearances {
                first_new = super::pdf_fill::apply(&mut objects, &mut catalog, pages, tree, edits, first_new, &mut changed, limit)?;
                edit_limit = changed.values().try_fold(limit, |left, body| left.checked_sub(body.len())).ok_or(TOO_LARGE)?;
            }
            if state.flatten_annotations(&mut objects, &mut catalog, pages, tree, &mut changed, &mut first_new, &mut edit_limit, mode)? {
                edits.stale_appearance_warning.set(true);
            }
        }
        if let Some((minimum,compress))=edits.inline_images {state.externalize_images(&mut objects,pages,tree,&mut changed,&mut first_new,&mut edit_limit,minimum,compress)?;}
        if edits.coalesce_contents {
            state.coalesce_contents(&mut objects, pages, tree, &mut changed, &mut first_new, &mut edit_limit, edits.compress_streams != Some(false))?;
        }
        if edits.prune_resources {state.prune_resources(&mut objects,pages,tree,&changed)?;}
        // Later layer edits can synthesize compressed content too. Apply the
        // requested stream policy before emitting their changed bodies.
        if edits.normalize_content || edits.compress_streams == Some(false) {state.normalize(&mut objects,&mut changed,&mut edit_limit)?;}
        state.finish(&mut changed, edit_limit)?;
    }
    let image_ids = if edits.optimize_images {
        let (pages, tree) = edited_tree.as_ref().ok_or(INVALID)?;
        pdf_optimize_images::images(&mut objects, pages, tree)?
    } else { BTreeSet::new() };
    let mut next_edit = first_new
        .checked_add(usize::from(edits.linearize))
        .ok_or(TOO_LARGE)?;
    if !edits.label_specs.is_empty() {
        let Value::Dict(cat) = &mut catalog else {
            return Err(INVALID.into());
        };
        set(cat, b"PageLabels", Value::Ref((next_edit, 0)));
        let count = edited_tree.as_ref().ok_or(INVALID)?.0.len();
        changed.insert((next_edit, 0), page_labels(&edits.label_specs, count, limit)?);
        next_edit = next_edit.checked_add(1).ok_or(TOO_LARGE)?;
    }
    if edits.generate_appearances && edits.flatten_annotations.is_none() && let Some((pages,tree))=&mut edited_tree {
        next_edit=super::pdf_fill::apply(&mut objects,&mut catalog,pages,tree,edits,next_edit,&mut changed,limit)?;
    }
    if !(remove.is_empty() && add.is_empty() && copies.is_empty()) {
        changed.extend(attachments::edit(&mut objects, &mut catalog, remove, add, copies, &mut read, limit, next_edit)?);
    }
    let Value::Dict(entries) = &mut catalog else {
        return Err(INVALID.into());
    };
    entries.retain(|(key, _)| !match key.as_ref() {
        b"Metadata" => edits.info || edits.metadata,
        b"StructTreeRoot" | b"MarkInfo" => edits.structure,
        b"AcroForm" => edits.acroform,
        b"PageLabels" => edits.page_labels && edits.label_specs.is_empty(),
        _ => false,
    });
    let (pages, mut tree) = if let Some(graph)=edited_tree {graph} else {objects
        .page_tree(
            root,
            &catalog,
            changed.keys().next_back().map_or(0, |id| id.0),
        )
        .ok_or(INVALID)?};
    if let Some((stamp, multi, overlay)) = edits.stamp {
        let next = tree
            .keys()
            .next_back()
            .ok_or(INVALID)?
            .0
            .checked_add(1)
            .ok_or(TOO_LARGE)?
            .max(first_new);
        let mut source = super::PageSource::open(stamp, "", false, edits.memory.clone(), limits, None)?;
        let last = source.len().saturating_sub(1);
        let mut state = super::pdf_copy::pdf_stamp::LayerState::default();
        let (_, remaining) = source.stamp(
            &mut objects,
            &pages,
            &mut tree,
            (0..pages.len()).map(|i| (i, if multi { i.min(last) } else { 0 })),
            &mut state,
            false,
            overlay,
            next,
            &mut changed,
            edits.compress_streams,
            limit,
        )?;
        state.finish(&mut changed, remaining)?;
    }
    if edits.form_data.is_some() || edits.flatten_forms{
        let next=tree.keys().next_back().ok_or(INVALID)?.0.checked_add(1).ok_or(TOO_LARGE)?.max(first_new);
        let next=changed.keys().next_back().map_or(Some(next),|r|r.0.checked_add(1).map(|id|id.max(next))).ok_or(TOO_LARGE)?;
        super::pdf_fill::apply(&mut objects,&mut catalog,&pages,&mut tree,edits,next,&mut changed,limit)?;
    }
    let pin_page=edits.attachment_page.and_then(|p| pages.get(p.min(pages.len().saturating_sub(1)))).copied();
    let mut pins=if let Some(paths)=edits.append_files {
        let next=tree.keys().next_back().ok_or(INVALID)?.0.checked_add(1).ok_or(TOO_LARGE)?.max(first_new);
        let pin_box = pin_page.map(|id| {
            let page = objects.page_dict(id, &tree).ok_or(INVALID)?;
            let mut bounds = super::pdf_copy::media_box(&mut objects, &tree, &page);
            let crop = super::pdf_copy::attribute(&mut objects, &tree, &page, b"CropBox", |objects, value| {
                let Value::Array(items) = value else { return None };
                let mut bounds = [0.; 4];
                for (i, coordinate) in bounds.iter_mut().enumerate() {
                    *coordinate = objects.resolve(items.get(i)?)?.number()?;
                }
                Some(bounds)
            });
            if let Some(crop) = crop {
                bounds = [bounds[0].max(crop[0]), bounds[1].max(crop[1]), bounds[2].min(crop[2]), bounds[3].min(crop[3])];
            }
            if !bounds.iter().all(|n| n.is_finite()) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] {
                return Err(INVALID);
            }
            Ok(bounds)
        }).transpose()?;
        attachments::append(&mut objects,&mut catalog,paths,pin_box,edits.compress_streams,read,&mut changed,next,limit)?
    } else {vec![]};
    if let Some(update)=edits.update {update.apply(&mut objects,&mut trailer,&mut catalog,&pages,&mut changed,limit)?;}
    let mut info=trailer.get(b"Info");
    let linearization_marker = edits.linearize.then_some((first_new, 0));
    if edits.linearize {
        changed.insert((first_new,0), format!("<<\n/Linearized 1\n/N {}\n>>", pages.len()).into_bytes());
    }
    let mut content_streams = BTreeSet::new();
    if edits.normalize_content {
        let mut visited = BTreeSet::new();
        let mut pending = Vec::new();
        for &id in &pages {
            if let Some(value) = objects.page_dict(id, &tree).and_then(|p| p.get(b"Contents").cloned()) {
                pending.push((value, 0usize));
            }
        }
        while let Some((value, depth)) = pending.pop() {
            if depth > 128 { return Err(INVALID.into()); }
            match value {
                Value::Ref(id) if visited.insert(id) => {
                    if let Some(body) = changed.get(&id) {
                        let mut c = super::Cursor(body);
                        let value = c.value(0, &mut objects.tokens, true).ok_or(INVALID)?;
                        c.skip();
                        if c.0.starts_with(b"stream") { content_streams.insert(id); }
                        else { pending.push((value.into_owned(), depth + 1)); }
                    } else if let Some((value, mut c)) = objects.object(id) {
                        c.skip();
                        if c.0.starts_with(b"stream") { content_streams.insert(id); }
                        else { pending.push((value, depth + 1)); }
                    }
                }
                Value::Array(items) => pending.extend(items.into_iter().map(|v| (v, depth + 1))),
                _ => (),
            }
        }
    }
    let rotations=if edits.flatten_rotation || !edits.layers.is_empty() {vec![]} else {super::rotations(&edits.rotations,pages.len())?};
    let (page_root, mut page_node, flatten_tree) = match catalog.get(b"Pages")
        .and_then(Value::reference).and_then(|id| Some((id, objects.object(id)?.0))) {
        Some((id, Value::Dict(fields))) => (id, fields, edits.split_pages.is_none()),
        _ => {
            let number = objects.xref.keys().next_back().into_iter()
                .chain(changed.keys().next_back()).chain(pages.iter().max())
                .max().ok_or(INVALID)?.0.checked_add(1).ok_or(TOO_LARGE)?;
            let id = (number, 0);
            if let Value::Dict(fields) = &mut catalog { set(fields, b"Pages", Value::Ref(id)); }
            let fields = vec![(b"Type".as_slice().into(), Value::Word(b"/Pages".as_slice().into())),
                (b"Count".as_slice().into(), Value::Word(b"0".as_slice().into()))];
            (id, fields, true)
        }
    };
    let mut remaining = limit;
    let mut store = |id, value: &Value<'_>| -> Result<(), String> {
        let body = changed.entry(id).or_default();
        body.clear();
        encode(value, body)?;
        remaining = remaining.checked_sub(body.len()).ok_or(TOO_LARGE)?;
        Ok(())
    };
    if edits.info
        && let Some(id) = info.and_then(Value::reference)
        && let Some((Value::Dict(mut entries), mut cursor)) = objects.object(id)
    {
        cursor.skip();
        if !cursor.0.starts_with(b"stream") {
            entries.retain(|(key, _)| key.as_ref() == b"ModDate");
            if entries.is_empty() {
                info = None;
            }
            store(id, &Value::Dict(entries))?;
        }
    }
    if edits.form_data.is_none() && !edits.flatten_forms && (edits.drop_xfa || edits.need_appearances)
        && let Some((owner,Value::Dict(mut form)))=catalog.get(b"AcroForm").and_then(|v|objects.lookup_value(v))
    {
        if edits.drop_xfa { form.retain(|(k,_)|k.as_ref()!=b"XFA"); }
        if edits.need_appearances { set(&mut form,b"NeedAppearances",Value::Word(b"true".as_slice().into())); }
        let form=Value::Dict(form);
        if let Some(id)=owner {store(id,&form)?;} else if let Value::Dict(root)=&mut catalog {set(root,b"AcroForm",form);}
    }
    for (i, &id) in pages.iter().enumerate() {
        let rotation = edits.page_rotations.get(i).or_else(||rotations.get(i)).copied().flatten();
        if !flatten_tree && edits.inline_images.is_none() && !edits.prune_resources && edits.flatten_annotations.is_none() && rotation.is_none() && !edits.flatten_rotation && !edits.coalesce_contents && edits.layers.is_empty() {
            continue;
        }
        let page = objects.page_dict(id, &tree).ok_or(INVALID)?;
        let inherited = |key: &[u8]| {
            let mut current = &page;
            let mut seen = BTreeSet::new();
            loop {
                if let Some(v) = current.get(key) {
                    return Some(v);
                }
                let parent = current.get(b"Parent")?.reference()?;
                if !seen.insert(parent) {
                    return None;
                }
                current = tree.get(&parent)?.as_ref()?;
            }
        };
        let Value::Dict(mut fields) = page.clone() else {
            return Err(INVALID.into());
        };
        if pin_page == Some(id) && !pins.is_empty() {
            let old=page.get(b"Annots");
            let (array_id,mut annots)=match old.and_then(|v|objects.lookup_value(v)) {
                Some((id,Value::Array(a)))=>(id,a),
                _=>(None,Vec::new()),
            };
            annots.append(&mut pins);
            let value=Value::Array(annots);
            if let Some(id)=array_id {store(id,&value)?;} else {set(&mut fields,b"Annots",value);}
        }
        if let Some(update)=edits.update {update.edit_page(i+1,&mut fields);}
        if let Some(rotation) = rotation {
            let original = if !rotation.relative { 0. } else if edits.qpdf {
                objects.qpdf_rotation(id)?
            } else {
                inherited(b"Rotate").and_then(|v| objects.resolve(v)).and_then(|v| v.number()).unwrap_or(0.)
            };
            set(&mut fields, b"Rotate", rotation.word(original));
        }
        if flatten_tree {
            if !matches!(
                page.get(b"Resources").and_then(|v| objects.resolve(v)),
                Some(Value::Dict(_))
            ) {
                let mut res = match inherited(b"Resources").and_then(|v| objects.resolve(v)) {
                    Some(Value::Dict(entries)) => entries,
                    _ => vec![],
                };
                for (_, v) in &mut res {
                    if let Some(sub @ Value::Dict(_)) = objects.resolve(v) {
                        *v = sub;
                    }
                }
                set(&mut fields, b"Resources", Value::Dict(res));
            }
            for k in [b"MediaBox".as_slice(), b"CropBox", b"Rotate"] {
                if !fields.iter().any(|(key, _)| *key == k)
                    && let Some(v) = inherited(k).and_then(|v| objects.resolve(v))
                {
                    set(&mut fields, k, v);
                }
            }
            set(&mut fields, b"Parent", Value::Ref(page_root));
        }
        store(id, &Value::Dict(fields))?;
    }
    if flatten_tree {
        let count = pages.len().to_string();
        set(
            &mut page_node,
            b"Kids",
            Value::Array(pages.into_iter().map(Value::Ref).collect()),
        );
        set(
            &mut page_node,
            b"Count",
            Value::Word(count.as_bytes().into()),
        );
        store(page_root, &Value::Dict(page_node))?;
    }
    store(root, &catalog)?;
    let mut containers = BTreeSet::new();
    let mut linearized = edits.linearize;
    let mut pending = BTreeMap::new();
    for id in objects.xref.keys().copied().collect::<Vec<_>>() {
        let (value, mut c) = objects.object(id).ok_or(INVALID)?;
        c.skip();
        if c.0.starts_with(b"stream") {
            if value.get(b"Type").and_then(Value::word) == Some(b"/ObjStm") { containers.insert(id); }
        } else if value.get(b"Linearized").is_some() {
            linearized = true;
            if edits.qpdf { pending.insert(id, 1); }
        }
    }
    let recovered = if edits.qpdf { objects.recovered_trailer.clone() } else { None };
    let trailer = recovered.as_ref().unwrap_or(&trailer);
    let info = if recovered.is_some() && (!edits.info || trailer.get(b"Info").is_none()) {
        trailer.get(b"Info")
    } else { info };
    let decrypt = edits.decrypt && objects.security.is_some();
    let application = match &trailer { Value::Dict(fields) => fields.as_slice(), _ => &[] };
    let application = application.iter().filter(|(key, _)| edits.qpdf
        && !matches!(key.as_ref(), b"Size" | b"Root" | b"Info" | b"Encrypt" | b"ID"
            | b"Prev" | b"XRefStm" | b"Type" | b"W" | b"Index" | b"Length"
            | b"Filter" | b"DecodeParms" | b"DL" | b"DocChecksum"));
    let mut reachable = BTreeSet::new();
    if edits.qpdf {
        // Traverse the edited graph, including aliases and application trailer roots.
        // A replaced attachment's old stream must not survive merely through xref.
        super::pdf_copy::count(&Value::Ref(root), &mut pending, 1);
        if let Some(value) = info { super::pdf_copy::count(value, &mut pending, 1); }
        if let Some(value) = trailer.get(b"ID").filter(|_| !decrypt) {
            super::pdf_copy::count(value, &mut pending, 1);
        }
        for (_, value) in application.clone() {
            super::pdf_copy::count(value, &mut pending, 1);
        }
        if let Some(id) = linearization_marker { pending.insert(id, 1); }
        while let Some((id, _)) = pending.pop_first() {
            if reachable.contains(&id) { continue; }
            let value = if let Some(body) = changed.get(&id) {
                super::Cursor(body).value(0, &mut objects.tokens, true).ok_or(INVALID)?
            } else if objects.xref.contains_key(&id) {
                objects.object(id).ok_or(INVALID)?.0
            } else {
                continue;
            };
            reachable.insert(id);
            super::pdf_copy::count(&value, &mut pending, 1);
        }
    }
    let retained = |id: &super::ObjectId| !containers.contains(id)
        && (!edits.qpdf || reachable.contains(id));
    let next = objects
        .xref
        .keys()
        .chain(changed.keys())
        .filter(|id| retained(id))
        .max()
        .ok_or(INVALID)?
        .0
        .checked_add(1)
        .ok_or(TOO_LARGE)?;
    let generate = !decrypt && edits.generate_object_streams && edits.split_pages.is_none()
        && edits.force_version.is_none_or(|version| version >= "1.5");
    let mut packed = (generate && !edits.normalize_content && !edits.qdf && !linearized).then(Packed::default);
    let mut version = if decrypt { "1.7" } else { original_version.as_str() };
    if generate && super::super::parse_float_prefix(version) < 1.5 { version = "1.5"; }
    if let Some(minimum) = edits.min_version { version = version.max(minimum); }
    if let Some(forced) = edits.force_version { version = forced; }
    let mut out = b"%PDF-".to_vec();
    out.extend_from_slice(version.as_bytes());
    out.extend_from_slice(b"\n%\xc2\x81\xc2\x81\xc2\x81\xc2\x81\n\n");
    if !edits.qdf && next > limit / 20 {
        return Err(TOO_LARGE.into());
    }
    let ids = objects.xref.keys().chain(changed.keys()).filter(|id| retained(id)).copied().collect::<BTreeSet<_>>();
    let mut rows = BTreeMap::new();
    for id @ (n, _) in ids {
        let start = out.len();
        rows.insert(n, (1, start, id.1));
        writeln!(out, "{n} {} obj", id.1).unwrap();
        let body_start = out.len();
        if let Some(mut body) = changed.remove(&id) {
            objects.tokens.reserve(body.len().saturating_mul(4)).ok_or(super::WORKING_MEMORY_LIMIT)?;
            if content_streams.contains(&id) {
                let mut reader = super::Objects::new(&body, limits);
                reader.remaining_bytes = objects.remaining_bytes;
                reader.tokens.memory = objects.tokens.memory.clone();
                let mut c = super::Cursor(&body);
                let mut dict = c.value(0, &mut objects.tokens, true).ok_or(INVALID)?;
                let raw = reader.stream(&dict, c).ok_or(INVALID)?;
                let data = reader.decode(&dict, raw.into());
                objects.decoded_byte_limit_exceeded |= reader.decoded_byte_limit_exceeded;
                let data = data.ok_or(INVALID)?;
                objects.remaining_bytes = reader.remaining_bytes;
                let data = normalize_content(&data, &mut objects.tokens)?;
                let mut normalized = Vec::new();
                if let Value::Dict(fields) = &mut dict { fields.retain(|(key, _)| key.as_ref() != b"Length"); }
                write_stream(&mut normalized, dict, &data, Some(false), limit.saturating_sub(out.len()), &edits.memory)?;
                body = normalized;
            } else if edits.compress_unfiltered && let Some(compressed) = compress_unfiltered_body(&body, limit.saturating_sub(out.len()), &mut objects.tokens)? {
                body = compressed;
            }
            if body.len() > limit.saturating_sub(out.len()) {
                return Err(TOO_LARGE.into());
            }
            out.extend_from_slice(&body);
        } else {
            let (mut dict, mut cursor) = objects.object(id).ok_or(INVALID)?;
            objects.tokens.reserve(dict.allocation_bytes()).ok_or(super::WORKING_MEMORY_LIMIT)?;
            if let Some(font)=edits.replacement_font
                && dict.get(b"Subtype").and_then(Value::word)==Some(b"/Type1")
                && dict.get(b"BaseFont").and_then(Value::word)==Some(b"/Helvetica")
                && let Value::Dict(d)=&mut dict{
                let mut raw=vec![b'/'];raw.extend(super::pdf_update::encode_name(font.strip_prefix('/').unwrap_or(font)));
                set(d,b"BaseFont",Value::Word(raw.into()));
            }
            cursor.skip();
            if cursor.0.starts_with(b"stream") {
                let normalize = content_streams.contains(&id);
                // QPDF classifies filters after consuming Crypt; PDFtk retains its
                // source dictionary ordering for explicit stream edits.
                let mode = if normalize { Some(false) } else { edits.compress_streams.or_else(|| (edits.compress_unfiltered && dict.get(b"Filter").is_none()).then_some(true)) };
                let original_dict = (!edits.qpdf && mode.is_some()).then(|| dict.clone());
                let mut data=objects.raw_stream(id,&mut dict,cursor).ok_or(INVALID)?;
                if image_ids.contains(&id) && pdf_optimize_images::write(&mut objects, &dict, &data, &mut out, limit)? {
                    out.extend_from_slice(b"\nendobj\n\n");
                    if out.len() > limit { return Err(TOO_LARGE.into()); }
                    continue;
                }
                let mode = if mode == Some(true) && let Some(level) = edits.recompress_flate {
                    if dict.get(b"Filter").is_none() || objects.recompressible_flate(&dict, level).ok_or(INVALID)? { mode } else { None }
                } else if edits.qpdf && (!objects.decodable_filters(&dict, edits.decode_level).ok_or(INVALID)?
                    || mode == Some(true) && objects.flate_filter(&dict).ok_or(INVALID)?) {
                    // Ordinary QPDF compression retains existing Flate bytes.
                    None
                } else { mode };
                if mode.is_some() { data=objects.decode(&dict,data).ok_or(INVALID)?; }
                if let Some(original) = original_dict { dict = original; }
                if normalize { data = normalize_content(&data, &mut objects.tokens)?.into(); }
                // QPDF moves Length after its rewritten filters; PDFtk preserves its position.
                if edits.compress_streams.is_none() && mode.is_some() && let Value::Dict(fields) = &mut dict {
                    fields.retain(|(key, _)| key.as_ref() != b"Length");
                }
                write_stream(&mut out,dict,&data,mode,limit, &edits.memory)?;
            } else if cursor.0.starts_with(b"endobj") {
                encode(&dict, &mut out)?;
            } else {
                return Err(INVALID.into());
            }
        }
        if let Some(p) = &mut packed
            && id.1 == 0
            && let Some(ordinal) = p.append(n, &out[body_start..], &mut objects.tokens, limit)?
        {
            rows.insert(n, (2, next, ordinal));
            out.truncate(start);
            continue;
        }
        out.extend_from_slice(b"\nendobj\n\n");
        if out.len() > limit {
            return Err(TOO_LARGE.into());
        }
    }
    let mut trailer_entries = format!("/Root {} {} R\n", root.0, root.1).into_bytes();
    for (key, value) in [(b"Info".as_slice(), info), (b"ID", trailer.get(b"ID").filter(|_| !decrypt))] {
        if key==b"ID" && let Some(id)=edits.trailer_id {
            trailer_entries.extend_from_slice(b"/ID ");
            trailer_entries.extend_from_slice(id);
            trailer_entries.push(b'\n');
        } else if let Some(v) = value {
            trailer_entries.push(b'/');
            trailer_entries.extend_from_slice(key);
            trailer_entries.push(b' ');
            encode(v, &mut trailer_entries)?;
            trailer_entries.push(b'\n');
        }
    }
    for (key, value) in application {
        trailer_entries.push(b'/');
        trailer_entries.extend_from_slice(key);
        trailer_entries.push(b' ');
        encode(value, &mut trailer_entries)?;
        trailer_entries.push(b'\n');
    }
    if edits.qdf && !edits.linearize {
        return pdf_qdf::finish(out, rows, &trailer_entries, limit);
    }
    if next > limit / 20 { return Err(TOO_LARGE.into()); }
    // Stream emission already retains its output capacity/reallocation allowance.
    // Only packing and the reparsing/linearization path need body-sized scratch;
    // plain xref output needs dense rows, xref text, and trailer growth instead.
    let scratch = if packed.as_ref().is_some_and(|p| p.count != 0)
        || out.windows(11).any(|w| w == b"/Linearized") {
        out.len().saturating_mul(8)
    } else {
        trailer_entries.len().saturating_mul(2).saturating_add(256)
    };
    objects.tokens.reserve(next.saturating_mul(512).saturating_add(scratch)).ok_or(super::WORKING_MEMORY_LIMIT)?;
    let mut dense_rows = vec![(0u8, 0usize, 65535usize); next];
    for (id, row) in rows { dense_rows[id] = row; }
    if let Some(p) = packed
        && p.count != 0
    {
        return p.finish(out, dense_rows, &trailer_entries, limit);
    }
    finish_classic(out, dense_rows, &trailer_entries, root.0, generate && !edits.normalize_content, limit, None)
    })();
    if edits.memory.as_ref().is_some_and(|memory| memory.failed()) { Err(super::WORKING_MEMORY_LIMIT.into()) }
    else if objects.tokens.exceeded { Err(super::TOKEN_LIMIT.into()) }
    else if objects.decoded_byte_limit_exceeded { Err(super::DECODED_BYTE_LIMIT.into()) }
    else { result }
}

#[path = "pdf_qdf.rs"]
mod pdf_qdf;
#[path = "pdf_linearize.rs"]
mod pdf_linearize;
pub(super) use pdf_linearize::finish_classic;
fn write_xref(mut out: Vec<u8>, rows: Vec<(u8,usize,usize)>, trailer_entries: &[u8], limit: usize) -> Result<Vec<u8>, String> {
    let next = rows.len();
    if next > limit.saturating_sub(out.len()) / 20 { return Err(TOO_LARGE.into()); }
    let offset = out.len();
    writeln!(out, "xref\n0 {next}").unwrap();
    for (ty, pos, generation) in rows {
        writeln!(
            out,
            "{pos:010} {generation:05} {} ",
            if ty == 0 { 'f' } else { 'n' }
        )
        .unwrap();
    }
    writeln!(out, "trailer\n<<\n/Size {next}").unwrap();
    out.extend_from_slice(trailer_entries);
    write!(out, ">>\n\nstartxref\n{offset}\n%%EOF").unwrap();
    if out.len() > limit {
        return Err(TOO_LARGE.into());
    }
    Ok(out)
}

#[derive(Default)]
struct Packed {
    header: Vec<u8>,
    bodies: Vec<u8>,
    count: usize,
}

impl Packed {
    fn append(
        &mut self,
        number: usize,
        body: &[u8],
        tokens: &mut Tokens,
        limit: usize,
    ) -> Result<Option<usize>, String> {
        // Only ordinary generation-zero values are eligible. Object bodies
        // here have just been serialized by this writer.
        if body.ends_with(b"\nendstream")
            || super::Cursor(body)
                .value(0, tokens, false)
                .ok_or(INVALID)?
                .get(b"Linearized")
                .is_some()
        {
            return Ok(None);
        }
        if self.count != 0 {
            self.header.push(b' ');
        }
        write!(self.header, "{number} {}", self.bodies.len()).unwrap();
        if body.len()
            >= limit
                .saturating_sub(self.header.len())
                .saturating_sub(self.bodies.len())
        {
            return Err(TOO_LARGE.into());
        }
        self.bodies.extend_from_slice(body);
        self.bodies.push(b'\n');
        self.count += 1;
        Ok(Some(self.count - 1))
    }

    fn finish(
        mut self,
        mut out: Vec<u8>,
        mut rows: Vec<(u8, usize, usize)>,
        trailer: &[u8],
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        use crate::commands::codecs::zlib_compress;
        let container = rows.len();
        self.header.push(b'\n');
        let first = self.header.len();
        self.header.append(&mut self.bodies);
        let payload = zlib_compress(&self.header);
        rows.push((1, out.len(), 0));
        write!(out,"{container} 0 obj\n<<\n/Type /ObjStm\n/N {}\n/First {first}\n/Filter /FlateDecode\n/Length {}\n>>\nstream\n",self.count,payload.len()).unwrap();
        if payload.len() > limit.saturating_sub(out.len()) {
            return Err(TOO_LARGE.into());
        }
        out.extend_from_slice(&payload);
        out.extend_from_slice(b"\nendstream\nendobj\n\n");
        let offset = out.len();
        let index = rows.len();
        rows.push((1, offset, 0));
        let size = rows.len();
        let mut binary = Vec::with_capacity(size * 7);
        for (ty, pos, generation) in rows {
            binary.push(ty);
            binary.extend_from_slice(&(pos as u32).to_be_bytes());
            binary.extend_from_slice(&(generation as u16).to_be_bytes());
        }
        let payload = zlib_compress(&binary);
        write!(
            out,
            "{index} 0 obj\n<<\n/Type /XRef\n/Size {size}\n/W [ 1 4 2 ]\n"
        )
        .unwrap();
        out.extend_from_slice(trailer);
        write!(
            out,
            "/Filter /FlateDecode\n/Length {}\n>>\nstream\n",
            payload.len()
        )
        .unwrap();
        if payload.len() > limit.saturating_sub(out.len()) {
            return Err(TOO_LARGE.into());
        }
        out.extend_from_slice(&payload);
        write!(out, "\nendstream\nendobj\n\nstartxref\n{offset}\n%%EOF").unwrap();
        if out.len() > limit {
            return Err(TOO_LARGE.into());
        }
        Ok(out)
    }
}

#[cfg(test)]
mod pruning_tests {
    use super::{AddAttachment, PageEdits, index, rewrite, write_xref};
    use std::io::Write;

    #[test]
    fn qdf_sparse_object_numbers_use_the_compact_output_budget() {
        let mut bytes = b"%PDF-1.4\n".to_vec();
        let mut rows = vec![(0, 0, 65535); 1001];
        for (id, body) in [
            (10, b"<< /Type /Catalog /Pages 20 0 R >>".as_slice()),
            (20, b"<< /Type /Pages /Count 1 /Kids [30 0 R] >>"),
            (30, b"<< /Type /Page /Parent 20 0 R /MediaBox [0 0 10 20] /Resources << >> /Contents 1000 0 R >>"),
            (1000, b"<< /Length 3 >>\nstream\nq Q\nendstream"),
        ] {
            rows[id] = (1, bytes.len(), 0);
            writeln!(bytes, "{id} 0 obj").unwrap();
            bytes.extend_from_slice(body);
            bytes.extend_from_slice(b"\nendobj\n");
        }
        let input = write_xref(bytes, rows, b"/Root 10 0 R\n", 1 << 20).unwrap();
        for split_pages in [None, Some(1)] {
            let edits = PageEdits { qpdf: true, qdf: true, split_pages, ..Default::default() };
            let expected = rewrite(&input, &edits, &[], &[], &[], |_| None, 1 << 20, &Default::default()).unwrap();
            assert!(expected.len() < 2048);
            let output = rewrite(&input, &edits, &[], &[], &[], |_| None, expected.len(), &Default::default()).unwrap();
            assert_eq!(output, expected);
            assert!(rewrite(&input, &edits, &[], &[], &[], |_| None, expected.len() - 1, &Default::default()).is_err());
            let (mut objects, _) = index(&output, "", true, &Default::default(), None).unwrap();
            assert!(objects.xref.len() < 10);
            let ids = objects.xref.keys().copied().collect::<Vec<_>>();
            let streams = ids.into_iter().filter_map(|id| objects.decoded_stream(id).map(|data| data.into_owned())).collect::<Vec<_>>();
            assert_eq!(streams, vec![b"q Q".to_vec()]);
        }
    }

    fn fixture(shared: bool, trailer_root: bool) -> Vec<u8> {
        let catalog = format!("<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(two) 5 0 R] >> >> {} >>",
            if shared { "/Shared 4 0 R" } else { "" });
        let bodies: [&[u8]; 10] = [
            catalog.as_bytes(),
            b"<< /Type /Pages /Count 1 /Kids [6 0 R] >>",
            b"<< /Title (live metadata) >>",
            b"<< /Type /EmbeddedFile /Length 3 >>\nstream\nold\nendstream",
            b"<< /Type /Filespec /F (old.bin) /EF << /F 4 0 R /UF 4 0 R >> >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>",
            b"<< /Next 8 0 R >>",
            b"<< /Previous 7 0 R /Payload 9 0 R >>",
            b"<< /Length 3 >>\nstream\napp\nendstream",
            b"<< /Length 4 >>\nstream\ndead\nendstream",
        ];
        let mut bytes = b"%PDF-1.7\n".to_vec();
        let mut rows = vec![(0, 0, 65535)];
        for (index, body) in bodies.iter().enumerate() {
            rows.push((1, bytes.len(), 0));
            writeln!(bytes, "{} 0 obj", index + 1).unwrap();
            bytes.extend_from_slice(body);
            bytes.extend_from_slice(b"\nendobj\n");
        }
        let trailer = if trailer_root {
            b"/Root 1 0 R\n/Info 3 0 R\n/ApplicationData 7 0 R\n".as_slice()
        } else {
            b"/Root 1 0 R\n/Info 3 0 R\n".as_slice()
        };
        write_xref(bytes, rows, trailer, 1 << 20).unwrap()
    }

    #[test]
    fn replacement_drops_old_filespec_and_only_unreferenced_payloads() {
        for shared in [false, true] {
            let input = fixture(shared, false);
            let output = rewrite(&input, &PageEdits { qpdf: true, ..Default::default() },
                &[], &[AddAttachment {
                    path: "replacement".into(), key: "two".into(), filename: "new.bin".into(),
                    description: String::new(), replace: true,
                }], &[], |_| Some(b"new".to_vec()), 1 << 20, &Default::default()).unwrap();
            let (mut objects, _) = index(&output, "", true, &Default::default(), None).unwrap();
            assert!(!objects.xref.contains_key(&(5, 0)));
            assert_eq!(objects.xref.contains_key(&(4, 0)), shared);
            if shared { assert_eq!(objects.decoded_stream((4, 0)).unwrap().as_ref(), b"old"); }
            assert_eq!(objects.decoded_stream((11, 0)).unwrap().as_ref(), b"new");
            for id in 7..=10 { assert!(!objects.xref.contains_key(&(id, 0))); }
            assert!(objects.xref.contains_key(&(3, 0)), "live Info must survive");
        }
    }

    #[test]
    fn qpdf_prunes_orphans_but_preserves_trailer_cycles_and_pdftk_objects() {
        for qpdf in [false, true] {
            for trailer_root in [false, true] {
                let input = fixture(false, trailer_root);
                let output = rewrite(&input, &PageEdits { qpdf, ..Default::default() },
                    &[], &[], &[], |_| None, 1 << 20, &Default::default()).unwrap();
                let (mut objects, _) = index(&output, "", true, &Default::default(), None).unwrap();
                assert_eq!(objects.xref.contains_key(&(10, 0)), !qpdf);
                for id in 7..=9 { assert_eq!(objects.xref.contains_key(&(id, 0)), !qpdf || trailer_root); }
                if !qpdf || trailer_root { assert_eq!(objects.decoded_stream((9, 0)).unwrap().as_ref(), b"app"); }
                assert_eq!(objects.decoded_stream((4, 0)).unwrap().as_ref(), b"old");
                assert!(objects.xref.contains_key(&(3, 0)));
            }
        }
    }

    #[test]
    fn qpdf_pruning_retains_the_linearization_marker() {
        let input = fixture(false, false);
        let output = rewrite(&input, &PageEdits { qpdf: true, linearize: true, ..Default::default() },
            &[], &[], &[], |_| None, 1 << 20, &Default::default()).unwrap();
        assert!(output.windows(b"/Linearized 1".len()).any(|bytes| bytes == b"/Linearized 1"));
    }

    #[test]
    fn application_trailer_payload_survives_two_rewrites_in_each_format() {
        for (qdf, linearize, generate_object_streams) in [
            (false, false, false), (true, false, false),
            (false, true, false), (false, false, true),
        ] {
            let edits = PageEdits { qpdf: true, qdf, linearize, generate_object_streams, ..Default::default() };
            let mut bytes = fixture(false, true);
            for _ in 0..2 {
                bytes = rewrite(&bytes, &edits, &[], &[], &[], |_| None, 1 << 20, &Default::default()).unwrap();
                let (mut objects, trailer) = index(&bytes, "", true, &Default::default(), None).unwrap();
                let root = trailer.get(b"ApplicationData").unwrap();
                let first = objects.resolve(root).unwrap();
                let second = objects.resolve(first.get(b"Next").unwrap()).unwrap();
                assert_eq!(second.get(b"Previous").and_then(super::Value::reference), root.reference());
                let payload = second.get(b"Payload").and_then(super::Value::reference).unwrap();
                assert_eq!(objects.decoded_stream(payload).unwrap().as_ref(), b"app");
            }
        }
    }
}

#[path = "pdf_optimize_images.rs"]
mod pdf_optimize_images;
