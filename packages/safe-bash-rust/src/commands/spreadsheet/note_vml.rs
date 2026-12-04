//! VML graphs are shared workbook resources; notes retain their own shape identity.
use super::{
    Drawing,
    model::{Sheet, Workbook},
};
use crate::commands::{
    archive::{base64_encode, office_xml, sha256_bytes},
    structured,
};
use office_package_rust::xml::{self, Element, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
const LIMIT: &str = "Note drawing exceeds its limit";
const VML: &str = "urn:schemas-microsoft-com:vml";
const EXCEL: &str = "urn:schemas-microsoft-com:office:excel";

#[derive(Clone)]
pub struct NoteVml {
    pub drawing: String,
    pub shape: usize,
    /// Source cell's left/top in points, independent of subsequent grid moves.
    pub origin: (f64, f64),
    pub anchor: Option<NoteAnchor>,
}

#[derive(Clone)]
pub struct NoteAnchor {
    /// Cell and corner identities follow structural edits independently.
    pub cell: (usize, usize),
    pub cells: [usize; 4],
    /// Original anchor edges in points: left, top, right, bottom.
    pub points: [f64; 4],
    /// Pixel offsets rebound at an explicit cell transfer, before rounding for VML.
    pub offsets: Option<[f64; 4]>,
    /// Fixed-position displacement from the original drawing, in points.
    pub translation: Option<[f64; 2]>,
}
impl NoteAnchor {
    pub(super) fn map(&mut self, mut point: impl FnMut((usize, usize)) -> (usize, usize)) {
        self.cell = point(self.cell);
        for i in [0, 2] {
            (self.cells[i], self.cells[i + 1]) = point((self.cells[i], self.cells[i + 1]));
        }
    }
}
fn attr<'a>(el: &'a Element, name: &str) -> Option<&'a str> {
    el.attrs
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}
fn child<'a>(el: &'a Element, namespace: &str, name: &str) -> Option<&'a Element> {
    el.children.iter().find_map(|n| match n {
        Node::Element(e) if e.namespace == namespace && e.tag.rsplit(':').next() == Some(name) => {
            Some(e)
        }
        _ => None,
    })
}
fn text(el: &Element) -> String {
    el.children
        .iter()
        .filter_map(|n| match n {
            Node::Text(s, _) | Node::Cdata(s) => Some(s.as_str()),
            _ => None,
        })
        .collect()
}
/// Excel's VML textboxes may contain HTML void tags such as `<br>`.
/// Keep the source bytes in the graph; normalize only the parsed editing view.
pub(super) fn parse(bytes: &[u8]) -> Result<Element, String> {
    let source = office_xml::decode(bytes)?;
    let document = match xml::parse(&source, None, None) {
        Ok(document) => document,
        Err(original) => {
            let tokens = office_xml::tokens(&source)?;
            let mut stack: Vec<(&str, &[office_xml::Attribute<'_>], bool)> = Vec::new();
            let mut changes = Vec::new();
            let void = |name: &str| {
                matches!(
                    name.to_ascii_lowercase().as_str(),
                    "area"
                        | "base"
                        | "br"
                        | "col"
                        | "embed"
                        | "hr"
                        | "img"
                        | "input"
                        | "link"
                        | "meta"
                        | "param"
                        | "source"
                        | "track"
                        | "wbr"
                )
            };
            for token in &tokens {
                let namespace = |name: &str, attributes: &[office_xml::Attribute<'_>]| {
                    let key = name.split_once(':').map_or_else(
                        || "xmlns".to_owned(),
                        |(prefix, _)| format!("xmlns:{prefix}"),
                    );
                    let binding = attributes
                        .iter()
                        .chain(stack.iter().rev().flat_map(|(_, a, _)| a.iter()))
                        .find(|a| a.name == key)
                        .map_or("", |a| a.value);
                    office_xml::entities(binding)
                };
                let inside = stack.last().is_some_and(|(_, _, inside)| *inside);
                match token {
                    office_xml::Token::Start {
                        name,
                        empty,
                        body,
                        attributes,
                    } => {
                        let ns = namespace(name, attributes)?;
                        if inside
                            && void(name)
                            && matches!(ns.as_str(), "" | "http://www.w3.org/1999/xhtml")
                        {
                            if !empty {
                                changes.push((body - 1, body - 1, "/"));
                            }
                        } else if !empty {
                            stack.push((
                                name,
                                attributes,
                                inside || ns == VML && name.rsplit(':').next() == Some("textbox"),
                            ));
                        }
                    }
                    office_xml::Token::End(name, start) => {
                        let ns = namespace(name, &[])?;
                        if inside
                            && void(name)
                            && matches!(ns.as_str(), "" | "http://www.w3.org/1999/xhtml")
                        {
                            let end = start + source[*start..].find('>').ok_or(&original)? + 1;
                            changes.push((*start, end, ""));
                        } else if stack.pop().map(|(tag, _, _)| tag) != Some(name) {
                            return Err(original);
                        }
                    }
                    _ => (),
                }
            }
            if changes.is_empty() {
                return Err(original);
            }
            let mut normalized = String::with_capacity(source.len() + changes.len());
            let mut copied = 0;
            for (start, end, value) in changes {
                normalized.push_str(&source[copied..start]);
                normalized.push_str(value);
                copied = end;
            }
            normalized.push_str(&source[copied..]);
            xml::parse(&normalized, None, None)?
        }
    };
    document
        .nodes
        .into_iter()
        .find_map(|node| match node {
            Node::Element(el) => Some(el),
            _ => None,
        })
        .ok_or_else(|| "Missing note drawing root".into())
}

fn root(graph: &Drawing, work: &mut usize) -> Result<Element, String> {
    let bytes = &graph
        .parts
        .get(&graph.root)
        .ok_or("Missing note drawing root")?
        .1;
    *work = work
        .checked_sub(bytes.len().checked_mul(16).ok_or(LIMIT)?)
        .ok_or(LIMIT)?;
    let root = parse(bytes)?;
    let (dir, name) = graph.root.rsplit_once('/').unwrap_or(("", &graph.root));
    let rel_path = if dir.is_empty() {
        format!("_rels/{name}.rels")
    } else {
        format!("{dir}/_rels/{name}.rels")
    };
    let mut ids = BTreeSet::new();
    if let Some((_, bytes)) = graph.parts.get(&rel_path) {
        *work = work
            .checked_sub(bytes.len().saturating_mul(16))
            .ok_or(LIMIT)?;
        for node in &parse(bytes)?.children {
            if let Node::Element(e) = node
                && let Some(id) = attr(&e, "Id")
            {
                ids.insert(id.to_owned());
            }
        }
    }
    let mut pending = vec![(&root, BTreeMap::<String, String>::new())];
    while let Some((e, mut namespaces)) = pending.pop() {
        *work = work.checked_sub(128).ok_or(LIMIT)?;
        for (key, value) in &e.attrs {
            if let Some(prefix) = key.strip_prefix("xmlns:") {
                namespaces.insert(prefix.into(), value.clone());
            }
        }
        for (key, value) in &e.attrs {
            if let Some((prefix, local)) = key.split_once(':') {
                let namespace = namespaces.get(prefix).map(String::as_str);
                let reference = matches!(
                    namespace,
                    Some(
                        "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                            | "http://purl.oclc.org/ooxml/officeDocument/relationships"
                    )
                ) && matches!(local, "id" | "embed" | "link")
                    || namespace == Some("urn:schemas-microsoft-com:office:office")
                        && local == "relid";
                if reference && !ids.contains(value) {
                    return Err("Missing VML resource relationship".into());
                }
            }
        }
        for node in &e.children {
            if let Node::Element(child) = node {
                pending.push((child, namespaces.clone()));
            }
        }
    }
    Ok(root)
}
fn note_position(shape: &Element) -> Result<Option<(usize, usize)>, String> {
    if shape.namespace != VML || shape.tag.rsplit(':').next() != Some("shape") {
        return Ok(None);
    }
    let Some(client) =
        child(shape, EXCEL, "ClientData").filter(|e| attr(e, "ObjectType") == Some("Note"))
    else {
        return Ok(None);
    };
    let coord = |name, max| {
        let s = text(child(client, EXCEL, name).ok_or("Missing note drawing coordinate")?);
        s.trim()
            .parse::<usize>()
            .ok()
            .filter(|n| *n < max)
            .ok_or("Invalid note drawing coordinate")
    };
    Ok(Some((coord("Row", 1_048_576)?, coord("Column", 16_384)?)))
}
fn shapes(root: &Element) -> Result<Vec<((usize, usize), &Element)>, String> {
    let mut pending = vec![root];
    let mut found = Vec::new();
    while let Some(el) = pending.pop() {
        if let Some(position) = note_position(el)? {
            found.push((position, el));
        }
        pending.extend(el.children.iter().rev().filter_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        }));
    }
    Ok(found)
}
pub(super) fn origin(sheet: &Sheet<String>, row: usize, column: usize) -> (f64, f64) {
    let axis = |end: usize, default: f64, values: &BTreeMap<usize, super::model::Axis>| {
        end as f64 * default
            + values
                .range(..end)
                .map(|(_, a)| {
                    if a.hidden {
                        -default
                    } else {
                        a.size.unwrap_or(default) - default
                    }
                })
                .sum::<f64>()
    };
    (
        axis(
            column,
            sheet.default_column_width.unwrap_or(48.),
            &sheet.columns,
        ),
        axis(row, sheet.default_row_height.unwrap_or(15.), &sheet.rows),
    )
}

