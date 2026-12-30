#[path = "pdf_merge_optional_content.rs"]
mod pdf_merge_optional_content;
#[cfg(test)]
#[path = "pdf_optional_content_tests.rs"]
mod pdf_optional_content_tests;
use crate::commands::archive::pdf_reader::Tokens;
// Rebuild the reachable object graph so page extraction does not retain sibling pages.
use super::{ObjectId, Objects, Value, index, pdf_rewrite::set, pdf_rotation::Rotation};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;

#[path = "pdf_fonts.rs"]
mod pdf_fonts;
#[path = "pdf_json.rs"]
mod pdf_json;
#[path = "pdf_stamp.rs"]
pub(super) mod pdf_stamp;
#[path = "pdf_content_edit.rs"]
pub(super) mod pdf_content_edit;
#[path = "pdf_externalize.rs"]
mod pdf_externalize;
#[path = "pdf_prune_articles.rs"]
mod pdf_prune_articles;
#[path = "pdf_prune_structure.rs"]
mod pdf_prune_structure;
#[path = "pdf_prune_resources.rs"]
mod pdf_prune_resources;
#[path = "pdf_pdftk_structure.rs"]
mod pdf_pdftk_structure;
#[path = "pdf_duplicate_articles.rs"]
mod pdf_duplicate_articles;
#[path = "pdf_duplicate_structure.rs"]
mod pdf_duplicate_structure;
#[path = "pdf_merge_structure.rs"]
mod pdf_merge_structure;
#[cfg(test)]
#[path = "pdf_merge_structure_tests.rs"]
mod pdf_merge_structure_tests;
#[cfg(test)]
#[path = "pdf_outline_views_tests.rs"]
mod pdf_outline_views_tests;
#[path = "pdf_copy_form_defaults.rs"]
mod pdf_copy_form_defaults;
#[path = "pdf_reset_form.rs"]
mod pdf_reset_form;
#[path = "pdf_flatten_annotations.rs"]
mod pdf_flatten_annotations;
#[path = "pdf_flatten_rotation.rs"]
mod pdf_flatten_rotation;
#[path = "pdf_annots.rs"]
mod pdf_annots;
#[path = "pdf_destinations.rs"]
mod pdf_destinations;
#[path = "pdf_javascript.rs"]
mod pdf_javascript;
#[path = "pdf_structure.rs"]
mod pdf_structure;
#[path = "pdf_inspect.rs"]
mod pdf_inspect;
#[path = "pdf_text_layout.rs"]
mod pdf_text_layout;
#[path = "pdf_text_spatial.rs"]
mod pdf_text_spatial;
pub(in super::super) use pdf_text_spatial::TextOptions;
pub(super) use pdf_text_layout::widths::WIDTHS;
#[path = "pdf_cairo_pdf.rs"]
mod pdf_cairo_pdf;
pub(in super::super) use pdf_cairo_pdf::CairoPdfLayout;

#[path = "pdf_bitmap.rs"]
mod pdf_bitmap;
pub(in crate::commands::archive) use pdf_bitmap::{ImageRead, NativeImage};
#[path = "pdf_blend.rs"]
mod pdf_blend;
#[path = "pdf_raster.rs"]
mod pdf_raster;
pub(in crate::commands::archive) use pdf_raster::{RasterBackend, RasterOptions};

#[cfg(test)]
#[path = "pdf_docx_inline_tests.rs"]
mod pdf_docx_inline_tests;

type Matrix = [f64; 6];
const ID: Matrix = [1., 0., 0., 1., 0., 0.];

// Reference-bearing image dictionaries may capture page-local identities. Keep
// masks, indirect color spaces, optional content and deep values on the ordinary
// copy path, including an indirect Length before stream normalization.
fn shared_image(value: &Value<'_>) -> bool {
    fn direct(value: &Value<'_>, depth: usize) -> bool {
        if depth >= 64 { return false; }
        match value {
            Value::Ref(_) => false,
            Value::Array(items) => items.iter().all(|item| direct(item, depth + 1)),
            Value::Dict(entries) => entries.iter().all(|(_, value)| direct(value, depth + 1)),
            Value::Word(_) | Value::String { .. } => true,
        }
    }
    value.get(b"Subtype").and_then(Value::word) == Some(b"/Image") && direct(value, 0)
}

fn concat([a, b, c, d, e, f]: Matrix, n: Matrix) -> Matrix {
    [
        a * n[0] + b * n[2],
        a * n[1] + b * n[3],
        c * n[0] + d * n[2],
        c * n[1] + d * n[3],
        e * n[0] + f * n[2] + n[4],
        e * n[1] + f * n[3] + n[5],
    ]
}

pub(in super::super) struct PageSource<'a> {
    objects: Objects<'a>,
    fonts: BTreeMap<ObjectId, std::rc::Rc<pdf_text_layout::Font>>,
    pages: Vec<ObjectId>,
    tree: BTreeMap<ObjectId, Option<Value<'a>>>,
    info: Value<'a>,
    catalog: Value<'a>,
    trailer: Value<'a>,
}

struct Attachment<'a> {
    key: String,
    filename: Vec<u8>,
    filespec: Value<'a>,
    stream: ObjectId,
}

pub(super) struct Outline {
    pub title: String,
    pub level: usize,
    pub page_index: Option<usize>,
    pub view: Vec<Value<'static>>,
}

pub(super) type PageTree<'a> = BTreeMap<ObjectId, Option<Value<'a>>>;

pub(super) fn attribute<'a, 'p, T>(
    o: &mut Objects<'a>,
    tree: &'p PageTree<'a>,
    mut page: &'p Value<'a>,
    key: &[u8],
    mut get: impl FnMut(&mut Objects<'a>, Value<'a>) -> Option<T>,
) -> Option<T> {
    let mut seen = BTreeSet::new();
    loop {
        if let Some((_, v)) = page.get(key).and_then(|v| o.lookup_value(v))
            && let Some(v) = get(o, v)
        {
            return Some(v);
        }
        let parent = page.get(b"Parent")?.reference()?;
        if !seen.insert(parent) {
            return None;
        }
        page = tree.get(&parent)?.as_ref()?;
    }
}
pub(super) fn media_box<'a>(o: &mut Objects<'a>, tree: &PageTree<'a>, v: &Value<'a>) -> [f64; 4] {
    attribute(o, tree, v, b"MediaBox", |o, v| {
        let Value::Array(a) = v else {
            return None;
        };
        let mut b = [0.; 4];
        for (i, n) in b.iter_mut().enumerate() {
            *n = o.lookup_value(a.get(i)?)?.1.number()?;
        }
        Some(b)
    })
    .unwrap_or([0., 0., 612., 792.])
}

