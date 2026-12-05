//! Editable worksheet-object anchors and control references, separate from retained XML.
use super::{
    Drawing,
    model::{Sheet, Workbook},
    note_vml,
};
use crate::commands::{archive::office_xml, structured};
use office_package_rust::xml::{self, Element, Node};
use std::sync::Arc;
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const STRICT: &str = "http://purl.oclc.org/ooxml/spreadsheetml/main";
const XDR: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const XDR_STRICT: &str = "http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing";
const VML: &str = "urn:schemas-microsoft-com:vml";
const EXCEL: &str = "urn:schemas-microsoft-com:office:excel";
const PROPS: &str = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const LIMIT: &str = "Control metadata exceeds its limit";
#[derive(Clone, Default)]
pub struct ControlState {
    pub anchors: Vec<ControlAnchor>,
    pub formulas: Vec<ControlFormula>,
    /// Authored unlinked checkbox values; None is an explicit mixed state.
    pub checks: std::collections::BTreeMap<String, Option<bool>>,
    /// One selected shape per unlinked radio group, so concurrent edits stay exclusive.
    pub radios: std::collections::BTreeMap<String, String>,
    /// One-based selected item indices for unlinked list controls.
    pub lists: std::collections::BTreeMap<String, Vec<usize>>,
    /// Unlinked scroll-bar and spin-button values.
    pub spinners: std::collections::BTreeMap<String, i64>,
}
#[derive(Clone)]
pub struct ControlFormula {
    pub vml: bool,
    pub part: String,
    pub shape: Option<String>,
    pub field: String,
    pub formula: String,
}
#[derive(Clone)]
pub struct ControlAnchor {
    pub vml: bool,
    pub drawing: bool,
    pub shape: String,
    /// Row/column identities of both corners.
    pub cells: [usize; 4],
    /// Corner offsets and original edges, in points (including fractional EMUs).
    pub offsets: [f64; 4],
    pub points: [f64; 4],
    /// Points per VML pixel; Excel can save anchors at the display DPI.
    pub pixel_size: f64,
    pub moves: bool,
    pub sizes: bool,
}
fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn children(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn child<'a>(e: &'a Element, name: &str) -> Option<&'a Element> {
    children(e).find(|c| c.namespace == e.namespace && local(c) == name)
}
fn text(e: &Element) -> String {
    e.children
        .iter()
        .filter_map(|n| match n {
            Node::Text(t, _) | Node::Cdata(t) => Some(t.as_str()),
            _ => None,
        })
        .collect()
}
fn parse(bytes: &[u8], vml: bool) -> Result<Element, String> {
    if vml {
        return note_vml::parse(bytes);
    }
    xml::parse(&office_xml::decode(bytes)?, None, None)?
        .nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .ok_or("Missing control XML root".into())
}
fn serialize(e: &Element) -> Result<Vec<u8>, String> {
    let mut result = String::new();
    structured::serialize_xml_pretty(
        e,
        false,
        false,
        structured::xml::Escaping::Unicode,
        &mut result,
    )
    .map_err(|_| LIMIT)?;
    Ok(result.into_bytes())
}
fn modern(e: &Element, name: &str) -> bool {
    matches!(e.namespace.as_str(), MAIN | STRICT) && local(e) == name
}
fn formula_field(vml: bool, name: &str) -> bool {
    if vml {
        matches!(name, "FmlaLink" | "FmlaRange" | "FmlaTxbx" | "FmlaGroup")
    } else {
        matches!(name, "fmlaLink" | "fmlaRange" | "fmlaTxbx" | "fmlaGroup")
    }
}
fn flag(e: &Element, name: &str) -> Result<bool, String> {
    match attr(e, name) {
        None | Some("0" | "false") => Ok(false),
        Some("1" | "true") => Ok(true),
        _ => Err("Invalid control anchor flag".into()),
    }
}
fn vml_flag(e: &Element, name: &str) -> bool {
    // Excel's VML controls use absent=true and empty=false. This differs from
    // the schema's general-purpose default (also handled by LibreOffice).
    children(e)
        .find(|c| c.namespace == EXCEL && local(c) == name)
        .is_none_or(|c| {
            matches!(
                text(c).trim().to_ascii_lowercase().as_str(),
                "1" | "t" | "true"
            )
        })
}
fn vml_pixel_size(
    e: &Element,
    a: [i64; 8],
    modern: Option<&ControlAnchor>,
    sheet: &Sheet<String>,
) -> f64 {
    let cells = [a[2] as usize, a[0] as usize, a[6] as usize, a[4] as usize];
    let offsets = if let Some(modern) = modern.filter(|m| m.cells == cells) {
        Some(modern.offsets)
    } else {
        // Legacy-only controls can describe the same edges in physical CSS units.
        let point = |name: &str| -> Option<f64> {
            let v = attr(e, "style")?
                .split(';')
                .filter_map(|d| d.split_once(':'))
                .find(|(k, _)| k.trim() == name)?
                .1
                .trim();
            v.strip_suffix("pt")
                .unwrap_or(v)
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
        };
        (|| {
            let x = point("margin-left").or_else(|| point("left"))?;
            let y = point("margin-top").or_else(|| point("top"))?;
            let first = note_vml::origin(sheet, cells[0], cells[1]);
            let last = note_vml::origin(sheet, cells[2], cells[3]);
            Some([
                x - first.0,
                y - first.1,
                x + point("width")? - last.0,
                y + point("height")? - last.1,
            ])
        })()
    };
    if let Some(offsets) = offsets {
        let pixels = [a[1], a[3], a[5], a[7]];
        if let Some(i) = (0..4)
            .max_by_key(|i| pixels[*i].unsigned_abs())
            .filter(|i| pixels[*i] != 0)
        {
            let scale = offsets[i] / pixels[i] as f64;
            if scale.is_finite()
                && scale > 0.
                && (0..4).all(|i| (offsets[i] - pixels[i] as f64 * scale).abs() < 1e-4)
            {
                return scale;
            }
        }
    }
    0.75
}

