//! DrawingML and its relationship graph belong to the sheet, independently of
//! the original workbook ZIP. Cell edits must not discard charts or images.
use super::xml_escape_text;
use crate::commands::archive::{base64_encode, office_xml};
use mcp_protocol_rust::{formats, json::Value as Json};
use office_package_rust::xml::{self, Element, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

#[path = "drawing_create.rs"]
mod create;
#[path = "drawing_images.rs"]
mod images;
pub use images::DrawingImage;

#[path = "drawing_package_charts.rs"]
mod charts;
#[path = "drawing_package_render.rs"]
pub(in crate::commands::spreadsheet) mod render;
#[path = "drawing_package_edit.rs"]
mod edit;

#[path = "drawing_package_text.rs"]
pub(in crate::commands::spreadsheet) mod text;
pub use text::{DrawingTextBox, DrawingPaint, DrawingLineEnd, DrawingShapeStyle, DrawingStyleEdit};

#[path = "print_header_images.rs"]
mod header_images;
pub use header_images::PrintHeaderImage;

#[derive(Clone)]
pub struct Drawing {
    pub(super) root: String,
    // Original part name -> (content type, bytes). Relationships are parts too.
    pub(super) parts: BTreeMap<String, (String, Arc<Vec<u8>>)>,
}

fn is_anchor(element: &Element) -> bool {
    element.namespace == super::drawings::DRAWING
        && matches!(
            element.tag.rsplit(':').next(),
            Some("twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor")
        )
}

fn attr<'a>(el: &'a Element, key: &str) -> Option<&'a str> {
    el.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn root(bytes: &[u8]) -> Result<Element, String> {
    let text = office_xml::decode(bytes)?;
    xml::parse(&text, None, None)?
        .nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(el) = n {
                Some(el)
            } else {
                None
            }
        })
        .ok_or_else(|| "Missing drawing XML root".into())
}
fn children(el: &Element) -> impl Iterator<Item = &Element> {
    el.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn rel_path(part: &str) -> String {
    let (dir, file) = part.rsplit_once('/').unwrap_or(("", part));
    format!(
        "{}{file}.rels",
        if dir.is_empty() {
            "_rels/".into()
        } else {
            format!("{dir}/_rels/")
        }
    )
}
fn resolve(part: &str, target: &str) -> String {
    let dir = part.rsplit_once('/').map_or("", |(d, _)| d);
    crate::vfs::resolve_posix_path(&format!("/{dir}"), target)
        .trim_start_matches('/')
        .to_owned()
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['\\', '\0', '?', '#', '%'])
        && name.split('/').all(|s| !matches!(s, "" | "." | ".."))
}
fn targets(bytes: &[u8]) -> Result<Vec<Option<String>>, String> {
    let root = root(bytes)?;
    if root.tag.rsplit(':').next() != Some("Relationships") {
        return Err("Invalid drawing relationships".into());
    }
    let mut ids = BTreeSet::new();
    children(&root)
        .map(|el| {
            if el.tag.rsplit(':').next() != Some("Relationship")
                || !ids.insert(attr(el, "Id").ok_or("Missing drawing relationship ID")?)
            {
                return Err("Invalid drawing relationship".into());
            }
            let target = attr(el, "Target").ok_or("Missing drawing relationship target")?;
            match attr(el, "TargetMode") {
                Some("External") => Ok(None),
                // A drawing can link to a workbook cell without referencing
                // another ZIP part. Preserve that fragment through export.
                None | Some("Internal")
                    if target.starts_with('#')
                        && attr(el, "Type").is_some_and(|kind| kind.ends_with("/hyperlink")) =>
                {
                    Ok(None)
                }
                None | Some("Internal") => Ok(Some(target.to_owned())),
                _ => Err("Invalid drawing relationship mode".into()),
            }
        })
        .collect()
}