pub(super) fn geometry<'a>(
    o: &mut Objects<'a>,
    tree: &PageTree<'a>,
    v: &Value<'a>,
) -> (f64, f64, f64) {
    let b = media_box(o, tree, v);
    let rotation = attribute(o, tree, v, b"Rotate", |_, v| {
        Some(v.number().unwrap_or(0.).rem_euclid(360.))
    })
    .unwrap_or(0.);
    (
        (b[2] - b[0]).abs(),
        (b[3] - b[1]).abs(),
        if matches!(rotation, 90. | 180. | 270.) {
            rotation
        } else {
            0.
        },
    )
}
pub(super) fn count(v: &Value, counts: &mut BTreeMap<ObjectId, i64>, delta: i64) {
    match v {
        Value::Ref(id) => *counts.entry(*id).or_default() += delta,
        Value::Array(a) => {
            for i in a {
                count(i, counts, delta);
            }
        }
        Value::Dict(d) => {
            for (_, i) in d {
                count(i, counts, delta);
            }
        }
        _ => (),
    }
}
impl<'a> Objects<'a> {
    pub(super) fn reference_counts(&mut self,pages:&[ObjectId],tree:&PageTree<'a>)->BTreeMap<ObjectId,i64>{
        let mut counts = BTreeMap::new();
        for id in self.xref.keys().copied().collect::<Vec<_>>() {
            if let Some((v, _)) = self.object(id) {
                count(&v, &mut counts, 1);
            }
        }
        // An inline page is materialized as an extra indirect object before editing.
        for id in pages.iter().filter(|id| !self.xref.contains_key(id)) {
            if let Some(Some(v)) = tree.get(id) {
                count(v, &mut counts, 1);
            }
        }
        counts
    }
    fn append_page_contents(&mut self,content:Option<&Value<'a>>,bytes:&mut Vec<u8>,mut decoded:impl FnMut(ObjectId))->Option<()>{
        if let Some((owner, root, stream)) = content.and_then(|v| self.lookup_object(v)) {
            match (owner, root, stream) {
                (Some(id), mut dict, Some(c)) => {
                    decoded(id);
                    let raw = self.raw_stream(id, &mut dict, c)?;
                    bytes.extend_from_slice(&self.decode(&dict, raw)?);
                }
                (_, Value::Array(a), None) => {
                    for v in a {
                        if let Some((Some(id), mut dict, Some(c))) = self.lookup_object(&v) {
                            decoded(id);
                            let raw = self.raw_stream(id, &mut dict, c)?;
                            bytes.extend_from_slice(&self.decode(&dict, raw)?);
                            bytes.push(b'\n');
                        }
                    }
                }
                _ => (),
            }
        }
        Some(())
    }
    pub(super) fn page_dict(&mut self, id: ObjectId, tree: &PageTree<'a>) -> Option<Value<'a>> {
        match tree.get(&id)? {
            Some(inline) => Some(inline.clone()),
            None => Some(self.object(id)?.0),
        }
    }

    pub(super) fn require_page_tree(&mut self, root: ObjectId, catalog: &Value<'a>) -> Result<(), &'static str> {
        let pages = catalog.get(b"Pages").and_then(|value| self.lookup_object(value));
        if !matches!(pages, Some((_, Value::Dict(_), None))) {
            return Err(super::NO_PAGE_TREE);
        }
        if self.qpdf && self.recovered_trailer.is_some() {
            let (pages, _, _) = self.repair_pages(root, 0, "").ok_or("invalid PDF object graph")?;
            if pages.is_empty() { return Err(super::NO_RECOVERED_PAGES); }
        }
        Ok(())
    }

    pub(super) fn page_tree(
        &mut self,
        root: ObjectId,
        catalog: &Value<'a>,
        reserved: usize,
    ) -> Option<(Vec<ObjectId>, PageTree<'a>)> {
        if self.qpdf {
            let (pages, tree, _) = self.repair_pages(root, reserved, "")?;
            return Some((pages, tree));
        }
        let mut pending: Vec<_> = catalog.get(b"Pages").cloned().into_iter().collect();
        let mut tree = BTreeMap::from([(root, None)]);
        let mut pages = Vec::new();
        let mut highest = self.xref.keys().next_back()?.0.max(reserved);
        while let Some(kid) = pending.pop() {
            let reference = kid.reference();
            if let Some(id) = reference {
                let std::collections::btree_map::Entry::Vacant(entry) = tree.entry(id) else {
                    continue;
                };
                entry.insert(None);
            }
            let node = match reference {
                Some(id) => match self.object(id) {
                    Some((v, _)) => v,
                    None => continue,
                },
                None => kid,
            };
            let kind = node.get(b"Type").and_then(|v| self.resolve(v));
            let kind = kind.as_ref().and_then(Value::word);
            let kids = node.get(b"Kids").and_then(|v| self.resolve(v));
            if kind == Some(b"/Pages") || matches!(kids, Some(Value::Array(_))) {
                if let Some(Value::Array(kids)) = kids {
                    pending.extend(kids.into_iter().rev());
                }
                let Some(id) = reference else {
                    continue;
                };
                // Keep inheritable attributes, but never rescan a parent's Kids array per page.
                let Value::Dict(mut fields) = node else {
                    return None;
                };
                fields.retain(|(key, _)| {
                    matches!(
                        key.as_ref(),
                        b"Parent"
                            | b"MediaBox"
                            | b"Resources"
                            | b"Rotate"
                            | b"CropBox"
                            | b"BleedBox"
                            | b"TrimBox"
                            | b"ArtBox"
                    )
                });
                tree.insert(id, Some(Value::Dict(fields)));
            } else if kind == Some(b"/Page")
                || node.get(b"MediaBox").is_some()
                || node.get(b"Contents").is_some()
            {
                let id = match reference {
                    Some(id) => id,
                    None => {
                        highest = highest.checked_add(1)?;
                        tree.insert((highest, 0), Some(node));
                        (highest, 0)
                    }
                };
                pages.push(id);
            }
        }
        Some((pages, tree))
    }
}

impl<'a> PageSource<'a> {
    pub(in super::super) fn qpdf_inspection(bytes: &'a [u8], password: &str, memory: super::Memory, limits: &crate::ShellLimits) -> Result<Self, &'static str> {
        let (mut objects, trailer) = index(bytes, password, true, limits, memory)?;
        let root = trailer.get(b"Root").and_then(Value::reference).ok_or_else(|| objects.resource_error().unwrap_or(super::NO_ROOT))?;
        let catalog = objects.repair_catalog(root).ok_or_else(|| objects.resource_error().unwrap_or(super::NO_ROOT))?;
        objects.require_page_tree(root, &catalog).map_err(|error| objects.resource_error().unwrap_or(error))?;
        if let Some(error) = objects.resource_error() { return Err(error); }
        Ok(Self {
            objects,
            fonts: BTreeMap::new(),
            pages: Vec::new(),
            tree: BTreeMap::new(),
            info: Value::Dict(Vec::new()),
            catalog,
            trailer,
        })
    }

    pub(in super::super) fn open(bytes: &'a [u8], password: &str, qpdf: bool, memory: super::Memory, limits: &crate::ShellLimits, flate_recovery: Option<&'a super::FlateRecovery<'a>>) -> Result<Self, &'static str> {
        const INVALID: &str = "invalid PDF object graph";
        let (mut objects, trailer) = index(bytes,password,qpdf, limits, memory)?;
        if !qpdf { objects.flate_recovery = flate_recovery; }
        let root = trailer.get(b"Root").and_then(Value::reference).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
        let catalog = objects.repair_catalog(root).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
        objects.require_page_tree(root, &catalog).map_err(|error| objects.resource_error().unwrap_or(error))?;
        let (pages, tree) = objects.page_tree(root, &catalog, 0).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
        let trailer = if qpdf { objects.recovered_trailer.clone().unwrap_or(trailer) } else { trailer };
        let meta = match trailer.get(b"Info").and_then(Value::reference) {
            Some(r) => objects.object(r).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?.0,
            None => Value::Dict(Vec::new()),
        };
        let mut info = Vec::new();
        for key in [
            b"Producer".as_slice(),
            b"Title",
            b"Author",
            b"Subject",
            b"Keywords",
            b"Creator",
        ] {
            let field = match meta.get(key) {
                Some(Value::Ref(id)) => Some(objects.object(*id).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?.0),
                Some(v @ Value::String { .. }) => Some(v.clone()),
                _ => None,
            };
            if let Some(Value::String { bytes: s, .. }) = field
                && !s.is_empty()
            {
                info.push((
                    key.into(),
                    super::pdf_string::encode(&super::pdf_string::decode(&s)),
                ));
            } else if key == b"Producer" {
                info.push((
                    key.into(),
                    Value::String {
                        bytes: b"@poe-code/pdf-ast".to_vec(),
                        hex: false,
                    },
                ));
            }
        }
        if let Some(error) = objects.resource_error() { return Err(error); }
        Ok(Self {
            objects,
            fonts: BTreeMap::new(),
            tree,
            pages,
            info: Value::Dict(info),
            catalog,
            trailer,
        })
    }

    fn attachments(&mut self, qpdf: bool, include_pages: bool, include_associated_files: bool) -> Option<Vec<Attachment<'a>>> {
        let names = self
            .catalog
            .get(b"Names")
            .and_then(|v| self.objects.resolve(v));
        let pairs = self.objects.tree_pairs(
            names.as_ref().and_then(|v| v.get(b"EmbeddedFiles")),
            b"Names",
        )?;
        let mut specs = Vec::new();
        for (key, spec) in pairs {
            let name = match self.objects.resolve(&key) {
                Some(Value::String { bytes, .. }) => bytes,
                _ if qpdf => format!("att_{}", specs.len() * 2).into_bytes(),
                _ => format!("attachment_{}", specs.len() + 1).into_bytes(),
            };
            specs.push((name, spec));
        }
        let associated = |objects: &mut Objects<'a>,
                          dict: &Value<'a>,
                          prefix: String,
                          specs: &mut Vec<(Vec<u8>, Value<'a>)>| {
            let Some(af) = dict.get(b"AF") else { return; };
            match objects.resolve(af) {
                Some(Value::Array(items)) => {
                    for (i, spec) in items.into_iter().enumerate() {
                        specs.push((
                            if qpdf {
                                vec![]
                            } else {
                                format!("{prefix}_af_{}", i + 1).into_bytes()
                            },
                            spec,
                        ));
                    }
                }
                Some(_) if !qpdf => specs.push((format!("{prefix}_af").into_bytes(), af.clone())),
                _ => {}
            }
        };
        if include_associated_files {
            associated(
                &mut self.objects,
                &self.catalog,
                "catalog".into(),
                &mut specs,
            );
        }
        for (index, id) in self.pages.iter().enumerate() {
            if !include_pages { break; }
            let page = self.objects.page_dict(*id, &self.tree)?;
            let prefix = format!("page{}", index + 1);
            if !qpdf && include_associated_files {
                associated(&mut self.objects, &page, prefix.clone(), &mut specs);
            }
            if let Some(Value::Array(items)) =
                page.get(b"Annots").and_then(|v| self.objects.resolve(v))
            {
                for item in items {
                    let annot = self.objects.resolve(&item)?;
                    if annot.get(b"Subtype").and_then(Value::word) == Some(b"/FileAttachment")
                        && let Some(spec) = annot.get(b"FS")
                    {
                        specs.push((
                            if qpdf {
                                vec![]
                            } else {
                                format!("{prefix}_attachment").into_bytes()
                            },
                            spec.clone(),
                        ));
                    }
                }
            }
        }
        let mut files = Vec::new();
        for (fallback, spec) in specs {
            let Some((name, stream)) = self.objects.filespec(&spec, &fallback) else {
                continue;
            };
            self.objects.remaining_bytes = self.objects.remaining_bytes.checked_sub(name.len())?;
            let key = if qpdf {
                super::pdf_string::decode(if fallback.is_empty() {
                    &name
                } else {
                    &fallback
                })
            } else {
                String::new()
            };
            files.push(Attachment {
                key,
                filename: name,
                filespec: spec,
                stream,
            });
        }
        Some(files)
    }

    pub(in super::super) fn qpdf_attachments(
        &mut self,
        show: Option<&str>,
        input: &str,
        verbose: bool,
        validate_tree: bool,
        warnings: &mut String,
    ) -> Option<Result<Option<String>, &'static str>> {
        let mut highest = self.objects.xref.keys().map(|id| id.0).max().unwrap_or(0);
        let mut diagnostics = Vec::new();
        let files = self.qpdf_named_files(&mut BTreeMap::new(), &mut highest, input, show, validate_tree, &mut diagnostics)?;
        for diagnostic in diagnostics { warnings.push_str(&diagnostic); }
        let mut listing = String::new();
        for (key, filespec) in files {
            let spec = self.objects.resolve(&filespec)?;
            let embedded = spec.get(b"EF").and_then(|value| self.objects.resolve(value));
            let mut stream = None;
            for name in [b"UF".as_slice(), b"F", b"Unix", b"DOS", b"Mac"] {
                let Some(value) = embedded.as_ref().and_then(|ef| ef.get(name)) else { continue; };
                let Some(id) = value.reference() else { continue; };
                if !self.objects.xref.contains_key(&id) { continue; }
                let (_, _, content) = self.objects.lookup_object(value)?;
                if content.is_some() { stream = Some(id); break; }
            }
            let file = Attachment {key: super::pdf_string::decode(&key), filename: key, filespec, stream: stream.unwrap_or((0, 0))};
            if let Some(key) = show {
                if key == file.key {
                    let Some(stream) = stream else { return Some(Err("operation for stream attempted on object of type null")); };
                    return Some(Ok(Some(crate::vfs::bytes_to_stream_string(
                        &self.objects.decoded_stream(stream)?,
                    ))));
                }
            } else {
                use std::fmt::Write;
                writeln!(listing, "{} -> {},{}", file.key, file.stream.0, file.stream.1).ok()?;
                if verbose {
                    self.objects.attachment_details(&file.filespec, &mut listing)?;
                }
            }
        }
        if show.is_none() && listing.is_empty() {
            let tree = self
                .catalog
                .get(b"Names")
                .and_then(|v| self.objects.lookup_value(v))
                .and_then(|(_, names)| {
                    names
                        .get(b"EmbeddedFiles")
                        .and_then(|v| self.objects.lookup_value(v))
                });
            if !matches!(tree, Some((_, Value::Dict(_)))) {
                listing = format!("{input} has no embedded files\n");
            }
        }
        Some(Ok(show.is_none().then_some(listing)))
    }

    pub(in super::super) fn read_attachments(&mut self,pdftk:bool,include_pages:bool,include_associated_files:bool,mut select:impl FnMut(usize, &str) -> bool) -> Result<Vec<(String, Vec<u8>)>, &'static str> {
        let result = (|| {
        let mut locations = BTreeMap::new();
        let mut filespecs = BTreeSet::new();
        let mut result: Vec<(String,Vec<u8>)> = Vec::new();
        let mut index = 0;
        for file in self.attachments(false, include_pages, include_associated_files)? {
            self.objects.tokens.reserve(file.filename.len().saturating_mul(4).saturating_add(256))?;
            let name = super::pdf_string::decode(&file.filename);
            if !pdftk && file.filespec.reference().is_some_and(|id| !filespecs.insert(id)) { continue; }
            let name = if pdftk { super::super::pdftk_attachment_leaf(&name)?.to_owned() } else { name };
            let selected = select(index, &name);
            index += 1;
            if !selected { continue; }
            let bytes = self.objects.decoded_stream(file.stream)?;
            // Filter decoders already own their output admission. Raw streams
            // still borrow the input and need admission before becoming owned.
            if matches!(bytes, std::borrow::Cow::Borrowed(_)) {
                self.objects.tokens.reserve(bytes.len())?;
            }
            if pdftk {
                match locations.entry(name.clone()) {
                    std::collections::btree_map::Entry::Vacant(e) => {
                        e.insert(result.len());
                        result.push((name, bytes.into_owned()));
                    }
                    std::collections::btree_map::Entry::Occupied(e) => {
                        result[*e.get()].1 = bytes.into_owned();
                    }
                }
            } else {
                result.push((name, bytes.into_owned()));
            }
        }
        Some(result)
        })();
        if let Some(error) = self.objects.resource_error() { return Err(error); }
        result.ok_or("Invalid embedded file stream")
    }

    pub(in super::super) fn display_geometry(&mut self, pno: usize) -> Option<(f64, f64, Matrix)> {
        let page = self
            .objects
            .page_dict(*self.pages.get(pno.checked_sub(1)?)?, &self.tree)?;
        let [a, b, c, d] = media_box(&mut self.objects, &self.tree, &page);
        let (x0, y0, x1, y1) = (a.min(c), b.min(d), a.max(c), b.max(d));
        let (width, height) = (x1 - x0, y1 - y0);
        let rotation = attribute(&mut self.objects, &self.tree, &page, b"Rotate", |_, v| v.number())
            .unwrap_or(0.).rem_euclid(360.);
        // PDF user space to the displayed page's top-left origin.
        Some(match rotation {
            90. => (height, width, [0., 1., 1., 0., -y0, -x0]),
            180. => (width, height, [-1., 0., 0., 1., x1, -y0]),
            270. => (height, width, [0., -1., -1., 0., y1, x1]),
            _ => (width, height, [1., 0., 0., -1., -x0, y1]),
        })
    }

    pub(in super::super) fn require_legacy_merge(&self) -> Result<(), &'static str> {
        if self.catalog.get(b"StructTreeRoot").is_some() {
            return Err("Cannot merge PDF structure: tagged documents mixed with legacy PDF inputs");
        }
        Ok(())
    }