pub(super) fn anchor_values(shape: &Element) -> Result<Option<[i64; 8]>, String> {
    let Some(anchor) = child(shape, EXCEL, "ClientData").and_then(|c| child(c, EXCEL, "Anchor"))
    else {
        return Ok(None);
    };
    let values: [i64; 8] = text(anchor)
        .split(',')
        .map(|s| s.trim().parse::<i64>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid note drawing anchor")?
        .try_into()
        .map_err(|_| "Invalid note drawing anchor")?;
    for (i, maximum) in [(0, 16_384), (2, 1_048_576), (4, 16_384), (6, 1_048_576)] {
        if !(0..maximum).contains(&values[i]) {
            return Err("Invalid note drawing anchor".into());
        }
    }
    Ok(Some(values))
}

fn capture_anchor(
    shape: &Element,
    sheet: &Sheet<String>,
    cell: (usize, usize),
) -> Result<Option<NoteAnchor>, String> {
    let Some(a) = anchor_values(shape)? else {
        return Ok(None);
    };
    let first = origin(sheet, a[2] as usize, a[0] as usize);
    let last = origin(sheet, a[6] as usize, a[4] as usize);
    Ok(Some(NoteAnchor {
        cell,
        cells: [a[2] as usize, a[0] as usize, a[6] as usize, a[4] as usize],
        points: [
            first.0 + a[1] as f64 * 0.75,
            first.1 + a[3] as f64 * 0.75,
            last.0 + a[5] as f64 * 0.75,
            last.1 + a[7] as f64 * 0.75,
        ],
        offsets: None,
        translation: None,
    }))
}

fn flag(client: &Element, name: &str) -> bool {
    child(client, EXCEL, name).is_some_and(|e| {
        !matches!(
            text(e).trim().to_ascii_lowercase().as_str(),
            "false" | "f" | "0"
        )
    })
}

// Recover a cell/pixel anchor from a physical edge without scanning blank rows.
pub(super) fn locate(sheet: &Sheet<String>, column: bool, point: f64) -> (i64, f64) {
    let (default, values, maximum) = if column {
        (
            sheet.default_column_width.unwrap_or(48.),
            &sheet.columns,
            16_384usize,
        )
    } else {
        (
            sheet.default_row_height.unwrap_or(15.),
            &sheet.rows,
            1_048_576usize,
        )
    };
    let (mut index, mut position) = (0usize, 0.);
    if point < 0. {
        return (0, point / 0.75);
    }
    for (&at, axis) in values {
        let end = position + (at - index) as f64 * default;
        if point < end && default > 0. {
            let skip = ((point - position) / default).floor() as usize;
            return (
                (index + skip) as i64,
                (point - position - skip as f64 * default) / 0.75,
            );
        }
        position = end;
        let size = if axis.hidden {
            0.
        } else {
            axis.size.unwrap_or(default)
        };
        if point < position + size || at == maximum - 1 {
            return (at as i64, (point - position) / 0.75);
        }
        position += size;
        index = at + 1;
    }
    let skip = if default > 0. {
        ((point - position) / default).floor().max(0.) as usize
    } else {
        0
    };
    let at = index.saturating_add(skip).min(maximum - 1);
    (
        at as i64,
        (point - position - (at as f64 - index as f64) * default) / 0.75,
    )
}
pub(super) fn attach(
    sheet: &mut Sheet<String>,
    book: &mut Workbook,
    graph: Drawing,
    work: &mut usize,
) -> Result<(), String> {
    if !graph.is_vml() {
        return Err("Invalid VML drawing relationship".into());
    }
    let encoded = mcp_protocol_rust::json::stringify(&graph.json());
    *work = work.checked_sub(encoded.len()).ok_or(LIMIT)?;
    let key = base64_encode(&sha256_bytes(encoded.as_bytes()));
    let root = root(&graph, work)?;
    let shapes = shapes(&root)?;
    let mut by_cell = BTreeMap::new();
    for (index, (cell, _)) in shapes.iter().enumerate() {
        if by_cell.insert(*cell, index).is_some() {
            return Err("Duplicate note drawing cell".into());
        }
    }
    let mut owned = Vec::new();
    for i in 0..sheet.comments.len() {
        let note = &sheet.comments[i];
        let Some(&shape) = by_cell.get(&(note.row, note.column)) else {
            continue;
        };
        let origin = origin(sheet, note.row, note.column);
        sheet.comments[i].vml = Some(NoteVml {
            drawing: key.clone(),
            shape,
            origin,
            anchor: capture_anchor(shapes[shape].1, sheet, (note.row, note.column))?,
        });
        owned.push(shape);
    }
    sheet.legacy_drawing = Some((key.clone(), owned));
    book.vml_drawings.insert(key, Arc::new(graph));
    Ok(())
}

pub(super) fn validate(
    sheets: &[Sheet<String>],
    book: &Workbook,
    work: &mut usize,
) -> Result<(), String> {
    let mut counts = BTreeMap::new();
    for (key, graph) in &book.vml_drawings {
        counts.insert(key, shapes(&root(graph, work)?)?.len());
    }
    for sheet in sheets {
        if sheet.control_state.as_ref().is_some_and(|s| !s.valid()) {
            return Err("Invalid control metadata".into());
        }
        if sheet.controls.as_ref().is_some_and(|d| !d.is_controls()) {
            return Err("Invalid worksheet control graph".into());
        }
        if sheet
            .drawing
            .as_ref()
            .is_some_and(|d| d.is_vml() || d.is_controls())
        {
            return Err("VML cannot replace DrawingML".into());
        }
        if let Some((key, owned)) = &sheet.legacy_drawing {
            let count = *counts.get(key).ok_or("Missing legacy drawing graph")?;
            let mut seen = BTreeSet::new();
            if owned.iter().any(|n| *n >= count || !seen.insert(n)) {
                return Err("Invalid legacy note drawing identity".into());
            }
        }
        for note in &sheet.comments {
            if let Some(vml) = &note.vml {
                if vml.shape
                    >= *counts
                        .get(&vml.drawing)
                        .ok_or("Missing note drawing graph")?
                    || !vml.origin.0.is_finite()
                    || !vml.origin.1.is_finite()
                    || vml.anchor.as_ref().is_some_and(|a| {
                        a.cell.0 >= 1_048_576
                            || a.cell.1 >= 16_384
                            || a.cells
                                .iter()
                                .enumerate()
                                .any(|(i, n)| *n >= if i % 2 == 0 { 1_048_576 } else { 16_384 })
                            || a.points.iter().any(|n| !n.is_finite())
                            || a.offsets.iter().flatten().any(|n| !n.is_finite())
                            || a.translation.iter().flatten().any(|n| !n.is_finite())
                    })
                {
                    return Err("Invalid note drawing identity".into());
                }
            }
        }
    }
    Ok(())
}

fn serialize(el: &Element) -> Result<Vec<u8>, String> {
    let mut out = String::new();
    structured::serialize_xml_pretty(
        el,
        false,
        false,
        structured::xml::Escaping::Unicode,
        &mut out,
    )
    .map_err(|_| LIMIT)?;
    Ok(out.into_bytes())
}
fn set_text(el: &mut Element, value: String) {
    el.children = vec![Node::Text(value, None)];
    el.self_closing = false;
}
impl NoteAnchor {
    fn placement(
        &self,
        a: [i64; 8],
        note: &super::model::Comment,
        sheet: &Sheet<String>,
        moves: bool,
        sizes: bool,
    ) -> ([f64; 4], [i64; 8]) {
        // The displacement fallback supports notes transferred by older saves.
        // New transfers bind both corners at the time of the operation.
        let dr = note.row as i64 - self.cell.0 as i64;
        let dc = note.column as i64 - self.cell.1 as i64;
        let mut mapped = a;
        for i in [0, 2] {
            mapped[i * 2] = (self.cells[i + 1] as i64 + dc).clamp(0, 16_383);
            mapped[i * 2 + 2] = (self.cells[i] as i64 + dr).clamp(0, 1_048_575);
        }
        let offsets = self
            .offsets
            .unwrap_or([a[1] as f64, a[3] as f64, a[5] as f64, a[7] as f64]);
        let first = origin(sheet, mapped[2] as usize, mapped[0] as usize);
        let last = origin(sheet, mapped[6] as usize, mapped[4] as usize);
        let now = [
            first.0 + offsets[0] * 0.75,
            first.1 + offsets[1] * 0.75,
            last.0 + offsets[2] * 0.75,
            last.1 + offsets[3] * 0.75,
        ];
        let mut offset = self.translation.unwrap_or([0., 0.]);
        if moves {
            offset = [now[0] - self.points[0], now[1] - self.points[1]];
        } else if dr != 0 || dc != 0 {
            let from = origin(sheet, self.cell.0, self.cell.1);
            let to = origin(sheet, note.row, note.column);
            offset[0] += to.0 - from.0;
            offset[1] += to.1 - from.1;
        }
        let extent = if sizes {
            [
                (now[2] - self.points[2]) - (now[0] - self.points[0]),
                (now[3] - self.points[3]) - (now[1] - self.points[1]),
            ]
        } else {
            [0., 0.]
        };
        let target = [
            self.points[0] + offset[0],
            self.points[1] + offset[1],
            self.points[2] + offset[0] + extent[0],
            self.points[3] + offset[1] + extent[1],
        ];
        for i in 0..4 {
            mapped[i * 2 + 1] = offsets[i].round() as i64;
            if (target[i] - now[i]).abs() > 1e-9 {
                let (cell, pixels) = locate(sheet, i % 2 == 0, target[i]);
                mapped[i * 2] = cell;
                mapped[i * 2 + 1] = pixels.round() as i64;
            }
        }
        (target, mapped)
    }
}

impl super::Spreadsheet {
    /// Freeze note geometry before cells move; structural axis edits instead
    /// map the existing bindings together with the grid.
    pub(super) fn transfer_note_drawings(
        &mut self,
        mut destination: impl FnMut((usize, usize, usize)) -> Option<(usize, usize, usize)>,
        work: &mut usize,
    ) -> Result<(), String> {
        let mut drawings = BTreeMap::new();
        let mut updates = Vec::new();
        for (s, sheet) in self.sheets.iter().enumerate() {
            for (i, note) in sheet.comments.iter().enumerate() {
                let from = (s, note.row, note.column);
                let Some(to) = destination(from).filter(|to| *to != from) else {
                    continue;
                };
                let Some(saved) = &note.vml else {
                    continue;
                };
                let Some(geometry) = &saved.anchor else {
                    continue;
                };
                if !drawings.contains_key(&saved.drawing) {
                    let graph = self
                        .options
                        .vml_drawings
                        .get(&saved.drawing)
                        .ok_or("Missing note drawing graph")?;
                    let root = root(graph, work)?;
                    drawings.insert(
                        saved.drawing.clone(),
                        shapes(&root)?
                            .into_iter()
                            .map(|(_, shape)| shape.clone())
                            .collect::<Vec<_>>(),
                    );
                }
                *work = work.checked_sub(512).ok_or(LIMIT)?;
                let shape = drawings
                    .get(&saved.drawing)
                    .and_then(|v| v.get(saved.shape))
                    .ok_or("Missing note drawing shape")?;
                let Some(a) = anchor_values(shape)? else {
                    continue;
                };
                let client =
                    child(shape, EXCEL, "ClientData").ok_or("Missing note drawing data")?;
                let (mut edges, _) = geometry.placement(
                    a,
                    note,
                    sheet,
                    flag(client, "MoveWithCells"),
                    flag(client, "SizeWithCells"),
                );
                let target = self
                    .sheets
                    .get(to.0)
                    .ok_or("Missing note destination sheet")?;
                let before = origin(sheet, note.row, note.column);
                let after = origin(target, to.1, to.2);
                for j in 0..4 {
                    edges[j] += if j % 2 == 0 {
                        after.0 - before.0
                    } else {
                        after.1 - before.1
                    };
                }
                let mut anchor = geometry.clone();
                anchor.cell = (to.1, to.2);
                let mut offsets = [0.; 4];
                for j in 0..4 {
                    let (cell, pixels) = locate(target, j % 2 == 0, edges[j]);
                    anchor.cells[j ^ 1] = cell as usize;
                    offsets[j] = pixels;
                }
                anchor.offsets = Some(offsets);
                anchor.translation =
                    Some([edges[0] - anchor.points[0], edges[1] - anchor.points[1]]);
                updates.push((s, i, anchor));
            }
        }
        for (s, i, anchor) in updates {
            self.sheets[s].comments[i].vml.as_mut().unwrap().anchor = Some(anchor);
        }
        Ok(())
    }
}

fn relocate(
    shape: &mut Element,
    note: &super::model::Comment,
    sheet: &Sheet<String>,
) -> Result<bool, String> {
    let old = note_position(shape)?.ok_or("Missing note drawing cell")?;
    let saved = note.vml.as_ref().ok_or("Missing note drawing identity")?;
    let client = child(shape, EXCEL, "ClientData").ok_or("Missing note drawing data")?;
    let moves = flag(client, "MoveWithCells");
    let sizes = flag(client, "SizeWithCells");
    let original_anchor = anchor_values(shape)?;
    let mut next_anchor = original_anchor;
    let mut offset = (0., 0.);
    let mut extent = (0., 0.);
    if let (Some(geometry), Some(a)) = (&saved.anchor, original_anchor) {
        let (target, mapped) = geometry.placement(a, note, sheet, moves, sizes);
        offset = (
            target[0] - geometry.points[0],
            target[1] - geometry.points[1],
        );
        extent = (
            (target[2] - target[0]) - (geometry.points[2] - geometry.points[0]),
            (target[3] - target[1]) - (geometry.points[3] - geometry.points[1]),
        );
        next_anchor = Some(mapped);
    } else if moves {
        let now = origin(sheet, note.row, note.column);
        offset = (now.0 - saved.origin.0, now.1 - saved.origin.1);
        if let Some(a) = &mut next_anchor {
            for i in [0, 4] {
                a[i] = (a[i] + note.column as i64 - old.1 as i64).clamp(0, 16_383);
            }
            for i in [2, 6] {
                a[i] = (a[i] + note.row as i64 - old.0 as i64).clamp(0, 1_048_575);
            }
        }
    }
    // Summing column widths can leave sub-pixel rounding noise even when an
    // edit translates both edges equally. Do not rewrite an unchanged size.
    for value in [&mut offset.0, &mut offset.1, &mut extent.0, &mut extent.1] {
        if value.abs() < 1e-9 {
            *value = 0.;
        }
    }
    if old == (note.row, note.column)
        && offset == (0., 0.)
        && extent == (0., 0.)
        && next_anchor == original_anchor
    {
        return Ok(false);
    }
    for node in &mut shape.children {
        let Node::Element(client) = node else {
            continue;
        };
        if client.namespace != EXCEL || client.tag.rsplit(':').next() != Some("ClientData") {
            continue;
        }
        for node in &mut client.children {
            let Node::Element(el) = node else {
                continue;
            };
            if el.namespace != EXCEL {
                continue;
            }
            match el.tag.rsplit(':').next().unwrap_or("") {
                "Row" => {
                    if old.0 != note.row {
                        set_text(el, note.row.to_string());
                    }
                }
                "Column" => {
                    if old.1 != note.column {
                        set_text(el, note.column.to_string());
                    }
                }
                "Anchor" => {
                    if next_anchor != original_anchor {
                        if let Some(a) = next_anchor {
                            set_text(
                                el,
                                a.iter().map(i64::to_string).collect::<Vec<_>>().join(", "),
                            );
                        }
                    }
                }
                _ => (),
            }
        }
    }
    shift_style(shape, offset, extent)?;
    Ok(true)
}
pub(super) fn shift_style(
    shape: &mut Element,
    offset: (f64, f64),
    extent: (f64, f64),
) -> Result<(), String> {
    if let Some((_, style)) = shape.attrs.iter_mut().find(|(k, _)| k == "style") {
        let mut declarations = Vec::new();
        for declaration in style.split(';') {
            let Some((key, value)) = declaration.split_once(':') else {
                declarations.push(declaration.to_owned());
                continue;
            };
            let shift = match key.trim() {
                "left" | "margin-left" => offset.0,
                "top" | "margin-top" => offset.1,
                "width" => extent.0,
                "height" => extent.1,
                _ => 0.,
            };
            if shift == 0. {
                declarations.push(declaration.to_owned());
                continue;
            }
            let value = value.trim();
            let split = value
                .find(|c: char| c.is_ascii_alphabetic())
                .unwrap_or(value.len());
            let (number, unit) = value.split_at(split);
            let scale = match unit {
                "pt" | "" => 1.,
                "px" => 0.75,
                "in" => 72.,
                "cm" => 72. / 2.54,
                "mm" => 72. / 25.4,
                "pc" => 12.,
                _ => {
                    declarations.push(declaration.to_owned());
                    continue;
                }
            };
            let number = number
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .ok_or("Invalid note drawing position")?;
            let number = number + shift / scale;
            let number = if matches!(key.trim(), "width" | "height") {
                number.max(0.)
            } else {
                number
            };
            declarations.push(format!("{key}:{number}{unit}"));
        }
        *style = declarations.join(";");
    }
    Ok(())
}

fn rewrite_ids(el: &mut Element, ids: &BTreeMap<String, String>, rels: &BTreeMap<String, String>) {
    for (key, value) in &mut el.attrs {
        if (key == "id" || key.ends_with(":spid"))
            && let Some(next) = ids.get(value)
        {
            *value = next.clone();
        } else if key == "type"
            && let Some(id) = value.strip_prefix('#')
            && let Some(next) = ids.get(id)
        {
            *value = format!("#{next}");
        } else if (key.ends_with(":id") || key.ends_with(":relid"))
            && let Some(next) = rels.get(value)
        {
            *value = next.clone();
        }
    }
    for node in &mut el.children {
        if let Node::Element(e) = node {
            rewrite_ids(e, ids, rels);
        }
    }
}
fn unique_ids(root: &mut Element, used: &mut BTreeSet<String>, serial: &mut usize) -> bool {
    let mut pending = vec![&*root];
    let mut remap = BTreeMap::new();
    let mut local = BTreeSet::new();
    while let Some(el) = pending.pop() {
        if let Some(id) = attr(el, "id")
            && local.insert(id.to_owned())
        {
            if used.contains(id) {
                let kind = if el.tag.rsplit(':').next() == Some("shapetype") {
                    "t"
                } else {
                    "s"
                };
                loop {
                    *serial += 1;
                    let next = format!("_x0000_{kind}{serial}");
                    if used.insert(next.clone()) {
                        remap.insert(id.into(), next);
                        break;
                    }
                }
            } else {
                used.insert(id.into());
            }
        }
        pending.extend(el.children.iter().filter_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        }));
    }
    rewrite_ids(root, &remap, &BTreeMap::new());
    fn copies(
        el: &mut Element,
        seen: &mut BTreeSet<String>,
        used: &mut BTreeSet<String>,
        serial: &mut usize,
        changed: &mut bool,
    ) {
        if let Some(id) = attr(el, "id").map(str::to_owned)
            && !seen.insert(id.clone())
        {
            let next = loop {
                *serial += 1;
                let next = format!("_x0000_s{serial}");
                if used.insert(next.clone()) {
                    break next;
                }
            };
            for (key, value) in &mut el.attrs {
                if key == "id" || key.ends_with(":spid") && *value == id {
                    *value = next.clone();
                }
            }
            *changed = true;
        }
        for node in &mut el.children {
            if let Node::Element(e) = node {
                copies(e, seen, used, serial, changed);
            }
        }
    }
    let mut copied = false;
    copies(root, &mut BTreeSet::new(), used, serial, &mut copied);
    copied || !remap.is_empty()
}
fn select_nodes(
    nodes: &[Node],
    index: &mut usize,
    base: bool,
    owned: &BTreeSet<usize>,
    notes: &BTreeMap<usize, Vec<&super::model::Comment>>,
    sheet: &Sheet<String>,
    changed: &mut bool,
) -> Result<Vec<Node>, String> {
    let mut out = Vec::new();
    for node in nodes {
        let Node::Element(el) = node else {
            out.push(node.clone());
            continue;
        };
        if note_position(el)?.is_some() {
            let current = *index;
            *index += 1;
            if base && !owned.contains(&current) {
                out.push(node.clone());
                continue;
            }
            let empty = Vec::new();
            let copies = notes.get(&current).unwrap_or(&empty);
            if copies.len() != 1 {
                *changed = true;
            }
            for note in copies {
                let mut copy = el.clone();
                *changed |= relocate(&mut copy, note, sheet)?;
                out.push(Node::Element(copy));
            }
        } else if !base
            && el.namespace == VML
            && matches!(
                el.tag.rsplit(':').next(),
                Some(
                    "shape"
                        | "rect"
                        | "roundrect"
                        | "oval"
                        | "line"
                        | "polyline"
                        | "arc"
                        | "curve"
                        | "image"
                )
            )
        {
            *changed = true;
        } else {
            let mut copy = el.clone();
            copy.children = select_nodes(&el.children, index, base, owned, notes, sheet, changed)?;
            out.push(Node::Element(copy));
        }
    }
    Ok(out)
}