impl Drawing {
    // Editable charts have a narrower model than the preserved part graph.
    // Classify frame geometry and drawing-level resources before choosing it;
    // malformed chart references still fail validation in the selected model.
    pub(super) fn editable_chart_only(&self) -> Result<bool, String> {
        // Chart records own chart dependencies. Relationships on the drawing
        // itself (for example a frame hyperlink) still need the complete graph.
        if let Some((_, bytes)) = self.parts.get(&rel_path(&self.root)) {
            let relationships = root(bytes)?;
            if children(&relationships).any(|relation| {
                attr(relation, "Type").is_some_and(|kind| kind !=
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart")
            }) {
                return Ok(false);
            }
        }
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing drawing root part")?;
        let drawing = root(bytes)?;
        for anchor in children(&drawing) {
            if !matches!(
                anchor.tag.rsplit(':').next(),
                Some("twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor")
            ) {
                return Ok(false);
            }
            for node in children(anchor) {
                match node.tag.rsplit(':').next().unwrap() {
                    "from" | "to" | "pos" | "ext" | "clientData" => {}
                    "graphicFrame" => {
                        let data = children(node)
                            .find(|e| e.tag.rsplit(':').next() == Some("graphic"))
                            .and_then(|e| {
                                children(e)
                                    .find(|e| e.tag.rsplit(':').next() == Some("graphicData"))
                            });
                        if data.is_none_or(|e| {
                            attr(e, "uri")
                                != Some("http://schemas.openxmlformats.org/drawingml/2006/chart")
                        }) {
                            return Ok(false);
                        }
                    }
                    _ => return Ok(false),
                }
            }
        }
        Ok(true)
    }

    /// Read cell/fixed placements in drawing order, including alternate-content
    /// branches. Related image and chart parts remain untouched.
    pub fn anchors(
        &self,
        sheet: &super::Sheet<String>,
        work: &mut usize,
    ) -> Result<Vec<super::DrawingAnchor>, String> {
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing drawing root part")?;
        let nodes = super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        super::drawings::walk(&nodes)
            .filter(|e| is_anchor(e))
            .map(|e| super::drawings::anchor_api::read(e, sheet, work))
            .collect()
    }

    /// Project stable placements atomically. Count/mode changes, invalid
    /// coordinates and exhausted work budgets leave every original part intact.
    pub fn set_anchors(
        &mut self,
        sheet: &super::Sheet<String>,
        positions: &[super::DrawingAnchor],
        work: &mut usize,
    ) -> Result<(), String> {
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing drawing root part")?;
        let mut nodes = super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let current = super::drawings::walk(&nodes)
            .filter(|e| is_anchor(e))
            .map(|e| super::drawings::anchor_api::read(e, sheet, work))
            .collect::<Result<Vec<_>, _>>()?;
        if current.len() != positions.len() {
            return Err("Drawing anchor count changed".into());
        }
        if current == positions {
            return Ok(());
        }
        let mut positions = positions.iter();
        super::drawings::visit(&mut nodes, |anchor| {
            if is_anchor(anchor) {
                super::drawings::anchor_api::set(
                    anchor,
                    positions.next().ok_or("Missing drawing anchor")?,
                    sheet,
                    work,
                )?;
            }
            Ok(())
        })?;
        let source = super::drawings::serialize(&nodes, work)?;
        self.parts
            .get_mut(&self.root)
            .ok_or("Missing drawing root part")?
            .1 = Arc::new(source.into_bytes());
        Ok(())
    }

    /// Standard chart definitions in stable package-path order. The drawing and
    /// its relationships remain owned by this graph, including mixed objects.
    pub fn chart_definitions(&self, work: &mut usize) -> Result<Vec<(String, String)>, String> {
        self.parts.iter().filter(|(_, (kind, _))|
            kind == "application/vnd.openxmlformats-officedocument.drawingml.chart+xml")
            .map(|(path, (_, bytes))| {
                *work = work.checked_sub(bytes.len().saturating_mul(4).saturating_add(path.len()))
                    .ok_or("Drawing chart exceeds its limit")?;
                Ok((path.clone(), office_xml::decode(bytes)?))
            }).collect()
    }

    /// Replace one existing chart's XML without changing frames, shapes or
    /// related parts. Invalid input and exhausted work leave the graph intact.
    pub fn replace_chart_definition(&mut self, path: &str, source: &str, work: &mut usize) -> Result<(), String> {
        let (kind, _) = self.parts.get(path).ok_or("Unknown drawing chart")?;
        if kind != "application/vnd.openxmlformats-officedocument.drawingml.chart+xml" {
            return Err("Not a drawing chart".into());
        }
        *work = work.checked_sub(source.len().saturating_mul(32))
            .ok_or("Drawing chart exceeds its limit")?;
        let chart = root(source.as_bytes())?;
        if chart.namespace != "http://schemas.openxmlformats.org/drawingml/2006/chart"
            || chart.tag.rsplit(':').next() != Some("chartSpace") {
            return Err("Invalid drawing chart definition".into());
        }
        self.parts.get_mut(path).expect("existing chart").1 = Arc::new(source.as_bytes().to_vec());
        Ok(())
    }

    /// Map chart formulas in sorted part order and XML document order. Identical
    /// formulas retain original bytes; a failed callback leaves all parts intact.
    pub fn rewrite_formulas(
        &mut self,
        work: &mut usize,
        mut rewrite: impl FnMut(&str) -> Result<String, String>,
    ) -> Result<(), String> {
        let mut updates = Vec::new();
        for (name, (kind, bytes)) in &self.parts {
            if !kind.ends_with("drawingml.chart+xml") {
                continue;
            }
            let source = office_xml::decode(bytes)?;
            let changed = super::map_chart_formulas(&source, work, &mut rewrite)?;
            if changed != source {
                updates.push((name.clone(), Arc::new(changed.into_bytes())));
            }
        }
        for (name, bytes) in updates {
            self.parts.get_mut(&name).expect("existing chart part").1 = bytes;
        }
        Ok(())
    }

    /// Visit nonempty worksheet shape text links in XML document order.
    /// Kept separate from chart formulas so existing positional chart bindings
    /// remain valid. All branches of alternate content retain matching links.
    /// An unchanged mapping preserves original bytes; failures are atomic.
    pub fn rewrite_text_links(
        &mut self,
        work: &mut usize,
        mut rewrite: impl FnMut(&str) -> Result<String, String>,
    ) -> Result<(), String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let mut nodes = super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut changed = false;
        super::drawings::visit(&mut nodes, |element| {
            if element.namespace == super::drawings::DRAWING
                && element.tag.rsplit(':').next() == Some("sp")
                && let Some((_, value)) = element.attrs.iter_mut()
                    .find(|(key, value)| key == "textlink" && !value.trim().is_empty())
            {
                let next = rewrite(value)?;
                if next != *value {
                    *value = next;
                    changed = true;
                }
            }
            Ok(())
        })?;
        if changed {
            let source = super::drawings::serialize(&nodes, work)?;
            self.parts.get_mut(&self.root).expect("existing drawing part").1 =
                Arc::new(source.into_bytes());
        }
        Ok(())
    }