    pub(in super::super) fn require_page_assembly(&mut self) -> Result<(), &'static str> {
        if let Some(form) = self.catalog.get(b"AcroForm").and_then(|v| self.objects.resolve(v))
            && let Some(xfa) = form.get(b"XFA")
            && !matches!(self.objects.resolve(xfa), Some(Value::Word(word)) if word.as_ref() == b"null")
        {
            return Err("PDF page assembly with XFA forms is unsupported");
        }
        Ok(())
    }

    pub(in super::super) fn len(&self) -> usize {
        self.pages.len()
    }
}

enum CopyRotation {
    Before(Rotation),
    After(Rotation),
}

struct Form {
    number: usize,
    fields: Vec<usize>,
    // Zero reserves a source name; positive values are the next duplicate suffix.
    names: BTreeMap<String, usize>,
    defaults: Vec<(&'static [u8], Vec<u8>)>,
}

impl Form {
    fn field_name(&mut self, name: &str) -> String {
        loop {
            let suffix = self.names.entry(name.to_owned()).or_insert(0);
            if *suffix == 0 {
                *suffix = 1;
                return name.to_owned();
            }
            let candidate = format!("{name}+{suffix}");
            *suffix += 1;
            if let std::collections::btree_map::Entry::Vacant(entry) =
                self.names.entry(candidate.clone())
            {
                entry.insert(1);
                return candidate;
            }
        }
    }
}

pub(in super::super) struct PageOutput {
    memory: super::Memory,
    form: Option<Form>,
    // PDFtk shares fields across pages of one source occurrence; repeated pages
    // use another occurrence and receive a numeric parent on name collision.
    pdftk_fields: Option<BTreeMap<ObjectId, usize>>,
    // Layers and fully direct image streams belong to a source, including across
    // repeated page occurrences. ObjectId retains both number and generation.
    pdftk_shared_objects: BTreeMap<ObjectId, usize>,
    pdftk_pages: Vec<usize>,
    pdftk_destinations: BTreeMap<ObjectId, usize>,
    optional_content: Option<usize>,
    structure: Option<usize>,
    structure_flags: [bool; 2],
    pages: Vec<usize>,
    outlines: Vec<Outline>,
    labels: Vec<u8>,
    attachments: Vec<(Vec<u8>, Vec<u8>)>,
    attachment_names: BTreeSet<String>,
    version: String,
    bodies: Vec<Vec<u8>>,
    limit: usize,
    remaining: usize,
}

impl PageOutput {
    pub(in super::super) fn new(limit: usize) -> Self {
        Self {
            memory: None,
            form: None,
            pdftk_fields: None,
            pdftk_shared_objects: BTreeMap::new(),
            pdftk_pages: Vec::new(),
            pdftk_destinations: BTreeMap::new(),
            optional_content: None,
            structure: None,
            structure_flags: [false; 2],
            pages: vec![],
            outlines: Vec::new(),
            labels: Vec::new(),
            attachments: Vec::new(),
            attachment_names: BTreeSet::new(),
            version: "1.7".into(),
            bodies: vec![
                b"<<\n/Type /Catalog\n/Pages 2 0 R\n".to_vec(),
                vec![],
                vec![],
            ],
            limit,
            remaining: limit,
        }
    }

    fn edit_field(&mut self, number: usize, edit: impl FnOnce(&mut super::Dict<'_>) -> Option<()>) -> Option<()> {
        let mut tokens = Tokens::new(self.limit);
        let Value::Dict(mut entries) = super::Cursor(&self.bodies[number - 1]).value(0, &mut tokens, true)? else { return None };
        edit(&mut entries)?;
        let mut body = Vec::new();
        super::pdf_rewrite::encode(&Value::Dict(entries), &mut body).ok()?;
        self.remaining = (self.remaining + self.bodies[number - 1].len()).checked_sub(body.len())?;
        self.bodies[number - 1] = body;
        Some(())
    }

    pub(in super::super) fn append(
        &mut self,
        source: &mut PageSource<'_>,
        single_page: Option<usize>,
    ) -> Result<(), &'static str> {
        if single_page.is_none() && self.bodies[2].is_empty() { self.bodies[2] = b"<<\n>>".to_vec(); }
        let selection = match single_page {
            Some(i) => i..i.checked_add(1).ok_or("Invalid PDF page index")?,
            None => 0..source.len(),
        };
        let page_offset = self.pages.len();
        let ids = self.copy_pages(source, selection, single_page.is_none(), |_| None, None, None)
            .ok_or_else(|| source.objects.resource_error().unwrap_or("Could not copy PDF pages"))?;
        if single_page.is_none() {
            let mut copy = Copy {
                objects: &mut source.objects, tree: &source.tree, ids, output: self, cairo: None,
                selected_fields: BTreeMap::new(), reused_fields: BTreeSet::new(), destinations: BTreeMap::new(),
            };
            let mut copied = Vec::new();
            for field in [b"StructTreeRoot".as_slice(), b"MarkInfo".as_slice()] {
                let value = if let Some(value) = source.catalog.get(field) {
                    let mut body = Vec::new();
                    copy.value(value, &mut body, 0).ok_or_else(|| copy.objects.resource_error().unwrap_or("Cannot merge PDF structure: could not copy structure graph"))?;
                    Some(super::Cursor(&body).value(0, &mut copy.objects.tokens, true).ok_or("Cannot merge PDF structure: invalid cloned structure")?.into_owned())
                } else { None };
                copied.push(value);
            }
            let mark = copied.pop().unwrap(); let root = copied.pop().unwrap();
            self.merge_structure(root, mark, page_offset, &mut source.objects.tokens).map_err(|error| source.objects.resource_error().unwrap_or(error))?;
        }
        Ok(())
    }

    pub(in super::super) fn separate(
        source: &mut PageSource<'_>,
        page: usize,
        limit: usize,
    ) -> Option<Vec<u8>> {
        let mut output = Self::new(limit);
        // Copy the source Info graph after page identities are mapped.
        output.bodies[2] = b"null".to_vec();
        output.copy_selected_labels(source, std::iter::once(page))?;
        let mut ids = output.copy_pages(source, std::iter::once(page), false, |_| None, None, None)?;
        // Catalog aliases must share the copied page and annotation identities.
        // Unselected page references remain null through Copy's page-tree guard.
        if let Some(root) = source.trailer.get(b"Root").and_then(Value::reference) { ids.insert(root, 1); }
        if let Some(root) = source.catalog.get(b"Pages").and_then(Value::reference) { ids.insert(root, 2); }
        let mut copy = Copy {
            objects: &mut source.objects,
            tree: &source.tree,
            ids,
            output: &mut output,
            cairo: None,
            selected_fields: BTreeMap::new(),
            reused_fields: BTreeSet::new(),
            destinations: BTreeMap::new(),
        };
        if let Some(value) = source.trailer.get(b"Info") {
            if let Some(id) = value.reference() { copy.ids.insert(id, 3); }
            let info = copy.objects.resolve(value)?;
            let mut body = Vec::new();
            copy.value(&info, &mut body, 0)?;
            copy.output.remaining = copy.output.remaining.checked_sub(body.len())?;
            copy.output.bodies[2] = body;
        }
        copy.catalog(&source.catalog)?;
        output.finish()
    }

    // Office's PageRange creates a new document, with fresh metadata.
    pub(super) fn selected(
        source: &mut PageSource<'_>,
        pages: std::ops::Range<usize>,
        limit: usize,
    ) -> Option<Vec<u8>> {
        let mut doc = Self::new(limit);
        doc.bodies[2] = b"<<\n/Producer (@poe-code/pdf-ast)\n>>".to_vec();
        doc.copy_pages(source, pages, false, |_| None, None, None)?;
        doc.finish()
    }