pub(super) fn export(
    sheet_index: usize,
    sheets: &[Sheet<String>],
    book: &Workbook,
    fallback: &str,
    checkboxes: &[super::FormCheckbox],
    work: &mut usize,
) -> Result<Option<Vec<(String, String, Vec<u8>)>>, String> {
    let sheet = &sheets[sheet_index];
    if sheet.legacy_drawing.is_none() && sheet.comments.iter().all(|n| n.vml.is_none()) {
        return Ok(None);
    }
    let mut keys = Vec::new();
    if let Some((key, _)) = &sheet.legacy_drawing {
        keys.push(key.clone());
    }
    for note in &sheet.comments {
        if let Some(vml) = &note.vml {
            if !keys.contains(&vml.drawing) {
                keys.push(vml.drawing.clone());
            }
        }
    }
    let output_root = format!("xl/drawings/vmlDrawing{}.vml", sheet_index + 1);
    let output_rels = format!("xl/drawings/_rels/vmlDrawing{}.vml.rels", sheet_index + 1);
    let mut parts = Vec::new();
    let mut combined = None;
    let mut relationships = Vec::new();
    let mut used = BTreeSet::new();
    let mut serial = 1024;
    let mut original = None;
    let mut any_changed = keys.len() != 1;
    for (g, key) in keys.iter().enumerate() {
        let graph = book
            .vml_drawings
            .get(key)
            .ok_or("Missing note drawing graph")?;
        let base = sheet.legacy_drawing.as_ref().is_some_and(|(k, _)| k == key);
        let mut graph = graph.as_ref().clone();
        if base && let Some(state) = &sheet.control_state {
            state.apply(&mut graph, true, sheet, work)?;
        }
        if base { super::form_checkboxes::apply(&mut graph, true, checkboxes, work)?; }
        let (path, exported) = graph.export(
            &format!("xl/drawings/sheet{}/vml{g}", sheet_index + 1),
            work,
        )?;
        let (dir, file) = path.rsplit_once('/').unwrap();
        let rel_path = format!("{dir}/_rels/{file}.rels");
        let bytes = &exported
            .iter()
            .find(|(n, _, _)| n == &path)
            .ok_or("Missing note drawing root")?
            .2;
        let mut root = parse(bytes)?;
        let owned = sheet
            .legacy_drawing
            .as_ref()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.iter().copied().collect())
            .unwrap_or_default();
        let mut notes: BTreeMap<usize, Vec<_>> = BTreeMap::new();
        for note in &sheet.comments {
            if let Some(vml) = &note.vml {
                if &vml.drawing == key {
                    notes.entry(vml.shape).or_default().push(note);
                }
            }
        }
        let mut changed = !base;
        root.children = select_nodes(
            &root.children,
            &mut 0,
            base,
            &owned,
            &notes,
            sheet,
            &mut changed,
        )?;
        let mut rel_ids = BTreeMap::new();
        for (name, kind, data) in exported {
            if name == path {
                if g == 0 {
                    original = Some(data);
                }
                continue;
            }
            if name == rel_path {
                let rels = xml::parse(&office_xml::decode(&data)?, None, None)?
                    .nodes
                    .into_iter()
                    .find_map(|n| {
                        if let Node::Element(e) = n {
                            Some(e)
                        } else {
                            None
                        }
                    })
                    .ok_or("Invalid VML relationships")?;
                for node in &rels.children {
                    let Node::Element(e) = node else { continue };
                    let mut rel = e.clone();
                    for (k, v) in &mut rel.attrs {
                        if k == "Id" {
                            let next = format!("vml{g}_{v}");
                            rel_ids.insert(v.clone(), next.clone());
                            *v = next;
                        }
                    }
                    relationships.push(Node::Element(rel));
                }
            } else {
                parts.push((name, kind, data));
            }
        }
        changed |= !rel_ids.is_empty();
        rewrite_ids(&mut root, &BTreeMap::new(), &rel_ids);
        changed |= unique_ids(&mut root, &mut used, &mut serial);
        any_changed |= changed;
        if let Some(combined) = &mut combined {
            let combined: &mut Element = combined;
            for mut node in std::mem::take(&mut root.children) {
                if let Node::Element(el) = &mut node {
                    for (k, v) in &root.attrs {
                        if (k == "xmlns" || k.starts_with("xmlns:"))
                            && !el.attrs.iter().any(|(a, _)| a == k)
                        {
                            el.attrs.push((k.clone(), v.clone()));
                        }
                    }
                }
                combined.children.push(node);
            }
        } else {
            combined = Some(root);
        }
    }
    let mut combined = combined.ok_or("Missing note drawing graph")?;
    if sheet.comments.iter().any(|n| n.vml.is_none()) {
        any_changed = true;
        let fallback = xml::parse(fallback, None, None)?
            .nodes
            .into_iter()
            .find_map(|n| {
                if let Node::Element(e) = n {
                    Some(e)
                } else {
                    None
                }
            })
            .ok_or("Missing generated note shapes")?;
        let mut fallback = fallback;
        fallback.children.retain(|node| match node {
            Node::Element(el) => note_position(el).ok().flatten().is_none_or(|(r, c)| {
                sheet
                    .comments
                    .iter()
                    .any(|n| n.row == r && n.column == c && n.vml.is_none())
            }),
            _ => false,
        });
        unique_ids(&mut fallback, &mut used, &mut serial);
        for mut node in std::mem::take(&mut fallback.children) {
            if let Node::Element(el) = &mut node {
                for (k, v) in &fallback.attrs {
                    if (k == "xmlns" || k.starts_with("xmlns:"))
                        && !el.attrs.iter().any(|(a, _)| a == k)
                    {
                        el.attrs.push((k.clone(), v.clone()));
                    }
                }
            }
            combined.children.push(node);
        }
    }
    parts.push((
        output_root,
        "application/vnd.openxmlformats-officedocument.vmlDrawing".into(),
        if any_changed {
            serialize(&combined)?
        } else {
            original.ok_or("Missing original note drawing")?
        },
    ));
    if !relationships.is_empty() {
        let rels = Element {
            tag: "Relationships".into(),
            namespace: "http://schemas.openxmlformats.org/package/2006/relationships".into(),
            attrs: vec![(
                "xmlns".into(),
                "http://schemas.openxmlformats.org/package/2006/relationships".into(),
            )],
            children: relationships,
            self_closing: false,
        };
        parts.push((
            output_rels,
            "application/vnd.openxmlformats-package.relationships+xml".into(),
            serialize(&rels)?,
        ));
    }
    let cost = parts
        .iter()
        .map(|(name, kind, bytes)| name.len() + kind.len() + bytes.len())
        .sum::<usize>();
    *work = work.checked_sub(cost).ok_or(LIMIT)?;
    Ok(Some(parts))
}