    pub(super) fn chart_count(&self) -> usize {
        self.parts
            .values()
            .filter(|(kind, _)| kind.ends_with("drawingml.chart+xml"))
            .count()
    }

    pub(super) fn with_chart_values(
        &self,
        book: &super::Spreadsheet,
        sheet: usize,
        work: &mut usize,
    ) -> Result<Self, String> {
        let budget = *work / 4 / self.chart_count().max(1);
        let mut output = self.clone();
        for (kind, bytes) in output.parts.values_mut() {
            if !kind.ends_with("drawingml.chart+xml") {
                continue;
            }
            let source = office_xml::decode(bytes)?;
            let nodes = book.chart_nodes(sheet, &source, false, budget, work)?;
            *bytes = Arc::new(super::drawings::serialize(&nodes, work)?.into_bytes());
        }
        Ok(output)
    }

    pub(super) fn edit_axis(
        &mut self,
        edit: super::editor_structure::AxisEdit,
        before: &BTreeMap<usize, super::Axis>,
        after: &BTreeMap<usize, super::Axis>,
        default: f64,
        work: &mut usize,
    ) -> Result<(), String> {
        let (_, bytes) = self
            .parts
            .get_mut(&self.root)
            .ok_or("Missing drawing root part")?;
        let source = office_xml::decode(bytes)?;
        let mut changed = source.clone();
        super::drawings::anchors::edit_axis(&mut changed, edit, before, after, default, work)?;
        if changed != source {
            *bytes = Arc::new(changed.into_bytes());
        }
        Ok(())
    }