    pub(in super::super) fn select(
        base: &[u8],
        primary: Option<&str>,
        edits: &super::PageEdits<'_>,
        collate: Option<&[usize]>,
        mut read: impl FnMut(&str) -> Option<Vec<u8>>,
        limits: &crate::budget::ShellLimits,
    ) -> Result<Option<Vec<u8>>, String> {
        use std::borrow::Cow;
        let mut inputs = BTreeMap::new();
        let mut remaining = limits.max_input_bytes;
        if let Some(name) = primary {
            remaining = remaining
                .checked_sub(base.len())
                .ok_or("input byte limit exceeded")?;
            inputs.insert(name, Some(Cow::Borrowed(base)));
        }
        let filename = |name| if name == "." { primary } else { Some(name) };
        let specs=&edits.selections;
        for (name, _, _) in specs {
            if let Some(key) = filename(name)
                && let std::collections::btree_map::Entry::Vacant(entry) = inputs.entry(key)
            {
                let bytes = read(key);
                if let Some(data) = &bytes {
                    remaining = remaining
                        .checked_sub(data.len())
                        .ok_or("input byte limit exceeded")?;
                    if super::super::is_legacy_pdf(data) {
                        return Ok(None);
                    }
                }
                entry.insert(bytes.map(Cow::Owned));
            }
        }
        let mut output = Self::new(limits.max_output_bytes);
        let mut base_source = PageSource::open(base,edits.password, edits.qpdf, edits.memory.clone(), limits, None).map_err(|e|format!("{}: {}",primary.unwrap_or("empty"), if e == super::PASSWORD { "invalid password" } else { e }))?;
        base_source.require_page_assembly().map_err(|error| base_source.objects.resource_error().unwrap_or(error))?;
        if edits.qpdf {
            output.version = super::effective_version(base, &base_source.catalog).ok_or("invalid PDF version")?;
            // Copy the primary metadata graph after page references are mapped.
            output.bodies[2] = b"null".to_vec();
        } else {
            output
                .set_info(&base_source, &[b"Title", b"Author"])
                .ok_or("invalid PDF metadata")?;
        }
        let mut base_source = Some(base_source);
        let mut sources = BTreeMap::new();
        let result = (|| {
        if let Some(name) = primary {
            sources.insert((name, if edits.qpdf { "" } else { edits.password }), base_source.take().unwrap());
        }
        let mut primary_ids = BTreeMap::new();
        let mut groups = Vec::new();
        let mut available = limits.max_output_bytes / 20;
        let batch = collate.filter(|_| specs.len() > 1);
        for (name, range, password) in specs {
            let key = filename(name).ok_or_else(|| format!("cannot open {name}"))?;
            // qpdf opens each filename once, using its first supplied password.
            let supplied = password.unwrap_or(edits.password);
            let identity = (key, if edits.qpdf { "" } else { supplied });
            let source = match sources.entry(identity) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let bytes = inputs[key]
                        .as_deref()
                        .ok_or_else(|| format!("cannot open {key}"))?;
                    entry.insert(PageSource::open(bytes, supplied, edits.qpdf, edits.memory.clone(), limits, None).map_err(|error| {
                        format!("{key}: {}", if error == super::PASSWORD { "invalid password" } else { error })
                    })?)
                }
            };
            source.require_page_assembly()?;
            if edits.qpdf {
                let version = super::effective_version(source.objects.bytes, &source.catalog).ok_or("invalid PDF version")?;
                if version > output.version { output.version = version; }
            }
            let mut indices = Vec::new();
            super::pdf_rotation::visit_range(range, Some(source.len()), |i| {
                available = available.checked_sub(1).ok_or("invalid page selection")?;
                indices.push(i);
                Ok(())
            }).map_err(|e| format!("parsing numeric range for {key}: {e}"))?;
            let mut seen = BTreeSet::new();
            if batch.is_none() {
                if edits.qpdf {
                    output.copy_selected_labels(source, indices.iter().copied())
                        .ok_or("could not copy selected PDF page labels")?;
                }
                let offset = output.pages.len();
                let copied = output
                    .copy_pages(source, indices.iter().copied(), false, |_| None, Some(&mut seen), None)
                    .ok_or("could not copy selected PDF pages")?;
                if Some(key) == primary {
                    for (id, number) in copied {
                        primary_ids.entry(id).or_insert(number);
                    }
                    for (&index, &page) in indices.iter().zip(&output.pages[offset..]) {
                        primary_ids.entry(source.pages[index]).or_insert(page);
                    }
                }
            } else {
                groups.push((identity, indices.into_iter(), seen));
            }
        }
        if let Some(batch) = batch {
            loop {
                let mut progress = false;
                for (group, (key, indices, seen)) in groups.iter_mut().enumerate() {
                    let n = batch[group % batch.len()].min(indices.len());
                    if n == 0 {
                        continue;
                    }
                    let selected = indices.as_slice()[..n].iter().copied();
                    let source = sources.get_mut(key).unwrap();
                    if edits.qpdf {
                        output.copy_selected_labels(source, selected.clone())
                            .ok_or("could not copy selected PDF page labels")?;
                    }
                    let offset = output.pages.len();
                    let copied = output
                        .copy_pages(
                            source,
                            selected.clone(),
                            false,
                            |_| None,
                            Some(seen),
                            None,
                        )
                        .ok_or("could not copy selected PDF pages")?;
                    if Some(key.0) == primary {
                        for (id, number) in copied {
                            primary_ids.entry(id).or_insert(number);
                        }
                        for (index, &page) in selected.zip(&output.pages[offset..]) {
                            primary_ids.entry(source.pages[index]).or_insert(page);
                        }
                    }
                    indices.nth(n - 1);
                    progress = true;
                }
                if !progress {
                    break;
                }
            }
        }
        if edits.qpdf {
            let source = base_source.as_mut().or_else(|| {
                sources.get_mut(&(primary?, ""))
            }).ok_or("missing primary PDF")?;
            // Preserve the first copied identity for every primary object, so catalog
            // aliases (including tagged annotations) share the selected page graph.
            // Repeated page occurrences still own their independent annotations.
            let trailer = source.objects.recovered_trailer.clone().unwrap_or_else(|| source.trailer.clone());
            let mut copy = Copy {
                objects: &mut source.objects,
                tree: &source.tree,
                ids: primary_ids,
                output: &mut output,
                cairo: None,
                selected_fields: BTreeMap::new(),
                reused_fields: BTreeSet::new(),
                destinations: BTreeMap::new(),
            };
            if let Some(value) = trailer.get(b"Info") {
                if let Some(id) = value.reference() { copy.ids.insert(id, 3); }
                let info = copy.objects.resolve(value).ok_or("invalid PDF metadata")?;
                let mut body = Vec::new();
                copy.value(&info, &mut body, 0).ok_or("could not copy primary PDF metadata")?;
                copy.output.remaining = copy.output.remaining.checked_sub(body.len())
                    .ok_or("PDF output byte limit exceeded")?;
                copy.output.bodies[2] = body;
            }
            copy.form_calculation_order(&source.catalog, &source.pages).ok_or("could not copy PDF calculation order")?;
            copy.catalog(&source.catalog).ok_or("could not copy primary PDF catalog")?;
        }
        output.duplicate_structure().ok_or("Cannot preserve duplicated PDF structure: unsupported tags or resource limit exceeded")?;
        output.duplicate_articles().ok_or("Cannot preserve duplicated PDF articles: inconsistent links or resource limit exceeded")?;
        output
            .finish()
            .map(Some)
            .ok_or_else(|| "PDF output byte limit exceeded".into())
        })();
        for source in base_source.iter().chain(sources.values()) {
            if let Some(error) = source.objects.resource_error() { return Err(error.into()); }
        }
        result
    }

    pub(in super::super) fn split(
        source: &mut PageSource<'_>,
        pages: std::ops::Range<usize>,
        rotations: &[Option<Rotation>],
        compress_unfiltered: bool,
        limit: usize,
    ) -> Option<Vec<u8>> {
        let mut output = Self::new(limit);
        output.version = super::effective_version(source.objects.bytes, &source.catalog)?;
        output.set_info(source, &[b"Title", b"Author", b"Subject", b"Keywords"])?;
        output.copy_selected_labels(source, pages.clone())?;
        output.copy_pages(source, pages, false, |i| rotations.get(i).copied().flatten().map(CopyRotation::Before), None, None)?;
        if compress_unfiltered {
            for body in &mut output.bodies[2..] {
                // Form dictionaries are completed by finish(), and are not streams.
                if body.is_empty() { continue; }
                if let Some(compressed) = super::pdf_rewrite::compress_unfiltered_body(body, limit, &mut source.objects.tokens).ok()? {
                    output.remaining = output.remaining.checked_add(body.len())?.checked_sub(compressed.len())?;
                    *body = compressed;
                }
            }
        }
        output.finish()
    }

    pub(in super::super) fn assemble_pdftk(
        inputs: &BTreeMap<String, (Vec<u8>, &str)>,
        primary: &str,
        selected: &[(String, usize, Option<Rotation>)],
        docs: &BTreeMap<String, super::super::PdfDoc>,
        limit: usize,
        memory: super::Memory,
    ) -> Result<Vec<u8>, &'static str> {
        const INVALID: &str = "could not copy selected PDF pages";
        let mut output = Self::new(limit);
        let open = |handle: &str| -> Result<PageSource<'_>, &'static str> {
            let (bytes, password) = inputs.get(handle).ok_or(INVALID)?;
            let mut source = PageSource::open(bytes, password, false, memory.clone(), &Default::default(), None)?;
            source.require_page_assembly()?;
            Ok(source)
        };
        let source = open(primary)?;
        output
            .set_info(
                &source,
                &[
                    b"Title",
                    b"Author",
                    b"Subject",
                    b"Keywords",
                    b"Creator",
                    b"Producer",
                ],
            )
            .ok_or(INVALID)?;
        let mut sources = BTreeMap::from([(primary, (source, BTreeSet::new()))]);
        // Reserve the complete selection before copying links to later pages.
        let mut destinations = BTreeMap::<&str, BTreeMap<ObjectId, usize>>::new();
        for (handle, number, _) in selected {
            if !sources.contains_key(handle.as_str()) {
                sources.insert(handle, (open(handle)?, BTreeSet::new()));
            }
            let source = &sources[handle.as_str()].0;
            let id = *source.pages.get(number.checked_sub(1).ok_or(INVALID)?).ok_or(INVALID)?;
            let reference = output.bodies.len() + 1;
            output.bodies.push(Vec::new());
            output.pdftk_pages.push(reference);
            destinations.entry(handle).or_default().entry(id).or_insert(reference);
        }
        let mut shared_copies = BTreeMap::<&str, BTreeMap<ObjectId, usize>>::new();
        let mut field_copies = BTreeMap::<(&str, usize), BTreeMap<ObjectId, usize>>::new();
        let mut occurrences = BTreeMap::<(&str, usize), usize>::new();
        let mut used = Vec::new();
        let mut bookmark_pages = BTreeMap::<(&str, usize), BTreeMap<usize, usize>>::new();
        let mut bookmark_order = Vec::new();
        for (handle, number, rotation) in selected {
            let (source, seen) = match sources.entry(handle) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert((open(handle)?, BTreeSet::new()))
                }
            };
            if seen.is_empty() {
                used.push(handle);
            }
            let index = number.checked_sub(1).ok_or(INVALID)?;
            let occurrence = occurrences.entry((handle.as_str(), index)).or_default();
            let key = (handle.as_str(), *occurrence);
            *occurrence += 1;
            output.pdftk_destinations = destinations.remove(handle.as_str()).ok_or(INVALID)?;
            output.pdftk_fields = Some(field_copies.remove(&key).unwrap_or_default());
            output.pdftk_shared_objects = shared_copies.remove(handle.as_str()).unwrap_or_default();
            output.copy_selected_labels(source, std::iter::once(index)).ok_or(INVALID)?;
            output
                .copy_pages(
                    source,
                    std::iter::once(index),
                    false,
                    |_| rotation.map(CopyRotation::After),
                    Some(seen),
                    None,
                )
                .ok_or(INVALID)?;
            destinations.insert(handle, std::mem::take(&mut output.pdftk_destinations));
            field_copies.insert(key, output.pdftk_fields.take().ok_or(INVALID)?);
            shared_copies.insert(handle, std::mem::take(&mut output.pdftk_shared_objects));
            let id = *output.pages.last().ok_or(INVALID)?;
            source.objects.tokens.reserve(256).ok_or(INVALID)?;
            if !bookmark_pages.contains_key(&key) { bookmark_order.push(key); }
            bookmark_pages.entry(key).or_default().insert(*number, id);
        }
        for key in &bookmark_order {
            output.pdftk_structure(&mut sources.get_mut(key.0).ok_or(INVALID)?.0, &bookmark_pages[key])?;
        }
        let mut outlines = Vec::new();
        // Traverse each source occurrence in DFS order, independently of page order.
        // Missing destinations promote descendants to the nearest surviving ancestor.
        for key in bookmark_order {
            let doc = &docs[key.0];
            let pages = &bookmark_pages[&key];
            let source = &sources[key.0].0;
            let mut ancestor_levels = vec![0];
            for (title, level, destination) in &doc.bookmarks {
                let level = level.parse::<usize>().unwrap_or(1).max(1);
                if ancestor_levels.len() <= level {
                    source.objects.tokens.reserve((level + 1 - ancestor_levels.len()).saturating_mul(std::mem::size_of::<usize>())).ok_or(INVALID)?;
                    ancestor_levels.resize(level + 1, 0);
                }
                let parent_level = ancestor_levels[level - 1];
                let page = destination.parse::<usize>().ok().and_then(|number| pages.get(&number));
                ancestor_levels[level] = parent_level + usize::from(page.is_some());
                if let Some(&id) = page {
                    source.objects.tokens.reserve(title.len().saturating_add(64)).ok_or(INVALID)?;
                    outlines.push((parent_level + 1, title.clone(), Some((id, 0))));
                }
            }
        }
        if !outlines.is_empty() {
            let root = output.bodies.len()+1;
            super::pdf_render::write_outlines(root,&mut output.bodies, outlines)
                .map_err(|_| INVALID)?;
            writeln!(output.bodies[0], "/Outlines {root} 0 R").map_err(|_| INVALID)?;
        }
        let mut locations = BTreeMap::new();
        for key in used {
            for (leaf, bytes) in sources
                .get_mut(key.as_str())
                .ok_or(INVALID)?
                .0
                .read_attachments(true, false, true, |_, _| true)?
            {
                let encoded = crate::commands::codecs::zlib_compress(&bytes);
                output.remaining = output
                    .remaining
                    .checked_sub(encoded.len() + leaf.len())
                    .ok_or("PDF output byte limit exceeded")?;
                let slot = *locations.entry(leaf.to_owned()).or_insert_with(|| {
                    let Value::String { bytes, .. } = super::pdf_string::encode(&leaf) else {
                        unreachable!()
                    };
                    output.attachments.push((bytes, vec![]));
                    output.attachments.len() - 1
                });
                output.attachments[slot].1 = encoded;
            }
        }
        output.write_attachments(true).ok_or(INVALID)?;
        output.finish().ok_or("PDF output byte limit exceeded")
    }

    fn set_info(&mut self, source: &PageSource<'_>, keys: &[&'static [u8]]) -> Option<()> {
        let mut info = vec![(
            b"Producer".into(),
            super::pdf_string::encode("@poe-code/pdf-ast"),
        )];
        for &key in keys {
            if let Some(value) = source.info.get(key) {
                super::pdf_rewrite::set(&mut info,key,value.clone());
            }
        }
        super::pdf_rewrite::encode(&Value::Dict(info), &mut self.bodies[2]).ok()?;
        Some(())
    }

    fn copy_selected_labels(
        &mut self,
        source: &mut PageSource<'_>,
        selection: impl Iterator<Item = usize>,
    ) -> Option<()> {
        let labels: BTreeMap<_, _> = source.objects
            .labels(source.catalog.get(b"PageLabels"))?.into_iter().collect();
        if labels.is_empty() && self.labels.is_empty() {
            return Some(());
        }
        // Unlabelled pages before the first labelled input retain decimal numbering.
        if self.labels.is_empty() && !self.pages.is_empty() {
            let default = b"0 << /S /D >> ";
            self.remaining = self.remaining.checked_sub(default.len())?;
            self.labels.extend_from_slice(default);
        }
        let mut previous = None;
        for (position, index) in selection.enumerate() {
            let range = labels.range(..=index).next_back();
            let start_index = range.map(|(&start, _)| start).unwrap_or(0);
            let contiguous = previous == index.checked_sub(1).map(|i| (i, start_index));
            previous = Some((index, start_index));
            if position > 0 && contiguous {
                continue;
            }
            let mut fields = match range {
                Some((_, Value::Dict(fields))) => fields.clone(),
                _ => vec![(b"S".into(), Value::Word(b"/D".as_slice().into()))],
            };
            if fields.iter().any(|(key, _)| key.as_ref() == b"S") {
                let start = fields.iter().find(|(key, _)| key.as_ref() == b"St")
                    .and_then(|(_, value)| super::uint(value.word()?)).unwrap_or(1);
                let start = start.checked_add(index.checked_sub(start_index)?)?;
                set(&mut fields, b"St", Value::Word(start.to_string().into_bytes().into()));
            }
            let mut pair = Vec::new();
            write!(pair, "{} ", self.pages.len().checked_add(position)?).ok()?;
            super::pdf_rewrite::encode(&Value::Dict(fields), &mut pair).ok()?;
            pair.push(b' ');
            self.remaining = self.remaining.checked_sub(pair.len())?;
            self.labels.extend_from_slice(&pair);
        }
        Some(())
    }

    fn copy_pages(
        &mut self,
        source: &mut PageSource<'_>,
        selection: impl Iterator<Item = usize> + Clone,
        whole_document: bool,
        rotation: impl Fn(usize) -> Option<CopyRotation>,
        mut materialized: Option<&mut BTreeSet<usize>>,
        cairo: Option<CairoPdfLayout>,
    ) -> Option<BTreeMap<ObjectId, usize>> {
        source.require_page_assembly().ok()?;
        if self.memory.is_none() { self.memory = source.objects.tokens.memory.clone(); }
        source.objects.tokens.reserve(4096)?;
        let page_offset = self.pages.len();
        let mut ids = BTreeMap::new();
        for i in selection.clone() {
            let n = if let Some(&reserved) = self.pdftk_pages.get(self.pages.len()) { reserved }
                else { self.bodies.push(vec![]); self.bodies.len() };
            let id = *source.pages.get(i)?;
            if source.objects.xref.contains_key(&id) {
                ids.entry(id).or_insert(n);
            }
            self.pages.push(n);
        }
        if whole_document {
            for mut outline in source.objects.outlines(&source.catalog, &source.pages)? {
                self.remaining = self.remaining.checked_sub(outline.title.len())?;
                if let Some(page) = outline.page_index { outline.page_index = Some(page_offset.checked_add(page)?); }
                self.outlines.push(outline);
            }
            for Attachment {
                filename: name,
                stream: id,
                ..
            } in source.attachments(false, true, true)?
            {
                if !self
                    .attachment_names
                    .insert(super::pdf_string::decode(&name))
                {
                    continue;
                }
                let bytes = source.objects.decoded_stream(id)?;
                let encoded = crate::commands::codecs::zlib_compress(&bytes);
                self.remaining = self.remaining.checked_sub(encoded.len() + name.len())?;
                self.attachments.push((name, encoded));
            }
        }
        let destinations = source.objects.named_destinations(&source.catalog)?;
        let mut copy = Copy {
            destinations,
            objects: &mut source.objects,
            tree: &source.tree,
            ids,
            output: self,
            cairo,
            selected_fields: BTreeMap::new(),
            reused_fields: BTreeSet::new(),
        };
        if copy.output.pdftk_fields.is_some() {
            for index in selection.clone() {
                let (page, _) = copy.objects.object(source.pages[index])?;
                let Some(Value::Array(annots)) = page.get(b"Annots").and_then(|v| copy.objects.resolve(v)) else { continue };
                for annot in annots {
                    let widget = copy.objects.resolve(&annot)?;
                    if widget.get(b"Subtype").and_then(Value::word) != Some(b"/Widget") { continue; }
                    let mut node = annot.reference();
                    let mut depth = 0;
                    while let Some(id) = node {
                        if copy.selected_fields.contains_key(&id) { break; }
                        if depth >= 128 { return None; }
                        depth += 1;
                        let (field, _) = copy.objects.object(id)?;
                        node = field.get(b"Parent").and_then(Value::reference);
                        copy.selected_fields.insert(id, field);
                        if let Some(&previous) = copy.output.pdftk_fields.as_ref()?.get(&id) {
                            copy.ids.insert(id, previous);
                            copy.reused_fields.insert(id);
                        }
                    }
                }
            }
        }
        if copy.output.bodies[2].is_empty() {
            let mut body = Vec::new();
            copy.value(&source.info, &mut body, 0)?;
            copy.output.remaining = copy.output.remaining.checked_sub(body.len())?;
            copy.output.bodies[2] = body;
        }
        if whole_document {
            for (index, label) in copy.objects.labels(source.catalog.get(b"PageLabels"))? {
                let mut pair = Vec::new();
                write!(pair, "{} ", page_offset.checked_add(index)?).ok()?;
                copy.value(&label, &mut pair, 0)?;
                pair.push(b' ');
                copy.output.remaining = copy.output.remaining.checked_sub(pair.len())?;
                copy.output.labels.extend_from_slice(&pair);
            }
        }
        let mut seen = BTreeSet::new();
        let mut duplicates = Vec::new();
        for (position, i) in selection.enumerate() {
            let id = source.pages[i];
            let repeated = materialized.as_mut().is_some_and(|seen| !seen.insert(i));
            let number = copy.output.pages[page_offset + position];
            if !seen.insert(id) {
                duplicates.push((i, number, repeated));
                continue;
            }
            let page = copy.page(id, rotation(i), repeated)?;
            let mut body = Vec::new();
            copy.value(&page, &mut body, 0)?;
            copy.output.remaining = copy.output.remaining.checked_sub(body.len())?;
            copy.output.bodies[number - 1] = body;
        }
        copy.catalog_fields(&source.catalog)?;
        if copy.output.pdftk_fields.is_some() {
            let pages = copy.output.pages[page_offset..].to_vec();
            let fields = copy.selected_fields.keys().copied().collect::<Vec<_>>();
            copy.reset_form_targets(&pages, &fields, &BTreeMap::new())?;
        }
        for (i, number, repeated) in duplicates {
            let id = source.pages[i];
            let page = copy.page(id, rotation(i), repeated)?;
            copy.duplicate_page(id, number, page)?;
        }
        Some(copy.ids)
    }

    fn write_attachments(&mut self, pdftk: bool) -> Option<()> {
        if !self.attachments.is_empty() {
            // Stable byte ordering retains the selected payload for duplicate filenames.
            let _sort_storage = self.memory.as_ref().map(|memory| {
                memory.reserve_temporary(std::mem::size_of_val(self.attachments.as_slice()))
            }).transpose().ok()?;
            self.attachments.sort_by(|a, b| a.0.cmp(&b.0));
            // pdftk allocates the name tree before appending its file streams.
            let root = if pdftk {
                self.bodies.len() + 1
            } else {
                self.bodies.len() + 2 * self.attachments.len() + 2
            };
            let tree = if pdftk { root + 1 } else { root - 1 };
            let container = format!("<<\n/EmbeddedFiles {tree} 0 R\n>>").into_bytes();
            if pdftk {
                self.bodies.extend([container.clone(), vec![]]);
            }
            let mut names = b"<<\n/Names [ ".to_vec();
            for (name, bytes) in std::mem::take(&mut self.attachments) {
                let stream = self.bodies.len() + 1;
                let mut body = format!(
                    "<<\n/Type /EmbeddedFile\n/Filter /FlateDecode\n/Length {}\n>>\nstream\n",
                    bytes.len()
                )
                .into_bytes();
                body.extend_from_slice(&bytes);
                body.extend_from_slice(b"\nendstream");
                self.bodies.push(body);
                let mut spec = b"<<\n/Type /Filespec\n/F ".to_vec();
                literal(&name, &mut spec);
                spec.extend_from_slice(b"\n/UF ");
                literal(&name, &mut spec);
                write!(spec, "\n/EF <<\n/F {stream} 0 R").ok()?;
                if !pdftk {
                    write!(spec, "\n/UF {stream} 0 R").ok()?;
                }
                spec.extend_from_slice(b"\n>>\n>>");
                self.bodies.push(spec);
                literal(&name, &mut names);
                write!(names, " {} 0 R ", stream + 1).ok()?;
            }
            names.extend_from_slice(b"]\n>>");
            if pdftk {
                self.bodies[tree - 1] = names;
            } else {
                self.bodies.extend([names, container]);
            }
            writeln!(self.bodies[0], "/Names {root} 0 R").ok()?;
        }
        Some(())
    }

    pub(in super::super) fn finish(mut self) -> Option<Vec<u8>> {
        if let Some(memory) = &self.memory {
            let bytes = self.bodies.iter().fold(4096usize, |size, body| size.saturating_add(body.len().saturating_mul(4)).saturating_add(512));
            memory.reserve(bytes).ok()?;
        }
        if !self.outlines.is_empty() && !self.pages.is_empty() {
            let root = self.bodies.len() + 1;
            writeln!(self.bodies[0], "/Outlines {root} 0 R").ok()?;
            self.bodies.push(b"<<\n".to_vec());
            struct Frame { number: usize, first: usize, last: usize, count: usize }
            let mut stack = vec![Frame { number: root, first: 0, last: 0, count: 0 }];
            let ascend = |stack: &mut Vec<Frame>, bodies: &mut Vec<Vec<u8>>| -> Option<()> {
                let frame = stack.pop()?;
                if frame.first != 0 {
                    write!(bodies[frame.number - 1], "/First {} 0 R\n/Last {} 0 R\n/Count {}\n", frame.first, frame.last, frame.count).ok()?;
                }
                if let Some(parent) = stack.last_mut() { parent.count += frame.count; }
                Some(())
            };
            let mut title_bytes = 0;
            for outline in std::mem::take(&mut self.outlines) {
                let Outline { title, level, page_index, view } = outline;
                while stack.len() > level { ascend(&mut stack, &mut self.bodies)?; }
                let parent = stack.last_mut()?;
                let number = self.bodies.len() + 1;
                let mut body = b"<<\n/Title ".to_vec();
                super::pdf_rewrite::encode(&super::pdf_string::encode(&title), &mut body).ok()?;
                write!(body,"\n/Parent {} 0 R\n",parent.number).ok()?;
                if let Some(index) = page_index {
                    let page = self.pages[index.min(self.pages.len()-1)];
                    write!(body, "/Dest [ {page} 0 R ").ok()?;
                    for value in view {
                        super::pdf_rewrite::encode(&value, &mut body).ok()?;
                        body.push(b' ');
                    }
                    body.extend_from_slice(b"]\n");
                }
                if parent.last != 0 {
                    writeln!(self.bodies[parent.last - 1], "/Next {number} 0 R").ok()?;
                    writeln!(body, "/Prev {} 0 R", parent.last).ok()?;
                } else { parent.first = number; }
                parent.last = number; parent.count += 1;
                title_bytes += title.len();
                self.bodies.push(body);
                stack.push(Frame { number, first: 0, last: 0, count: 0 });
            }
            while !stack.is_empty() { ascend(&mut stack, &mut self.bodies)?; }
            let mut bytes = 0usize;
            for body in &mut self.bodies[root - 1..] {
                body.extend_from_slice(b">>");
                bytes = bytes.checked_add(body.len())?;
            }
            self.remaining = self.remaining.checked_sub(bytes.saturating_sub(title_bytes))?;
        }
        self.write_attachments(false)?;
        let mut catalog = std::mem::take(&mut self.bodies[0]);
        if let Some(form) = self.form.take() {
            let mut body = b"<<\n/Fields [ ".to_vec();
            for field in form.fields {
                write!(body, "{field} 0 R ").ok()?;
            }
            body.extend_from_slice(b"]\n");
            for (key, value) in form.defaults {
                body.push(b'/');
                body.extend_from_slice(key);
                body.push(b' ');
                body.extend_from_slice(&value);
                body.push(b'\n');
            }
            body.extend_from_slice(b">>");
            self.bodies[form.number - 1] = body;
        }
        if !self.labels.is_empty() {
            let n = self.bodies.len() + 1;
            writeln!(catalog, "/PageLabels {n} 0 R").ok()?;
            let mut body = b"<<\n/Nums [ ".to_vec();
            body.append(&mut self.labels);
            body.extend_from_slice(b"]\n>>");
            self.bodies.push(body);
        }
        if let Some(root) = self.structure {
            write!(catalog, "/StructTreeRoot {root} 0 R\n/MarkInfo << /Marked true").ok()?;
            for (enabled, key) in self.structure_flags.into_iter().zip(["Suspects", "UserProperties"]) {
                if enabled { write!(catalog, " /{key} true").ok()?; }
            }
            catalog.extend_from_slice(b" >>\n");
        }
        catalog.extend_from_slice(b">>");
        self.bodies[0] = catalog;
        let mut tree =
            format!("<<\n/Type /Pages\n/Count {}\n/Kids [ ", self.pages.len()).into_bytes();
        for r in &self.pages {
            write!(tree, "{r} 0 R ").ok()?;
        }
        tree.extend_from_slice(b"]\n>>");
        self.bodies[1] = tree;
        if self.structure.is_none() { self.prune_structure()?; }
        self.prune_articles()?;
        write_objects(&self.version, &self.bodies, self.limit)
    }
}