impl super::Spreadsheet {
    pub fn migrate_xlsx_note_drawings(&mut self, limit: usize) -> Result<bool, String> {
        if !self.has_unchanged_xlsx() {
            return Ok(false);
        }
        let package = self.source_package.as_ref().unwrap();
        let Some(name) = package
            .names()
            .find(|name| name.eq_ignore_ascii_case("[Content_Types].xml"))
        else {
            return Ok(false);
        };
        let types = package.xml(name, limit)?;
        let declared = types
            .nodes
            .iter()
            .filter_map(|n| {
                if let Node::Element(e) = n {
                    Some(e)
                } else {
                    None
                }
            })
            .flat_map(|e| &e.children)
            .filter_map(|n| {
                if let Node::Element(e) = n {
                    Some(e)
                } else {
                    None
                }
            })
            .filter(|e| {
                attr(e, "ContentType")
                    == Some("application/vnd.openxmlformats-officedocument.vmlDrawing")
            })
            .any(|e| match (attr(e, "PartName"), attr(e, "Extension")) {
                (Some(part), _) => package
                    .names()
                    .any(|n| n.eq_ignore_ascii_case(part.trim_start_matches('/'))),
                (_, Some(ext)) => package.names().any(|n| {
                    n.rsplit_once('.')
                        .is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext))
                }),
                _ => false,
            });
        if !declared {
            return Ok(false);
        }
        if self
            .sheets
            .iter()
            .all(|s| s.legacy_drawing.is_some() || s.comments.is_empty())
            && !self.options.vml_drawings.is_empty()
            && self
                .sheets
                .iter()
                .flat_map(|s| &s.comments)
                .all(|n| n.vml.as_ref().is_none_or(|v| v.anchor.is_some()))
        {
            return Ok(false);
        }
        let bytes = package.write(limit)?;
        let (sheets, options) = super::xlsx_import::workbook(&bytes, limit)?;
        if options.vml_drawings.is_empty() {
            return Ok(false);
        }
        if sheets.len() != self.sheets.len() {
            return Err("Legacy note drawing sheets do not match".into());
        }
        let mut updates = Vec::new();
        let mut sheet_updates = Vec::new();
        for (s, (target, source)) in self.sheets.iter().zip(&sheets).enumerate() {
            if target.name != source.name {
                return Err("Legacy note drawing sheets do not match".into());
            }
            if target.legacy_drawing.is_none() && source.legacy_drawing.is_some() {
                sheet_updates.push((s, source.legacy_drawing.clone()));
            }
            let originals: BTreeMap<_, _> = source
                .comments
                .iter()
                .map(|n| ((n.row, n.column), n))
                .collect();
            for (i, note) in target.comments.iter().enumerate() {
                if note.vml.as_ref().is_some_and(|v| v.anchor.is_some()) {
                    continue;
                }
                let Some(source) = originals.get(&(note.row, note.column)) else {
                    continue;
                };
                if source.vml.is_none() {
                    continue;
                }
                if note.vml.is_some() && source.vml.as_ref().is_none_or(|v| v.anchor.is_none()) {
                    continue;
                }
                if note.author != source.author
                    || note.runs.len() != source.runs.len()
                    || note
                        .runs
                        .iter()
                        .zip(&source.runs)
                        .any(|(a, b)| a.text != b.text)
                {
                    return Err("Legacy note drawing contents do not match".into());
                }
                updates.push((s, i, source.vml.clone()));
            }
        }
        if updates.is_empty() && sheet_updates.is_empty() {
            return Ok(false);
        }
        for (s, legacy) in sheet_updates {
            self.sheets[s].legacy_drawing = legacy;
        }
        for (s, i, vml) in updates {
            self.sheets[s].comments[i].vml = vml;
        }
        self.options.vml_drawings.extend(options.vml_drawings);
        let hash = self.projection_hash();
        Arc::make_mut(self.source_package.as_mut().unwrap()).projection = Some(hash);
        Ok(true)
    }
}