    pub(super) fn read(
        entries: &BTreeMap<String, Vec<u8>>,
        path: &str,
        work: &mut usize,
    ) -> Result<Self, String> {
        let mut result = Self { root: path.trim_start_matches('/').to_owned(), parts: BTreeMap::new() };
        result.read_parts(entries, vec![result.root.clone()], work)?;
        result.validate()?;
        Ok(result)
    }

    pub(super) fn read_parts(&mut self, entries: &BTreeMap<String, Vec<u8>>, mut pending: Vec<String>, work: &mut usize) -> Result<(), String> {
        let types = root(
            entries
                .get("[Content_Types].xml")
                .ok_or("Missing drawing content types")?,
        )?;
        let parts = &mut self.parts;
        while let Some(name) = pending.pop() {
            if parts.contains_key(&name) {
                continue;
            }
            if !valid_name(&name) {
                return Err("Invalid drawing part name".into());
            }
            let bytes = entries.get(&name).ok_or("Missing drawing dependency")?;
            *work = work
                .checked_sub(
                    bytes
                        .len()
                        .saturating_mul(16)
                        .saturating_add(name.len() + 256),
                )
                .ok_or("Drawing exceeds its limit")?;
            let kind = children(&types)
                .find(|e| attr(e, "PartName") == Some(format!("/{name}").as_str()))
                .or_else(|| {
                    children(&types)
                        .find(|e| attr(e, "Extension") == name.rsplit_once('.').map(|(_, e)| e))
                })
                .and_then(|e| attr(e, "ContentType"))
                .ok_or("Missing drawing content type")?;
            if kind.ends_with("+xml") || kind.ends_with("/xml") {
                root(bytes)?;
            }
            parts.insert(name.clone(), (kind.to_owned(), Arc::new(bytes.clone())));
            let rels = rel_path(&name);
            if let Some(bytes) = entries.get(&rels) {
                for target in targets(bytes)?.into_iter().flatten() {
                    pending.push(resolve(&name, &target));
                }
                pending.push(rels);
            }
        }
        Ok(())
    }

    pub(super) fn is_vml(&self) -> bool {
        self.parts.get(&self.root).is_some_and(|(kind, _)| kind == "application/vnd.openxmlformats-officedocument.vmlDrawing")
    }

    pub(super) fn is_controls(&self) -> bool {
        self.parts.get(&self.root).is_some_and(|(kind, _)| kind == "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml")
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing drawing root part")?;
        let drawing = if self.is_vml() { super::note_vml::parse(bytes)? } else { root(bytes)? };
        const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
        if self.is_controls() {
            super::controls::validate_root(&drawing)?;
        } else if if self.is_vml() { !drawing.namespace.is_empty() || drawing.tag != "xml" }
            else { drawing.namespace != DRAWING || drawing.tag.rsplit(':').next() != Some("wsDr") } {
            return Err("Invalid DrawingML root".into());
        }
        let relationships = self.parts.get(&rel_path(&self.root))
            .map(|(_, bytes)| root(bytes)).transpose()?;
        let mut scopes = Vec::new();
        let mut pending = vec![(&drawing, 0)];
        while let Some((element, depth)) = pending.pop() {
            scopes.truncate(depth);
            scopes.push(element);
            if element.namespace == DRAWING
                && matches!(
                    element.tag.rsplit(':').next(),
                    Some("twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor")
                )
            {
                super::drawings::anchors::validate(element)?;
            }
            if element.namespace == "http://schemas.openxmlformats.org/drawingml/2006/chart"
                && element.tag.rsplit(':').next() == Some("chart")
            {
                let (_, id) = super::drawings::relationship_attribute(element, &scopes)
                    .ok_or("Missing drawing chart relationship")?;
                let relation = relationships.as_ref()
                    .and_then(|root| children(root).find(|relation| attr(relation, "Id") == Some(id)))
                    .ok_or("Missing drawing chart relationship")?;
                if attr(relation, "Type") != Some("http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart")
                    || attr(relation, "TargetMode").is_some_and(|mode| mode != "Internal")
                {
                    return Err("Invalid drawing chart relationship".into());
                }
            }
            pending.extend(children(element).map(|child| (child, depth + 1)));
        }
        self.validate_parts()
    }