pub(super) fn write_objects(version: &str, bodies: &[Vec<u8>], limit: usize) -> Option<Vec<u8>> {
    let mut out = format!("%PDF-{version}\n").into_bytes();
    out.extend_from_slice(b"%\xc2\x81\xc2\x81\xc2\x81\xc2\x81\n\n");
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", bodies.len() + 1);
    for (i, body) in bodies.iter().enumerate() {
        use std::fmt::Write;
        if i == 2 && body == b"null" {
            xref.push_str("0000000000 65535 f \n");
            continue;
        }
        writeln!(xref, "{:010} 00000 n ", out.len()).ok()?;
        writeln!(out, "{} 0 obj", i + 1).ok()?;
        if body.len() > limit.checked_sub(out.len() + xref.len())? {
            return None;
        }
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n\n");
    }
    let offset = out.len();
    let info = if bodies.get(2).is_none_or(|body| body == b"<<\n>>" || body == b"null") { "" } else { "/Info 3 0 R\n" };
    write!(
        out,
        "{xref}trailer\n<<\n/Size {}\n/Root 1 0 R\n{info}>>\n\nstartxref\n{offset}\n%%EOF",
        bodies.len() + 1
    )
    .ok()?;
    (out.len() <= limit).then_some(out)
}

struct Copy<'c, 'a> {
    objects: &'c mut Objects<'a>,
    tree: &'c BTreeMap<ObjectId, Option<Value<'a>>>,
    ids: BTreeMap<ObjectId, usize>,
    output: &'c mut PageOutput,
    cairo: Option<CairoPdfLayout>,
    selected_fields: BTreeMap<ObjectId, Value<'a>>,
    reused_fields: BTreeSet<ObjectId>,
    destinations: BTreeMap<String, Value<'a>>,
}