fn values(e: &Element, vml: bool) -> Result<Option<[i64; 8]>, String> {
    if vml {
        return note_vml::anchor_values(e);
    }
    let mut values = [0; 8];
    for (corner, name) in [(0, "from"), (1, "to")] {
        let e = child(e, name).ok_or("Missing control anchor corner")?;
        for (i, name) in ["col", "colOff", "row", "rowOff"].into_iter().enumerate() {
            values[corner * 4 + i] = children(e)
                .find(|c| matches!(c.namespace.as_str(), XDR | XDR_STRICT) && local(c) == name)
                .ok_or("Missing control anchor coordinate")
                .and_then(|c| {
                    text(c)
                        .parse::<i64>()
                        .map_err(|_| "Invalid control anchor coordinate")
                })?;
        }
    }
    Ok(Some(values))
}
impl ControlAnchor {
    pub(super) fn capture(
        shape: String,
        vml: bool,
        a: [i64; 8],
        sheet: &Sheet<String>,
        moves: bool,
        sizes: bool,
        pixel_size: f64,
    ) -> Result<Self, String> {
        let scale = if vml { pixel_size } else { 1. / 12700. };
        let cells = [a[2] as usize, a[0] as usize, a[6] as usize, a[4] as usize];
        let offsets = [
            a[1] as f64 * scale,
            a[3] as f64 * scale,
            a[5] as f64 * scale,
            a[7] as f64 * scale,
        ];
        let first = note_vml::origin(sheet, cells[0], cells[1]);
        let last = note_vml::origin(sheet, cells[2], cells[3]);
        let anchor = Self {
            shape,
            vml,
            drawing: false,
            cells,
            offsets,
            points: [
                first.0 + offsets[0],
                first.1 + offsets[1],
                last.0 + offsets[2],
                last.1 + offsets[3],
            ],
            pixel_size,
            moves,
            sizes,
        };
        if !anchor.valid() {
            return Err("Invalid control anchor".into());
        }
        Ok(anchor)
    }
    fn valid(&self) -> bool {
        self.pixel_size.is_finite()
            && self.pixel_size > 0.
            && !(self.vml && self.drawing)
            && !self.shape.is_empty()
            && self
                .cells
                .iter()
                .enumerate()
                .all(|(i, n)| *n < if i % 2 == 0 { 1_048_576 } else { 16_384 })
            && self
                .offsets
                .iter()
                .chain(&self.points)
                .all(|n| n.is_finite())
    }
    pub(super) fn placement(&self, sheet: &Sheet<String>) -> ([f64; 4], [i64; 8]) {
        let first = note_vml::origin(sheet, self.cells[0], self.cells[1]);
        let last = note_vml::origin(sheet, self.cells[2], self.cells[3]);
        let now = [
            first.0 + self.offsets[0],
            first.1 + self.offsets[1],
            last.0 + self.offsets[2],
            last.1 + self.offsets[3],
        ];
        let displacement = if self.moves {
            [now[0] - self.points[0], now[1] - self.points[1]]
        } else {
            [0., 0.]
        };
        let extent = if self.sizes {
            [
                (now[2] - now[0]) - (self.points[2] - self.points[0]),
                (now[3] - now[1]) - (self.points[3] - self.points[1]),
            ]
        } else {
            [0., 0.]
        };
        let target = [
            self.points[0] + displacement[0],
            self.points[1] + displacement[1],
            self.points[2] + displacement[0] + extent[0],
            self.points[3] + displacement[1] + extent[1],
        ];
        let scale = if self.vml {
            self.pixel_size
        } else {
            1. / 12700.
        };
        let mut values = [0; 8];
        for i in 0..4 {
            let mut cell = self.cells[i ^ 1] as i64;
            let mut offset = self.offsets[i];
            if (target[i] - now[i]).abs() > 1e-9 {
                let located = note_vml::locate(sheet, i % 2 == 0, target[i]);
                cell = located.0;
                offset = located.1 * 0.75;
            }
            values[i * 2] = cell;
            values[i * 2 + 1] = (offset / scale).round() as i64;
        }
        (target, values)
    }
}
impl ControlState {
    pub(super) fn valid(&self) -> bool {
        let has_shape = |id: &str| self.anchors.iter().any(|a| {
            (a.vml && a.shape == id) || (!a.vml && !a.drawing
                && id.strip_prefix("_x0000_s") == Some(a.shape.as_str()))
        });
        self.spinners.iter().all(|(id,value)| has_shape(id) && (i64::from(i32::MIN)..=i64::from(u32::MAX)).contains(value))
            && self.lists.iter().all(|(id, indices)| has_shape(id) && indices.iter().all(|i| *i > 0) && indices.windows(2).all(|p| p[0] < p[1]))
            && self.radios.iter().all(|(group, selected)|
            (group == "default" || has_shape(group)) && has_shape(selected))
            && self.anchors.iter().all(ControlAnchor::valid)
            && self.checks.keys().all(|id| {
                self.anchors.iter().any(|a| {
                    (a.vml && &a.shape == id)
                        || (!a.vml
                            && !a.drawing
                            && id.strip_prefix("_x0000_s") == Some(a.shape.as_str()))
                })
            })
            && self.formulas.iter().all(|f| {
                formula_field(f.vml, &f.field) && !f.part.is_empty() && (f.vml == f.shape.is_some())
            })
    }
    fn scan(
        &mut self,
        e: &Element,
        part: &str,
        vml: bool,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        *work = work.checked_sub(128).ok_or(LIMIT)?;
        if !vml && modern(e, "control") {
            let shape = attr(e, "shapeId").ok_or("Missing control shape ID")?;
            if let Some(anchor) = child(e, "controlPr").and_then(|e| child(e, "anchor")) {
                if let Some(a) = values(anchor, false)? {
                    self.anchors.push(ControlAnchor::capture(
                        shape.into(),
                        false,
                        a,
                        sheet,
                        flag(anchor, "moveWithCells")?,
                        flag(anchor, "sizeWithCells")?,
                        0.75,
                    )?);
                }
            }
        }
        if !vml && e.namespace == PROPS && local(e) == "formControlPr" {
            for (field, formula) in &e.attrs {
                if formula_field(false, field) {
                    self.formulas.push(ControlFormula {
                        vml: false,
                        part: part.into(),
                        shape: None,
                        field: field.clone(),
                        formula: formula.clone(),
                    });
                }
            }
        }
        if vml && e.namespace == VML {
            if let Some(client) = children(e).find(|c| {
                c.namespace == EXCEL
                    && local(c) == "ClientData"
                    && attr(c, "ObjectType").is_some_and(|t| t != "Note")
            }) {
                let shape = attr(e, "id").ok_or("Missing VML control ID")?;
                if let Some(a) = values(e, true)? {
                    let modern = shape.strip_prefix("_x0000_s").and_then(|id| {
                        self.anchors
                            .iter()
                            .find(|a| !a.vml && !a.drawing && a.shape == id)
                    });
                    let scale = vml_pixel_size(e, a, modern, sheet);
                    self.anchors.push(ControlAnchor::capture(
                        shape.into(),
                        true,
                        a,
                        sheet,
                        modern.map_or_else(|| vml_flag(client, "MoveWithCells"), |m| m.moves),
                        modern.map_or_else(|| vml_flag(client, "SizeWithCells"), |m| m.sizes),
                        scale,
                    )?);
                }
                for field in children(client) {
                    if field.namespace == EXCEL && formula_field(true, local(field)) {
                        self.formulas.push(ControlFormula {
                            vml: true,
                            part: part.into(),
                            shape: Some(shape.into()),
                            field: local(field).into(),
                            formula: text(field),
                        });
                    }
                }
            }
        }
        for c in children(e) {
            self.scan(c, part, vml, sheet, work)?;
        }
        Ok(())
    }
    pub fn read(
        sheet: &Sheet<String>,
        book: &Workbook,
        work: &mut usize,
    ) -> Result<Option<Self>, String> {
        if sheet.controls.is_none() && sheet.legacy_drawing.is_none() {
            return Ok(None);
        }
        let mut state = Self::default();
        let legacy = sheet
            .legacy_drawing
            .as_ref()
            .map(|(id, _)| book.vml_drawings.get(id).ok_or("Missing control VML graph"))
            .transpose()?;
        for (vml, graph) in [
            (false, sheet.controls.as_deref()),
            (true, legacy.map(Arc::as_ref)),
        ] {
            let Some(graph) = graph else { continue };
            for (part, (kind, bytes)) in &graph.parts {
                if part != &graph.root
                    && (vml || kind != "application/vnd.ms-excel.controlproperties+xml")
                {
                    continue;
                }
                *work = work
                    .checked_sub(bytes.len().saturating_mul(16))
                    .ok_or(LIMIT)?;
                state.scan(&parse(bytes, vml)?, part, vml, sheet, work)?;
            }
        }
        state.read_drawings(sheet, work)?;
        Ok(Some(state))
    }
    fn update(
        &self,
        e: &mut Element,
        part: &str,
        vml: bool,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<bool, String> {
        *work = work
            .checked_sub(128 + self.anchors.len() + self.formulas.len())
            .ok_or(LIMIT)?;
        let mut changed = false;
        if !vml && modern(e, "control") {
            let shape = attr(e, "shapeId").unwrap_or("");
            if let Some(anchor) = self
                .anchors
                .iter()
                .find(|a| !a.vml && !a.drawing && a.shape == shape)
            {
                for n in &mut e.children {
                    let Node::Element(pr) = n else { continue };
                    if !modern(pr, "controlPr") {
                        continue;
                    }
                    for n in &mut pr.children {
                        let Node::Element(node) = n else { continue };
                        if !modern(node, "anchor") {
                            continue;
                        }
                        let (_, a) = anchor.placement(sheet);
                        if values(node, false)? != Some(a) {
                            for (corner, name) in [(0, "from"), (1, "to")] {
                                for n in &mut node.children {
                                    let Node::Element(point) = n else { continue };
                                    if !modern(point, name) {
                                        continue;
                                    }
                                    for n in &mut point.children {
                                        let Node::Element(value) = n else { continue };
                                        if !matches!(value.namespace.as_str(), XDR | XDR_STRICT) {
                                            continue;
                                        }
                                        if let Some(i) = ["col", "colOff", "row", "rowOff"]
                                            .iter()
                                            .position(|name| *name == local(value))
                                        {
                                            set_text(value, a[corner * 4 + i].to_string());
                                        }
                                    }
                                }
                            }
                            changed = true;
                        }
                    }
                }
            }
        }
        if !vml && e.namespace == PROPS && local(e) == "formControlPr" {
            for (field, value) in &mut e.attrs {
                if let Some(f) = self
                    .formulas
                    .iter()
                    .find(|f| !f.vml && f.part == part && f.field == *field)
                {
                    if *value != f.formula {
                        *value = f.formula.clone();
                        changed = true;
                    }
                }
            }
        }
        if vml && e.namespace == VML {
            let shape = attr(e, "id").unwrap_or("").to_owned();
            if let Some(anchor) = self.anchors.iter().find(|a| a.vml && a.shape == shape) {
                let (target, a) = anchor.placement(sheet);
                if values(e, true)? != Some(a) {
                    for n in &mut e.children {
                        let Node::Element(client) = n else { continue };
                        if client.namespace != EXCEL || local(client) != "ClientData" {
                            continue;
                        }
                        for n in &mut client.children {
                            if let Node::Element(node) = n {
                                if node.namespace == EXCEL && local(node) == "Anchor" {
                                    set_text(
                                        node,
                                        a.iter().map(i64::to_string).collect::<Vec<_>>().join(", "),
                                    );
                                }
                            }
                        }
                    }
                    changed = true;
                }
                let mut offset = (target[0] - anchor.points[0], target[1] - anchor.points[1]);
                let mut extent = (
                    (target[2] - target[0]) - (anchor.points[2] - anchor.points[0]),
                    (target[3] - target[1]) - (anchor.points[3] - anchor.points[1]),
                );
                for n in [&mut offset.0, &mut offset.1, &mut extent.0, &mut extent.1] {
                    if n.abs() < 1e-9 {
                        *n = 0.;
                    }
                }
                if offset != (0., 0.) || extent != (0., 0.) {
                    note_vml::shift_style(e, offset, extent)?;
                    changed = true;
                }
            }
            for n in &mut e.children {
                let Node::Element(client) = n else { continue };
                if client.namespace != EXCEL || local(client) != "ClientData" {
                    continue;
                }
                for n in &mut client.children {
                    let Node::Element(node) = n else { continue };
                    if node.namespace != EXCEL {
                        continue;
                    }
                    if let Some(f) = self.formulas.iter().find(|f| {
                        f.vml
                            && f.part == part
                            && f.shape.as_deref() == Some(&shape)
                            && f.field == local(node)
                    }) {
                        if text(node) != f.formula {
                            set_text(node, f.formula.clone());
                            changed = true;
                        }
                    }
                }
            }
        }
        for n in &mut e.children {
            if let Node::Element(child) = n {
                changed |= self.update(child, part, vml, sheet, work)?;
            }
        }
        Ok(changed)
    }
    pub(super) fn apply(
        &self,
        graph: &mut Drawing,
        vml: bool,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        if !self.valid() {
            return Err("Invalid control metadata".into());
        }
        if !self.anchors.iter().any(|a| !a.drawing && a.vml == vml)
            && !self.formulas.iter().any(|f| f.vml == vml)
        {
            return Ok(());
        }
        for (part, (kind, bytes)) in &mut graph.parts {
            if part != &graph.root
                && (vml || kind != "application/vnd.ms-excel.controlproperties+xml")
            {
                continue;
            }
            *work = work
                .checked_sub(bytes.len().saturating_mul(16))
                .ok_or(LIMIT)?;
            let mut root = parse(bytes, vml)?;
            if self.update(&mut root, part, vml, sheet, work)? {
                *bytes = std::sync::Arc::new(serialize(&root)?);
            }
        }
        Ok(())
    }
}
fn set_text(e: &mut Element, value: String) {
    e.children = vec![Node::Text(value, None)];
    e.self_closing = false;
}

fn compat_shape(e: &Element) -> Option<&str> {
    if e.namespace == "http://schemas.microsoft.com/office/drawing/2010/main"
        && local(e) == "compatExt"
    {
        return attr(e, "spid");
    }
    children(e).find_map(compat_shape)
}
fn drawing_anchor(e: &Element) -> bool {
    matches!(e.namespace.as_str(), XDR | XDR_STRICT)
        && matches!(local(e), "oneCellAnchor" | "twoCellAnchor")
}
fn drawing_values(e: &Element, sheet: &Sheet<String>) -> Result<[i64; 8], String> {
    if local(e) == "twoCellAnchor" {
        return values(e, false)?.ok_or("Missing control drawing anchor".into());
    }
    let from = child(e, "from").ok_or("Missing drawing anchor start")?;
    let ext = child(e, "ext").ok_or("Missing drawing anchor extent")?;
    let mut a = [0; 8];
    for (i, name) in ["col", "colOff", "row", "rowOff"].into_iter().enumerate() {
        a[i] = child(from, name)
            .ok_or("Missing drawing coordinate")
            .and_then(|e| {
                text(e)
                    .parse::<i64>()
                    .map_err(|_| "Invalid drawing coordinate")
            })?;
    }
    if !(0..16_384).contains(&a[0]) || !(0..1_048_576).contains(&a[2]) {
        return Err("Invalid control drawing cell".into());
    }
    let origin = note_vml::origin(sheet, a[2] as usize, a[0] as usize);
    for (i, name) in [(0, "cx"), (1, "cy")] {
        let size = attr(ext, name)
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or("Invalid control drawing extent")?;
        let point =
            if i == 0 { origin.0 } else { origin.1 } + (a[i * 2 + 1] as f64 + size as f64) / 12700.;
        let (cell, pixels) = note_vml::locate(sheet, i == 0, point);
        a[4 + i * 2] = cell;
        a[5 + i * 2] = (pixels * 0.75 * 12700.).round() as i64;
    }
    Ok(a)
}
// Shape transforms duplicate the anchor's physical position and extent. Update
// only the top-level transform; group children use their own coordinate system.
fn shift_drawing_transform(
    e: &mut Element,
    before: [f64; 4],
    after: [f64; 4],
) -> Result<bool, String> {
    const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
    const DRAWING_STRICT: &str = "http://purl.oclc.org/ooxml/drawingml/main";
    let delta = [
        after[0] - before[0],
        after[1] - before[1],
        (after[2] - after[0]) - (before[2] - before[0]),
        (after[3] - after[1]) - (before[3] - before[1]),
    ];
    let delta = delta.map(|d| (d * 12700.).round() as i64);
    if delta == [0; 4] {
        return Ok(false);
    }
    let mut changed = false;
    for n in &mut e.children {
        let Node::Element(shape) = n else { continue };
        if shape.namespace == "http://schemas.openxmlformats.org/markup-compatibility/2006"
            && matches!(local(shape), "AlternateContent" | "Choice" | "Fallback")
        {
            changed |= shift_drawing_transform(shape, before, after)?;
            continue;
        }
        if !matches!(shape.namespace.as_str(), XDR | XDR_STRICT)
            || !matches!(
                local(shape),
                "sp" | "pic" | "grpSp" | "graphicFrame" | "cxnSp"
            )
        {
            continue;
        }
        for n in &mut shape.children {
            let Node::Element(pr) = n else { continue };
            let transforms = if local(pr) == "xfrm" {
                vec![pr]
            } else if matches!(local(pr), "spPr" | "grpSpPr") {
                pr.children
                    .iter_mut()
                    .filter_map(|n| match n {
                        Node::Element(e) if local(e) == "xfrm" => Some(e),
                        _ => None,
                    })
                    .collect()
            } else {
                vec![]
            };
            for transform in transforms {
                if !matches!(
                    transform.namespace.as_str(),
                    DRAWING | DRAWING_STRICT | XDR | XDR_STRICT
                ) {
                    continue;
                }
                // Excel's hidden VML compatibility shapes carry a zero-filled
                // placeholder, not an additional physical placement.
                let zero = |name: &str, keys: [&str; 2]| {
                    children(transform)
                        .find(|e| {
                            matches!(e.namespace.as_str(), DRAWING | DRAWING_STRICT)
                                && local(e) == name
                        })
                        .is_some_and(|e| {
                            keys.iter().all(|key| {
                                attr(e, key).and_then(|v| v.parse::<i64>().ok()) == Some(0)
                            })
                        })
                };
                if zero("off", ["x", "y"]) && zero("ext", ["cx", "cy"]) {
                    continue;
                }
                for n in &mut transform.children {
                    let Node::Element(edge) = n else { continue };
                    if !matches!(edge.namespace.as_str(), DRAWING | DRAWING_STRICT) {
                        continue;
                    }
                    let keys = match local(edge) {
                        "off" => [("x", 0), ("y", 1)],
                        "ext" => [("cx", 2), ("cy", 3)],
                        _ => continue,
                    };
                    for (key, i) in keys {
                        if delta[i] == 0 {
                            continue;
                        }
                        if let Some((_, value)) = edge.attrs.iter_mut().find(|(k, _)| k == key) {
                            let old = value
                                .parse::<i64>()
                                .map_err(|_| "Invalid control drawing transform")?;
                            let next = old
                                .checked_add(delta[i])
                                .ok_or("Invalid control drawing transform")?;
                            *value = (if i >= 2 { next.max(0) } else { next }).to_string();
                            changed = true;
                        }
                    }
                }
            }
        }
    }
    Ok(changed)
}

impl ControlState {
    fn read_drawings(&mut self, sheet: &Sheet<String>, work: &mut usize) -> Result<(), String> {
        let previous = self
            .anchors
            .iter()
            .filter(|a| a.drawing)
            .cloned()
            .collect::<Vec<_>>();
        self.anchors.retain(|a| !a.drawing);
        if let Some(graph) = &sheet.drawing {
            let (_, bytes) = graph.parts.get(&graph.root).ok_or("Missing drawing root")?;
            *work = work
                .checked_sub(bytes.len().saturating_mul(16))
                .ok_or(LIMIT)?;
            self.scan_drawing(&parse(bytes, false)?, "drawing", &previous, sheet, work)?;
        }
        Ok(())
    }
    fn scan_drawing(
        &mut self,
        e: &Element,
        path: &str,
        previous: &[ControlAnchor],
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        *work = work.checked_sub(128 + self.anchors.len()).ok_or(LIMIT)?;
        if drawing_anchor(e) && compat_shape(e).is_some() {
            let edit = attr(e, "editAs").unwrap_or(if local(e) == "oneCellAnchor" {
                "oneCell"
            } else {
                "twoCell"
            });
            if !matches!(edit, "absolute" | "oneCell" | "twoCell") {
                return Err("Invalid control drawing behavior".into());
            }
            let a = drawing_values(e, sheet)?;
            let mut anchor = ControlAnchor::capture(
                path.into(),
                false,
                a,
                sheet,
                edit != "absolute",
                edit == "twoCell",
                0.75,
            )?;
            if local(e) == "oneCellAnchor" {
                let ext = child(e, "ext").ok_or("Missing control drawing extent")?;
                let end = note_vml::origin(sheet, anchor.cells[2], anchor.cells[3]);
                for (i, name) in [(0, "cx"), (1, "cy")] {
                    let size = attr(ext, name)
                        .and_then(|v| v.parse::<u64>().ok())
                        .ok_or("Invalid control drawing extent")?;
                    anchor.points[i + 2] = anchor.points[i] + size as f64 / 12700.;
                    anchor.offsets[i + 2] =
                        anchor.points[i + 2] - if i == 0 { end.0 } else { end.1 };
                }
            }
            anchor.drawing = true;
            if let Some(old) = previous
                .iter()
                .find(|a| a.shape == path || Some(a.shape.as_str()) == compat_shape(e))
            {
                anchor = old.clone();
                anchor.shape = path.into();
            }
            self.anchors.push(anchor);
        }
        for (index, c) in children(e).enumerate() {
            self.scan_drawing(c, &format!("{path}/{index}"), previous, sheet, work)?;
        }
        Ok(())
    }
    fn update_drawing(
        &self,
        e: &mut Element,
        path: &str,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<bool, String> {
        *work = work.checked_sub(128 + self.anchors.len()).ok_or(LIMIT)?;
        let mut changed = false;
        if drawing_anchor(e) {
            if let Some(anchor) = self.anchors.iter().find(|a| a.drawing && a.shape == path) {
                let one = local(e) == "oneCellAnchor";
                let original = drawing_values(e, sheet)?;
                let (target, a) = anchor.placement(sheet);
                // One-cell drawings describe their far edge by an extent, not a grid identity.
                if if one {
                    original[..4] != a[..4]
                } else {
                    original != a
                } {
                    for n in &mut e.children {
                        let Node::Element(point) = n else { continue };
                        let corner = match local(point) {
                            "from" => 0,
                            "to" if !one => 1,
                            _ => continue,
                        };
                        if !matches!(point.namespace.as_str(), XDR | XDR_STRICT) {
                            continue;
                        }
                        for n in &mut point.children {
                            let Node::Element(value) = n else { continue };
                            if !matches!(value.namespace.as_str(), XDR | XDR_STRICT) {
                                continue;
                            }
                            if let Some(i) = ["col", "colOff", "row", "rowOff"]
                                .iter()
                                .position(|name| *name == local(value))
                            {
                                set_text(value, a[corner * 4 + i].to_string());
                            }
                        }
                    }
                    changed = true;
                }
                changed |= shift_drawing_transform(e, anchor.points, target)?;
                if one {
                    for n in &mut e.children {
                        let Node::Element(ext) = n else { continue };
                        if !matches!(ext.namespace.as_str(), XDR | XDR_STRICT)
                            || local(ext) != "ext"
                        {
                            continue;
                        }
                        for (k, v) in &mut ext.attrs {
                            let size = match k.as_str() {
                                "cx" => Some(target[2] - target[0]),
                                "cy" => Some(target[3] - target[1]),
                                _ => None,
                            };
                            if let Some(size) = size {
                                let size = (size * 12700.).round().max(0.) as u64;
                                if v.parse::<u64>().ok() != Some(size) {
                                    *v = size.to_string();
                                    changed = true;
                                }
                            }
                        }
                    }
                }
            }
        }
        for (index, c) in e
            .children
            .iter_mut()
            .filter_map(|n| {
                if let Node::Element(e) = n {
                    Some(e)
                } else {
                    None
                }
            })
            .enumerate()
        {
            changed |= self.update_drawing(c, &format!("{path}/{index}"), sheet, work)?;
        }
        Ok(changed)
    }
    pub(super) fn apply_drawing(
        &self,
        graph: &mut Drawing,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        if !self.valid() {
            return Err("Invalid control metadata".into());
        }
        for (part, (_, bytes)) in &mut graph.parts {
            if part == &graph.root && self.anchors.iter().any(|a| a.drawing) {
                *work = work
                    .checked_sub(bytes.len().saturating_mul(16))
                    .ok_or(LIMIT)?;
                let mut root = parse(bytes, false)?;
                if self.update_drawing(&mut root, "drawing", sheet, work)? {
                    *bytes = std::sync::Arc::new(serialize(&root)?);
                }
            }
        }
        Ok(())
    }
}