    pub(super) fn validate_parts(&self) -> Result<(), String> {
        for (name, (kind, bytes)) in &self.parts {
            if !valid_name(name) || kind.is_empty() {
                return Err("Invalid drawing part".into());
            }
            if kind.ends_with("+xml") || kind.ends_with("/xml") {
                root(bytes)?;
            }
            if let Some((_, rels)) = self.parts.get(&rel_path(name)) {
                for target in targets(rels)?.into_iter().flatten() {
                    if !self.parts.contains_key(&resolve(name, &target)) {
                        return Err("Missing drawing dependency".into());
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) fn json(&self) -> Json {
        fn text(s: &str) -> Json {
            Json::String(s.encode_utf16().collect())
        }
        Json::Object(vec![
            ("root".encode_utf16().collect(), text(&self.root)),
            (
                "parts".encode_utf16().collect(),
                Json::Array(
                    self.parts
                        .iter()
                        .map(|(name, (kind, bytes))| {
                            Json::Array(vec![text(name), text(kind), text(&base64_encode(bytes))])
                        })
                        .collect(),
                ),
            ),
        ])
    }

    pub(super) fn from_json(value: &Json) -> Result<Self, String> {
        let result = Self::decode_json(value)?;
        result.validate()?;
        Ok(result)
    }

    pub(super) fn decode_json(value: &Json) -> Result<Self, String> {
        fn text(value: Option<&Json>) -> Result<String, String> {
            match value {
                Some(Json::String(s)) => {
                    String::from_utf16(s).map_err(|_| "Invalid drawing text".into())
                }
                _ => Err("Expected drawing text".into()),
            }
        }
        let root = text(value.get("root"))?;
        let Some(Json::Array(entries)) = value.get("parts") else {
            return Err("Expected drawing parts".into());
        };
        let mut parts = BTreeMap::new();
        for entry in entries {
            let Json::Array(fields) = entry else {
                return Err("Expected drawing part".into());
            };
            if fields.len() != 3 {
                return Err("Invalid drawing part".into());
            }
            let name = text(fields.first())?;
            let kind = text(fields.get(1))?;
            let encoded = text(fields.get(2))?;
            if !formats::is_base64(&encoded.encode_utf16().collect::<Vec<_>>()) {
                return Err("Invalid drawing part base64".into());
            }
            if parts
                .insert(name, (kind, Arc::new(formats::base64_decode(&encoded)?)))
                .is_some()
            {
                return Err("Duplicate drawing part".into());
            }
        }
        Ok(Self { root, parts })
    }

    // Each sheet owns a separate namespace, including copied sheets. Flattening
    // names avoids growing paths on successive import/edit/export cycles.
    pub(super) fn export(
        &self,
        prefix: &str,
        work: &mut usize,
    ) -> Result<(String, Vec<(String, String, Vec<u8>)>), String> {
        self.validate()?;
        self.export_at(prefix, None, work)
    }

    pub(super) fn export_at(
        &self,
        prefix: &str,
        root_path: Option<&str>,
        work: &mut usize,
    ) -> Result<(String, Vec<(String, String, Vec<u8>)>), String> {
        let mut names = BTreeMap::new();
        if let Some(path) = root_path {
            names.insert(self.root.clone(), path.to_owned());
        }
        for (index, name) in self
            .parts
            .keys()
            .filter(|n| !n.ends_with(".rels") && (root_path.is_none() || *n != &self.root))
            .enumerate()
        {
            let ext = name.rsplit_once('.').map_or("bin", |(_, ext)| ext);
            names.insert(
                name.clone(),
                format!("{prefix}/part{index}.{ext}"),
            );
        }
        for name in self.parts.keys().filter(|n| !n.ends_with(".rels")) {
            if self.parts.contains_key(&rel_path(name)) {
                names.insert(rel_path(name), rel_path(&names[name]));
            }
        }
        let mut output = Vec::new();
        for (name, (kind, bytes)) in &self.parts {
            let mut content = bytes.as_ref().clone();
            if name.ends_with(".rels") {
                let owner = names
                    .keys()
                    .find(|owner| rel_path(owner) == *name)
                    .ok_or("Orphan drawing relationships")?;
                let targets = targets(bytes)?;
                let source = office_xml::decode(bytes)?;
                let mut changes = Vec::new();
                let mut index = 0;
                for token in office_xml::tokens(&source)? {
                    if let office_xml::Token::Start {
                        name, attributes, ..
                    } = token
                    {
                        if name.rsplit(':').next() != Some("Relationship") {
                            continue;
                        }
                        if let Some(target) =
                            targets.get(index).ok_or("Invalid drawing relationships")?
                        {
                            let target = names
                                .get(&resolve(owner, target))
                                .ok_or("Missing drawing dependency")?;
                            let raw = attributes
                                .iter()
                                .find(|a| a.name == "Target")
                                .ok_or("Missing drawing target")?;
                            let start = raw.value.as_ptr() as usize - source.as_ptr() as usize;
                            changes.push((
                                start,
                                start + raw.value.len(),
                                xml_escape_text(&format!("/{target}")),
                            ));
                        }
                        index += 1;
                    }
                }
                let mut source = source;
                for (start, end, value) in changes.into_iter().rev() {
                    source.replace_range(start..end, &value);
                }
                // Relationships are now UTF-8, including those originally UTF-16.
                if source.starts_with("<?xml") {
                    let end = source.find("?>").ok_or("Invalid drawing XML declaration")?;
                    source.replace_range(..end + 2, "<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
                }
                content = source.into_bytes();
            }
            *work = work
                .checked_sub(content.len().saturating_add(name.len() + 256))
                .ok_or("Drawing exceeds its limit")?;
            output.push((
                names.get(name).ok_or("Orphan drawing part")?.clone(),
                kind.clone(),
                content,
            ));
        }
        Ok((names[&self.root].clone(), output))
    }
}

#[cfg(test)]
mod chart_edit_tests {
    use super::*;
    const CHART: &str = r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/></c:barChart></c:plotArea></c:chart></c:chartSpace>"#;
    fn fixture() -> Drawing {
        Drawing { root: "xl/drawings/drawing1.xml".into(), parts: [
            ("xl/drawings/drawing1.xml".into(), ("application/vnd.openxmlformats-officedocument.drawing+xml".into(), Arc::new(br#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>"#.to_vec()))),
            ("xl/charts/chart1.xml".into(), ("application/vnd.openxmlformats-officedocument.drawingml.chart+xml".into(), Arc::new(CHART.as_bytes().to_vec()))),
            ("xl/media/picture.png".into(), ("image/png".into(), Arc::new(vec![1, 2, 3]))),
        ].into() }
    }
    #[test]
    fn retained_chart_definition_edits_preserve_other_parts_and_are_atomic() {
        let mut drawing = fixture();
        let original = drawing.json();
        let charts = drawing.chart_definitions(&mut { 1_000_000 }).unwrap();
        assert_eq!(charts, vec![("xl/charts/chart1.xml".into(), CHART.into())]);
        let updated = super::super::set_chart_title(CHART, Some("Edited chart"), &mut { 1_000_000 }).unwrap();
        for (path, source, budget) in [
            ("xl/media/picture.png", updated.as_str(), 1_000_000),
            ("xl/charts/missing.xml", updated.as_str(), 1_000_000),
            ("xl/charts/chart1.xml", "<unrelated/>", 1_000_000),
            ("xl/charts/chart1.xml", updated.as_str(), 0),
        ] {
            assert!(drawing.replace_chart_definition(path, source, &mut { budget }).is_err());
            assert_eq!(drawing.json(), original);
        }
        drawing.replace_chart_definition("xl/charts/chart1.xml", &updated, &mut { 1_000_000 }).unwrap();
        assert_eq!(drawing.chart_definitions(&mut { 1_000_000 }).unwrap()[0].1, updated);
        let base = fixture();
        for path in ["xl/drawings/drawing1.xml", "xl/media/picture.png"] {
            assert_eq!(drawing.parts[path], base.parts[path]);
        }
        let reopened = Drawing::from_json(&drawing.json()).unwrap();
        assert_eq!(reopened.json(), drawing.json());
    }
}