impl<'a> Copy<'_, 'a> {
    fn catalog(&mut self, catalog: &Value<'a>) -> Option<()> {
        if let Value::Dict(entries) = catalog {
            for (key, value) in entries {
                // These entries are rebuilt while copying pages and fields.
                if matches!(key.as_ref(), b"Type" | b"Pages" | b"PageLabels" | b"AcroForm" | b"OCProperties") {
                    continue;
                }
                let mut body = vec![b'/'];
                body.extend_from_slice(key);
                body.push(b' ');
                self.value(value, &mut body, 0)?;
                body.push(b'\n');
                self.output.remaining = self.output.remaining.checked_sub(body.len())?;
                self.output.bodies[0].extend(body);
            }
        }
        Some(())
    }

    fn duplicate_page(&mut self, id: ObjectId, number: usize, mut page: Value<'a>) -> Option<()> {
        let mut fields = BTreeMap::new();
        let mut owned_annotations = BTreeMap::new();
        if let Some(Value::Array(mut annotations)) =
            page.get(b"Annots").and_then(|v| self.objects.resolve(v))
        {
            for annotation in &mut annotations {
                let Some(dict) = self.objects.resolve(annotation) else {
                    continue;
                };
                if dict.get(b"Subtype").and_then(Value::word) != Some(b"/Widget") {
                    let Value::Dict(mut entries) = dict else { continue };
                    // Ownership follows this occurrence; destinations keep the first copy.
                    if entries.iter().any(|(key, _)| key.as_ref() == b"P") {
                        set(&mut entries, b"P", Value::Word(format!("{number} 0 R").into_bytes().into()));
                    }
                    if let Some(id) = annotation.reference() {
                        owned_annotations.insert(id, Value::Dict(entries));
                    } else {
                        *annotation = Value::Dict(entries);
                    }
                    continue;
                }
                if self.output.form.is_none() { continue; }
                let mut parent = annotation.reference();
                let mut depth = 0;
                while let Some(id) = parent {
                    if fields.contains_key(&id) {
                        break;
                    }
                    if depth >= 128 {
                        return None;
                    }
                    depth += 1;
                    let (dict, _) = self.objects.object(id)?;
                    parent = dict.get(b"Parent").and_then(Value::reference);
                    fields.insert(id, dict);
                }
            }
            // An indirect Annots array must not reuse the first page's annotation references.
            if let Value::Dict(entries) = &mut page {
                set(entries, b"Annots", Value::Array(annotations));
            }
        }
        // Annotation dictionaries and field ancestors need new identities; resources stay shared.
        let mut saved = vec![(id, self.ids.insert(id, number))];
        for &id in fields.keys().chain(owned_annotations.keys()) {
            let number = self.output.bodies.len() + 1;
            self.output.bodies.push(vec![]);
            saved.push((id, self.ids.insert(id, number)));
        }
        for (&id, dict) in &fields {
            let Value::Dict(mut entries) = dict.clone() else {
                return None;
            };
            if let Some(Value::Array(kids)) =
                dict.get(b"Kids").and_then(|v| self.objects.resolve(v))
            {
                let kids = kids
                    .into_iter()
                    .filter(|kid| kid.reference().is_some_and(|id| fields.contains_key(&id)))
                    .collect();
                set(&mut entries, b"Kids", Value::Array(kids));
            }
            if dict.get(b"Parent").is_none() {
                let form = self.output.form.as_mut()?;
                if let Some(Value::String { bytes, .. }) =
                    dict.get(b"T").and_then(|v| self.objects.resolve(v))
                {
                    let name = super::pdf_string::decode(&bytes);
                    let unique = form.field_name(&name);
                    set(&mut entries, b"T", super::pdf_string::encode(&unique));
                }
                form.fields.push(self.ids[&id]);
            }
            let mut body = Vec::new();
            self.value(&Value::Dict(entries), &mut body, 0)?;
            self.output.remaining = self.output.remaining.checked_sub(body.len())?;
            self.output.bodies[self.ids[&id] - 1] = body;
        }
        // Widget /P references belong to the duplicate, but ordinary page
        // references still point to the first selected instance, as in qpdf.
        if let Some(previous) = saved[0].1 { self.ids.insert(id, previous); }
        for (&id, annotation) in &owned_annotations {
            let mut body = Vec::new();
            self.value(annotation, &mut body, 0)?;
            self.output.remaining = self.output.remaining.checked_sub(body.len())?;
            self.output.bodies[self.ids[&id] - 1] = body;
        }
        let mut body = Vec::new();
        self.value(&page, &mut body, 0)?;
        self.output.remaining = self.output.remaining.checked_sub(body.len())?;
        self.output.bodies[number - 1] = body;
        self.objects.tokens.reserve(fields.len().saturating_mul(64))?;
        let references = saved.iter().filter(|(id, _)| fields.contains_key(id))
            .filter_map(|(id, previous)| previous.map(|old| (old, self.ids[id])))
            .collect();
        self.reset_form_targets(&[number], &fields.keys().copied().collect::<Vec<_>>(), &references)?;
        for (id, previous) in saved {
            match previous {
                Some(previous) => {
                    self.ids.insert(id, previous);
                }
                None => {
                    self.ids.remove(&id);
                }
            }
        }
        Some(())
    }

    // A root field can own a selected widget without itself being referenced by the page.
    fn has_copied_field(
        &mut self,
        node: &Value<'a>,
        seen: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<bool> {
        if depth > 128 {
            return None;
        }
        if let Some(id) = node.reference() {
            if self.ids.contains_key(&id) {
                return Some(true);
            }
            if !seen.insert(id) {
                return Some(false);
            }
        }
        if let Some(Value::Array(kids)) = self
            .objects
            .resolve(node)
            .and_then(|v| v.get(b"Kids").and_then(|v| self.objects.resolve(v)))
        {
            for kid in kids {
                if self.has_copied_field(&kid, seen, depth + 1)? {
                    return Some(true);
                }
            }
        }
        Some(false)
    }

    fn catalog_fields(&mut self, catalog: &Value<'a>) -> Option<()> {
        let form = catalog
            .get(b"AcroForm")
            .and_then(|v| self.objects.resolve(v));
        if let Some(form) = form
            && let Some(Value::Array(fields)) =
                form.get(b"Fields").and_then(|v| self.objects.resolve(v))
        {
            if self.output.pdftk_fields.is_some() {
                for (&id, source) in &self.selected_fields.clone() {
                    let Value::Dict(mut entries) = source.clone() else { return None };
                    if let Some(Value::Array(kids)) = source.get(b"Kids").and_then(|v| self.objects.resolve(v)) {
                        let state = self.output.pdftk_fields.as_ref()?;
                        let kept = kids.into_iter().filter(|kid| kid.reference().is_some_and(|id| state.contains_key(&id))).collect();
                        set(&mut entries, b"Kids", Value::Array(kept));
                    }
                    let number = self.ids[&id];
                    let parent = self.output.pdftk_fields.as_ref()?.get(&(0, 0)).copied().unwrap_or(0);
                    if parent != 0 && source.get(b"Parent").is_none() {
                        // This is an output reference, not an ID in the source graph.
                        set(&mut entries, b"Parent", Value::Word(format!("{parent} 0 R").into_bytes().into()));
                    }
                    let mut body = Vec::new();
                    self.value(&Value::Dict(entries), &mut body, 0)?;
                    let old = std::mem::replace(&mut self.output.bodies[number - 1], body);
                    self.output.remaining = (self.output.remaining + old.len()).checked_sub(self.output.bodies[number - 1].len())?;
                }
            }
            let mut roots = Vec::new();
            let mut seen = BTreeSet::new();
            for field in &fields {
                if self.output.pdftk_fields.is_some() && !field.reference().is_some_and(|id| self.selected_fields.contains_key(&id) && !self.reused_fields.contains(&id)) { continue; }
                if !self.has_copied_field(&field, &mut BTreeSet::new(), 0)? {
                    continue;
                }
                self.value(&field, &mut Vec::new(), 0)?;
                let Some((id, number)) = field
                    .reference()
                    .and_then(|id| self.ids.get(&id).map(|&n| (id, n)))
                else {
                    continue;
                };
                if !seen.insert(number) {
                    continue;
                }
                let (dict, _) = self.objects.object(id)?;
                let name = match dict.get(b"T").and_then(|value| self.objects.resolve(value)) {
                    Some(Value::String { bytes, .. }) => Some(super::pdf_string::decode(&bytes)),
                    _ => None,
                };
                roots.push((number, name));
                if self.output.pdftk_fields.is_none() && let Some(Value::Array(kids)) =
                    dict.get(b"Kids").and_then(|v| self.objects.resolve(v))
                {
                    let mut kept = vec![];
                    for kid in kids {
                        if self.has_copied_field(&kid, &mut BTreeSet::new(), 0)? {
                            kept.push(kid);
                        }
                    }
                    if !kept.is_empty()
                        && let Value::Dict(mut entries) = dict
                    {
                        set(&mut entries, b"Kids", Value::Array(kept));
                        let mut body = vec![];
                        self.value(&Value::Dict(entries), &mut body, 0)?;
                        let old = std::mem::replace(&mut self.output.bodies[number - 1], body);
                        self.output.remaining = (self.output.remaining + old.len())
                            .checked_sub(self.output.bodies[number - 1].len())?;
                    }
                }
            }
            if !roots.is_empty() {
                let mut target = match self.output.form.take() {
                    Some(form) => form,
                    None => {
                        self.output.bodies.push(vec![]);
                        let number = self.output.bodies.len();
                        writeln!(self.output.bodies[0], "/AcroForm {number} 0 R").ok()?;
                        Form {
                            number,
                            fields: vec![],
                            names: BTreeMap::new(),
                            defaults: vec![],
                        }
                    }
                };
                let initialize = self.output.pdftk_fields.as_ref().is_some_and(|state| !state.contains_key(&(0, 0)));
                let mut collision = false;
                // Reserve source names before naming any repeated page's fields.
                if let Some(Value::Array(fields)) =
                    form.get(b"Fields").and_then(|v| self.objects.resolve(v))
                {
                    for field in fields {
                        if let Some(Value::String { bytes, .. }) = self.objects.resolve(&field)
                            .and_then(|v| v.get(b"T").and_then(|v| self.objects.resolve(v)))
                        {
                            let name = super::pdf_string::decode(&bytes);
                            collision |= target.names.contains_key(&name);
                            target.names.entry(name).or_insert(0);
                        }
                    }
                }
                if self.output.pdftk_fields.is_none() {
                    for (number, name) in &roots {
                        if let Some(name) = name {
                            let unique = target.field_name(name);
                            if unique != *name {
                                self.output.edit_field(*number, |entries| {
                                    set(entries, b"T", super::pdf_string::encode(&unique));
                                    Some(())
                                })?;
                            }
                        }
                    }
                }
                if initialize {
                    let mut parent = 0;
                    if collision {
                        let mut prefix = 1;
                        while target.names.contains_key(&prefix.to_string()) { prefix += 1; }
                        target.names.insert(prefix.to_string(), 1);
                        parent = self.output.bodies.len() + 1;
                        let body = format!("<< /T ({prefix}) /Kids [] >>").into_bytes();
                        self.output.remaining = self.output.remaining.checked_sub(body.len())?;
                        self.output.bodies.push(body);
                        target.fields.push(parent);
                    }
                    self.output.pdftk_fields.as_mut()?.insert((0, 0), parent);
                }
                let parent = self.output.pdftk_fields.as_ref().and_then(|state| state.get(&(0, 0))).copied().unwrap_or(0);
                if parent != 0 {
                    for (root, _) in &roots {
                        self.output.edit_field(*root, |entries| { set(entries, b"Parent", Value::Ref((parent, 0))); Some(()) })?;
                    }
                    self.output.edit_field(parent, |entries| {
                        let Some((_, Value::Array(kids))) = entries.iter_mut().find(|(key, _)| key.as_ref() == b"Kids") else { return None };
                        kids.extend(roots.into_iter().map(|(root, _)| Value::Ref((root, 0))));
                        Some(())
                    })?;
                } else { target.fields.extend(roots.into_iter().map(|(root, _)| root)); }
                self.output.form = Some(target);
            }
            self.form_defaults(&form, &fields)?;
        }
        if let Some(value) = catalog.get(b"OCProperties") {
            self.optional_content(value)?;
        }
        Some(())
    }

    fn page(
        &mut self,
        id: ObjectId,
        rotation: Option<CopyRotation>,
        repeated: bool,
    ) -> Option<Value<'a>> {
        let page = self.objects.page_dict(id, self.tree)?;
        let edit_angle = if self.objects.qpdf && matches!(rotation, Some(CopyRotation::Before(r)) if r.relative) {
            Some(self.objects.qpdf_rotation(id).ok()?)
        } else { None };
        let mut parent = page.get(b"Parent").and_then(Value::reference);
        let Value::Dict(mut entries) = page else {
            return None;
        };
        entries.retain(|(k, _)| k.as_ref() != b"Parent");
        let mut inherited = BTreeMap::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = parent {
            if !seen.insert(id) || seen.len() > 128 {
                return None;
            }
            let ancestor = self.tree.get(&id)?.as_ref()?;
            parent = ancestor.get(b"Parent").and_then(Value::reference);
            let Value::Dict(fields) = ancestor else {
                return None;
            };
            for (k, v) in fields {
                inherited.entry(k.as_ref()).or_insert(v);
            }
        }
        let angle = entries
            .iter()
            .find(|(k, _)| k.as_ref() == b"Rotate")
            .map(|(_, v)| v)
            .or_else(|| inherited.get(b"Rotate".as_slice()).copied())
            .and_then(|v| self.objects.resolve(v))
            .and_then(|v| v.number())
            .unwrap_or(0.);
        if let Some(CopyRotation::Before(rotation)) = rotation {
            set(&mut entries, b"Rotate", rotation.word(edit_angle.unwrap_or(angle)));
        }
        let mut rectangle = |v: Option<&Value<'a>>| {
            let Value::Array(items) = self.objects.resolve(v?)? else {
                return None;
            };
            if items.len() < 4 {
                return None;
            }
            let mut numbers = vec![];
            for item in &items[..4] {
                let n = self.objects.resolve(item)?;
                n.number().filter(|v| v.is_finite())?;
                numbers.push(n);
            }
            Some(Value::Array(numbers))
        };
        let direct_fields = entries.len();
        let media = rectangle(
            entries
                .iter()
                .find(|(k, _)| k.as_ref() == b"MediaBox")
                .map(|(_, v)| v)
                .or_else(|| inherited.get(b"MediaBox".as_slice()).copied()),
        )
        .unwrap_or_else(|| {
            Value::Array(
                [b"0".as_slice(), b"0", b"612", b"792"]
                    .map(|w| Value::Word(w.into()))
                    .into(),
            )
        });
        let [x, y, right, top] = media.rectangle(Value::number)?;
        if !entries.iter().any(|(k, _)| k.as_ref() == b"MediaBox") {
            entries.push((b"MediaBox".into(), media.clone()));
        }
        let mut boxes = vec![];
        for key in [b"CropBox".as_slice(), b"BleedBox", b"TrimBox", b"ArtBox"] {
            if entries.iter().any(|(k, _)| *k == key) {
                continue;
            }
            let rect = rectangle(inherited.get(key).copied()).unwrap_or_else(|| media.clone());
            if rect.rectangle(Value::number)? != [0., 0., (right - x).abs(), (top - y).abs()] {
                boxes.push((key.into(), rect));
            }
        }
        if !entries.iter().any(|(k, _)| k.as_ref() == b"Resources") {
            let mut fields = match inherited
                .get(b"Resources".as_slice())
                .and_then(|v| self.objects.resolve(v))
            {
                Some(Value::Dict(fields)) => fields,
                _ => vec![],
            };
            for (_, value) in &mut fields {
                if let Some(dict @ Value::Dict(_)) = self.objects.resolve(value) {
                    *value = dict;
                }
            }
            let position = if repeated {
                direct_fields
            } else {
                entries.len()
            };
            entries.insert(position, (b"Resources".into(), Value::Dict(fields)));
        }
        if !entries.iter().any(|(k, _)| k.as_ref() == b"Rotate") {
            let angle = angle.rem_euclid(360.);
            if matches!(angle, 90. | 180. | 270.) {
                entries.push((
                    b"Rotate".into(),
                    Value::Word(
                        (if angle == 90. {
                            b"90"
                        } else if angle == 180. {
                            b"180"
                        } else {
                            b"270".as_slice()
                        })
                        .into(),
                    ),
                ));
            }
        }
        entries.extend(boxes);
        entries.push((b"Parent".into(), Value::Word(b"2 0 R".as_slice().into())));
        if let Some(CopyRotation::After(rotation)) = rotation {
            set(&mut entries,b"Rotate",rotation.word(angle));
        }
        if let Some(layout) = self.cairo {
            self.cairo_page(&mut entries, [x, y, right, top], angle.rem_euclid(360.), layout)?;
        }
        Some(Value::Dict(entries))
    }

    fn value(&mut self, value: &Value<'a>, out: &mut Vec<u8>, depth: usize) -> Option<()> {
        // Only inline arrays/dictionaries contribute to syntax depth. Indirect
        // objects use a budgeted worklist; ids are registered before traversal
        // so cycles terminate and shared resources retain one output identity.
        let mut pending = Vec::new();
        self.inline_value(value, out, depth, &mut pending)?;
        while let Some((id, n)) = pending.pop() {
            let (mut v, mut cursor) = self.objects.object(id)?;
            cursor.skip();
            if self.output.pdftk_fields.is_some()
                && (matches!(v.get(b"Type").and_then(Value::word), Some(b"/OCG" | b"/OCMD"))
                    || (cursor.0.starts_with(b"stream") && shared_image(&v)))
            {
                self.objects.tokens.reserve(std::mem::size_of::<(ObjectId, usize)>().saturating_mul(2))?;
                self.output.pdftk_shared_objects.insert(id, n);
            }
            if self.selected_fields.contains_key(&id) {
                self.output.pdftk_fields.as_mut()?.insert(id, n);
                if let Some(Value::Array(kids)) = v.get(b"Kids").and_then(|v| self.objects.resolve(v))
                    && let Value::Dict(entries) = &mut v {
                    set(entries, b"Kids", Value::Array(kids.into_iter().filter(|kid| kid.reference().is_some_and(|id| self.selected_fields.contains_key(&id))).collect()));
                }
            }
            let mut body = Vec::new();
            if cursor.0.starts_with(b"stream") {
                let stream = self.objects.raw_stream(id, &mut v, cursor)?;
                // Normalize Length before traversing the dependencies we will serialize.
                v.set_stream_length(stream.len())?;
                self.inline_value(&v, &mut body, 0, &mut pending)?;
                if stream.len() > self.output.remaining.checked_sub(body.len())? {
                    return None;
                }
                self.objects.tokens.reserve(stream.len().saturating_mul(4).saturating_add(1024))?;
                body.extend_from_slice(b"\nstream\n");
                body.extend_from_slice(&stream);
                body.extend_from_slice(b"\nendstream");
            } else if cursor.0.starts_with(b"endobj") {
                self.inline_value(&v, &mut body, 0, &mut pending)?;
            } else {
                return None;
            }
            self.output.remaining = self.output.remaining.checked_sub(body.len())?;
            self.output.bodies[n - 1] = body;
        }
        Some(())
    }

    fn inline_value(
        &mut self,
        value: &Value<'a>,
        out: &mut Vec<u8>,
        depth: usize,
        pending: &mut Vec<(ObjectId, usize)>,
    ) -> Option<()> {
        self.objects.tokens.reserve(value.allocation_bytes())?;
        if depth > 128 { return None; }
        // Visit inline dictionaries too: encode_value's callback only sees references.
        if self.output.pdftk_fields.is_some() || !self.destinations.is_empty() {
            match value {
                Value::Array(items) => {
                    out.extend_from_slice(b"[ ");
                    for item in items { self.inline_value(item, out, depth + 1, pending)?; out.push(b' '); }
                    out.push(b']');
                    return Some(());
                }
                Value::Dict(entries) => {
                    let goto = value.get(b"S").and_then(|v| self.objects.resolve(v)).is_some_and(|v| v.word() == Some(b"/GoTo"));
                    out.extend_from_slice(b"<<\n");
                    for (key, original) in entries {
                        out.push(b'/'); out.extend_from_slice(key); out.push(b' ');
                        // Annotation ownership follows this occurrence, not a link's first target.
                        if self.output.pdftk_fields.is_some() && key.as_ref() == b"P"
                            && let Some(number) = original.reference().filter(|id| self.tree.contains_key(id)).and_then(|id| self.ids.get(&id)) {
                            writeln!(out, "{number} 0 R").ok()?;
                            continue;
                        }
                        let mut target = None;
                        if key.as_ref() == b"Dest" || (goto && key.as_ref() == b"D") {
                            if let Some(name) = self.objects.resolve(original).and_then(|v| super::pdf_fields::text(&v)) {
                                target = self.destinations.get(&name).and_then(|v| self.objects.resolve(v));
                                if let Some(Value::Dict(_)) = target {
                                    target = target.as_ref()?.get(b"D").and_then(|v| self.objects.resolve(v));
                                }
                            }
                        }
                        let resolved = target.as_ref().filter(|v| matches!(v, Value::Array(_))).unwrap_or(original);
                        self.inline_value(resolved, out, depth + 1, pending)?; out.push(b'\n');
                    }
                    out.extend_from_slice(b">>");
                    return Some(());
                }
                _ => (),
            }
        }
        encode_value(value, out, depth, &mut |id, out, _| {
            if let Some(n) = self.output.pdftk_destinations.get(id).or_else(|| self.ids.get(id)).or_else(|| self.output.pdftk_shared_objects.get(id)).or_else(|| self.output.pdftk_fields.as_ref().and_then(|fields| fields.get(id))) {
                write!(out, "{n} 0 R").ok()?;
            } else if self.tree.contains_key(id) {
                out.extend_from_slice(b"null");
            } else {
                self.objects.tokens.reserve(std::mem::size_of::<(ObjectId, usize)>().saturating_mul(2))?;
                let n = self.output.bodies.len() + 1;
                self.ids.insert(*id, n);
                self.output.bodies.push(vec![]);
                pending.push((*id, n));
                write!(out, "{n} 0 R").ok()?;
            }
            Some(())
        })
    }
}

pub(super) fn encode_value(
    value: &Value<'_>,
    out: &mut Vec<u8>,
    depth: usize,
    reference: &mut impl FnMut(&ObjectId, &mut Vec<u8>, usize) -> Option<()>,
) -> Option<()> {
    if depth > 128 {
        return None;
    }
    match value {
        Value::Word(w) => out.extend_from_slice(w),
        Value::String { bytes, hex: false } => literal(bytes, out),
        Value::String { bytes, hex: true } => {
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            out.push(b'<');
            for b in bytes {
                out.extend_from_slice(&[HEX[(b >> 4) as usize], HEX[(b & 15) as usize]]);
            }
            out.push(b'>');
        }
        Value::Array(items) => {
            out.extend_from_slice(b"[ ");
            for item in items {
                encode_value(item, out, depth + 1, reference)?;
                out.push(b' ');
            }
            out.push(b']');
        }
        Value::Dict(entries) => {
            out.extend_from_slice(b"<<\n");
            for (k, v) in entries {
                out.push(b'/');
                out.extend_from_slice(k);
                out.push(b' ');
                encode_value(v, out, depth + 1, reference)?;
                out.push(b'\n');
            }
            out.extend_from_slice(b">>");
        }
        Value::Ref(id) => reference(id, out, depth)?,
    }
    Some(())
}

pub(super) fn literal(s: &[u8], out: &mut Vec<u8>) {
    out.push(b'(');
    for &b in s {
        match b {
            b'(' | b')' | b'\\' => {
                out.push(b'\\');
                out.push(b);
            }
            b'\t' => out.extend_from_slice(b"\\t"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\n' => out.extend_from_slice(b"\\n"),
            _ => out.push(b),
        }
    }
    out.push(b')');
}

#[cfg(test)]
mod attachment_selection_tests {
    use super::*;
    use std::io::Write;

    fn pdf(payload: &[u8], compressed: bool) -> Vec<u8> {
        let encoded = if compressed { crate::commands::codecs::zlib_compress(payload) } else { payload.to_vec() };
        let filter = if compressed { " /Filter /FlateDecode" } else { "" };
        let mut stream = format!("<< /Length {}{filter} >>\nstream\n", encoded.len()).into_bytes();
        stream.extend_from_slice(&encoded);
        stream.extend_from_slice(b"\nendstream");
        let bodies = [
            b"<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(large.bin) 4 0 R (small.txt) 6 0 R] >> >> >>".as_slice(),
            b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] >>",
            b"<< /Type /Filespec /F (large.bin) /EF << /F 5 0 R >> >>",
            &stream,
            b"<< /Type /Filespec /F (small.txt) /EF << /F 7 0 R >> >>",
            b"<< /Length 17 >>\nstream\nSMALL ATTACHMENT\n\nendstream",
        ];
        let mut bytes = b"%PDF-1.7\n".to_vec();
        let mut offsets = Vec::new();
        for (index, body) in bodies.iter().enumerate() {
            offsets.push(bytes.len());
            writeln!(bytes, "{} 0 obj", index + 1).unwrap();
            bytes.extend_from_slice(body);
            bytes.extend_from_slice(b"\nendobj\n");
        }
        let xref = bytes.len();
        writeln!(bytes, "xref\n0 8\n0000000000 65535 f ").unwrap();
        for offset in offsets { writeln!(bytes, "{offset:010} 00000 n ").unwrap(); }
        write!(bytes, "trailer << /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").unwrap();
        bytes
    }

    #[test]
    fn unselected_attachment_growth_does_not_consume_decoder_budget() {
        for compressed in [false, true] {
            for selection in ["list", "name", "index", "all"] {
                let mut charged = Vec::new();
                for size in [8192, 131072] {
                    let mut state = 1u32;
                    let payload: Vec<_> = (0..size).map(|_| {
                        state ^= state << 13; state ^= state >> 17; state ^= state << 5;
                        state as u8
                    }).collect();
                    let bytes = pdf(&payload, compressed);
                    let mut source = PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
                    let before = source.objects.remaining_bytes;
                    let mut names = Vec::new();
                    let files = source.read_attachments(false, true, false, |index, name| {
                        names.push(name.to_owned());
                        match selection {
                            "list" => false,
                            "name" => name == "small.txt",
                            "index" => index == 1,
                            _ => true,
                        }
                    }).unwrap();
                    charged.push(before - source.objects.remaining_bytes);
                    assert_eq!(names, ["large.bin", "small.txt"]);
                    if selection == "list" { assert!(files.is_empty()); }
                    else {
                        assert_eq!(files.last().unwrap(), &("small.txt".into(), b"SMALL ATTACHMENT\n".to_vec()));
                        if selection == "all" { assert_eq!(files[0].1, payload); }
                        else { assert_eq!(files.len(), 1); }
                    }
                }
                if selection == "all" { assert!(charged[1] >= charged[0] + 131072 - 8192); }
                else { assert!(charged[1].abs_diff(charged[0]) <= 64, "{selection}, Flate={compressed}: {charged:?}"); }
            }
        }
    }
}
