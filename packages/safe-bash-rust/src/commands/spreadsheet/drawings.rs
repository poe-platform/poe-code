//! Worksheet chart definitions retain their original DrawingML as text. Only
//! derived reference caches are replaced during export; formatting, axes,
//! labels, extensions and anchor metadata remain authored content.
use super::{Spreadsheet, Value};
use crate::commands::structured::xml::{self, Element, Node};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const CHART: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const LIMIT: &str = "Chart exceeds its work limit";
#[path = "drawing_anchor_api.rs"]
mod anchor_api;
#[path = "chart_authoring.rs"]
mod authoring;
#[path = "drawing_objects.rs"]
mod objects;
#[path = "chart_types.rs"]
mod types;
pub use types::set_chart_kind;
#[path = "drawing_anchors.rs"]
pub(super) mod anchors;
#[path = "drawing_geometry.rs"]
mod geometry;
pub use geometry::DrawingCoordinates;
#[path = "chart_labels.rs"]
mod labels;
pub use labels::{
    ChartLabelEdit, ChartLabelOptions, ChartLabelProperty, ChartLabels, set_chart_labels,
};
#[path = "chart_colors.rs"]
mod colors;
pub use colors::{ChartColor, set_chart_series_colors};
#[path = "chart_legend.rs"]
mod legend;
pub use legend::set_chart_legend;
#[path = "chart_inspection.rs"]
mod inspection;
#[path = "drawing_render.rs"]
mod render;
pub use anchor_api::{DrawingAnchor, DrawingMarker};
pub use authoring::{ChartDefinition, ChartKind, ChartSeries};
pub use inspection::{ChartInfo, ChartSource, ChartSourceRole, inspect_chart, set_chart_title};
pub use render::RenderedChart;

/// One worksheet drawing part and its chart relationships. Keeping the full
/// XML preserves settings the chart editor does not yet expose. Relationship
/// keys are local to this drawing, not workbook-global part names.
#[derive(Clone)]
pub struct WorksheetDrawing {
    pub xml: String,
    pub charts: BTreeMap<String, String>,
}

fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work.checked_sub(amount).ok_or(LIMIT)?;
    Ok(())
}
fn local(element: &Element) -> &str {
    element.tag.rsplit(':').next().unwrap()
}
fn attribute<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}
fn child<'a>(element: &'a Element, name: &str) -> Option<&'a Element> {
    element.children.iter().find_map(|n| match n {
        Node::Element(e) if local(e) == name => Some(e),
        _ => None,
    })
}
fn main_child<'a>(element: &'a Element, name: &str) -> Option<&'a Element> {
    element.children.iter().find_map(|n| match n {
        Node::Element(e) if e.namespace == MAIN && local(e) == name => Some(e),
        _ => None,
    })
}
fn ensure_child<'a>(
    parent: &'a mut Element,
    namespace: &str,
    name: &str,
    before: &[&str],
) -> &'a mut Element {
    let index = parent
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if e.namespace == namespace && local(e) == name))
        .unwrap_or_else(|| {
            let index = parent
                .children
                .iter()
                .position(|n| matches!(n, Node::Element(e) if before.contains(&local(e))))
                .unwrap_or(parent.children.len());
            let prefix = if namespace == MAIN { "a" } else { "c" };
            parent.children.insert(
                index,
                Node::Element(Element {
                    tag: format!("{prefix}:{name}"),
                    namespace: namespace.into(),
                    attrs: vec![(format!("xmlns:{prefix}"), namespace.into())],
                    children: vec![],
                    self_closing: true,
                }),
            );
            parent.self_closing = false;
            index
        });
    let Node::Element(e) = &mut parent.children[index] else {
        unreachable!()
    };
    e
}

fn text(element: &Element) -> String {
    element
        .children
        .iter()
        .filter_map(|node| match node {
            Node::Text(s, _) | Node::Cdata(s) => Some(s.as_str()),
            _ => None,
        })
        .collect()
}
fn parse(source: &str, work: &mut usize) -> Result<Vec<Node>, String> {
    pay(work, source.len().checked_mul(64).ok_or(LIMIT)?)?;
    Ok(xml::parse(source, None, None)?.nodes)
}
fn root(nodes: &[Node]) -> Result<&Element, String> {
    nodes
        .iter()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .ok_or_else(|| "Missing chart XML root".into())
}
fn walk(nodes: &[Node]) -> impl Iterator<Item = &Element> {
    let mut pending: Vec<_> = nodes.iter().rev().collect();
    std::iter::from_fn(move || {
        loop {
            let Node::Element(e) = pending.pop()? else {
                continue;
            };
            pending.extend(e.children.iter().rev());
            return Some(e);
        }
    })
}
fn visit(
    nodes: &mut [Node],
    mut f: impl FnMut(&mut Element) -> Result<(), String>,
) -> Result<(), String> {
    let mut pending: Vec<_> = nodes.iter_mut().rev().collect();
    while let Some(node) = pending.pop() {
        if let Node::Element(e) = node {
            f(e)?;
            pending.extend(e.children.iter_mut().rev());
        }
    }
    Ok(())
}
fn serialize(nodes: &[Node], work: &mut usize) -> Result<String, String> {
    enum Part<'a> {
        Node(&'a Node),
        End(&'a str),
    }
    let mut pending: Vec<_> = nodes.iter().rev().map(Part::Node).collect();
    let mut output = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    let escape = xml::Escaping::Unicode;
    while let Some(part) = pending.pop() {
        let before = output.len();
        match part {
            Part::End(tag) => {
                write!(output, "</{tag}>").unwrap();
            }
            Part::Node(Node::Text(s, low)) => output.push_str(&escape.text(s, *low)),
            Part::Node(Node::Cdata(s)) => {
                write!(output, "<![CDATA[{s}]]>").unwrap();
            }
            Part::Node(Node::Markup(s)) => output.push_str(s),
            Part::Node(Node::Element(e)) => {
                write!(output, "<{}", e.tag).unwrap();
                for (name, value) in &e.attrs {
                    write!(output, " {name}=\"{}\"", escape.escape(value, true)).unwrap();
                }
                if e.self_closing && e.children.is_empty() {
                    output.push_str("/>");
                } else {
                    output.push('>');
                    pending.push(Part::End(&e.tag));
                    pending.extend(e.children.iter().rev().map(Part::Node));
                }
            }
        }
        pay(work, output.len() - before)?;
    }
    Ok(output)
}

fn relationship_attribute<'a>(
    element: &'a Element,
    scopes: &[&Element],
) -> Option<(&'a str, &'a str)> {
    element.attrs.iter().find_map(|(key, value)| {
        let (prefix, name) = key.split_once(':')?;
        if name != "id" {
            return None;
        }
        let binding = format!("xmlns:{prefix}");
        let namespace = scopes
            .iter()
            .rev()
            .find_map(|scope| attribute(scope, &binding));
        (namespace == Some(REL)).then_some((key.as_str(), value.as_str()))
    })
}

impl WorksheetDrawing {
    pub(super) fn validate(&self, work: &mut usize) -> Result<(), String> {
        let nodes = parse(&self.xml, work)?;
        let drawing = root(&nodes)?;
        if drawing.namespace != DRAWING || local(drawing) != "wsDr" {
            return Err("Invalid worksheet drawing root".into());
        }
        let mut ids = BTreeSet::new();
        for anchor in drawing.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        }) {
            if anchor.namespace != DRAWING
                || !matches!(
                    local(anchor),
                    "twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor"
                )
            {
                return Err(
                    "Unsupported worksheet drawings; only chart anchors can be preserved".into(),
                );
            }
            if attribute(anchor, "editAs")
                .is_some_and(|mode| !matches!(mode, "twoCell" | "oneCell" | "absolute"))
            {
                return Err("Invalid chart anchor movement mode".into());
            }
            if local(anchor) != "twoCellAnchor" {
                let extent = child(anchor, "ext").ok_or("Missing chart anchor extent")?;
                for name in ["cx", "cy"] {
                    if attribute(extent, name)
                        .and_then(|s| s.parse::<i64>().ok())
                        .is_none_or(|n| n < 0)
                    {
                        return Err("Invalid chart anchor extent".into());
                    }
                }
            }
            if local(anchor) == "absoluteAnchor" {
                let position = child(anchor, "pos").ok_or("Missing chart anchor position")?;
                for name in ["x", "y"] {
                    if attribute(position, name)
                        .and_then(|s| s.parse::<i64>().ok())
                        .is_none()
                    {
                        return Err("Invalid chart anchor position".into());
                    }
                }
            }
            for node in &anchor.children {
                if let Node::Element(e) = node {
                    if e.namespace != DRAWING
                        || !matches!(
                            local(e),
                            "from" | "to" | "pos" | "ext" | "graphicFrame" | "clientData"
                        )
                    {
                        return Err(
                            "Unsupported worksheet drawings; importing would lose an object".into(),
                        );
                    }
                }
            }
            for point in ["from", "to"] {
                if let Some(point) = child(anchor, point) {
                    for (name, maximum) in [("row", 1_048_576usize), ("col", 16_384usize)] {
                        let value = child(point, name).ok_or("Missing chart anchor coordinate")?;
                        if text(value)
                            .parse::<usize>()
                            .ok()
                            .is_none_or(|n| n >= maximum)
                        {
                            return Err("Invalid chart anchor coordinate".into());
                        }
                    }
                    for name in ["rowOff", "colOff"] {
                        if child(point, name)
                            .and_then(|e| text(e).parse::<i64>().ok())
                            .is_none()
                        {
                            return Err("Invalid chart anchor offset".into());
                        }
                    }
                } else if point == "from" && local(anchor) != "absoluteAnchor"
                    || point == "to" && local(anchor) == "twoCellAnchor"
                {
                    return Err("Missing chart anchor".into());
                }
            }
            let frames: Vec<_> = anchor
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Element(e) if local(e) == "graphicFrame" => Some(e),
                    _ => None,
                })
                .collect();
            if frames.len() != 1 {
                return Err(
                    "Unsupported worksheet drawings; expected one chart frame per anchor".into(),
                );
            }
            let frame = frames[0];
            let graphic = child(frame, "graphic")
                .filter(|e| e.namespace == MAIN)
                .ok_or("Missing chart graphic")?;
            let data = child(graphic, "graphicData")
                .filter(|e| e.namespace == MAIN && attribute(e, "uri") == Some(CHART))
                .ok_or("Unsupported drawing graphic data")?;
            let charts: Vec<_> = data
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Element(e) if e.namespace == CHART && local(e) == "chart" => Some(e),
                    _ => None,
                })
                .collect();
            if charts.len() != 1
                || data
                    .children
                    .iter()
                    .filter(|n| matches!(n, Node::Element(_)))
                    .count()
                    != 1
            {
                return Err("Unsupported worksheet drawings; frame is not a chart".into());
            }
            let (_, id) = relationship_attribute(
                charts[0],
                &[drawing, anchor, frame, graphic, data, charts[0]],
            )
            .ok_or("Missing drawing chart relationship")?;
            if !self.charts.contains_key(id) {
                return Err("Invalid drawing chart relationship".into());
            }
            ids.insert(id);
        }
        if ids.len() != self.charts.len() {
            return Err("Unreferenced drawing chart relationship".into());
        }
        for source in self.charts.values() {
            let nodes = parse(source, work)?;
            let chart = root(&nodes)?;
            if chart.namespace != CHART || local(chart) != "chartSpace" {
                return Err("Unsupported chart definition".into());
            }
            if child(chart, "chart")
                .and_then(|e| child(e, "plotArea"))
                .is_none()
            {
                return Err("Missing chart plot area".into());
            }
            if walk(&nodes).any(|e| {
                e.attrs.iter().any(|(k, _)| {
                    k.contains(':')
                        && !k.starts_with("xmlns:")
                        && matches!(k.rsplit(':').next(), Some("id" | "embed" | "link"))
                })
            }) {
                return Err(
                    "Unsupported chart related parts; importing would lose chart content".into(),
                );
            }
        }
        Ok(())
    }

    /// Rewrite chart formulas through the workbook's existing AST reference
    /// operations. A failed rewrite leaves this drawing unchanged.
    pub(super) fn rewrite(
        &mut self,
        work: &mut usize,
        mut map: impl FnMut(&str) -> Result<String, String>,
    ) -> Result<(), String> {
        let mut changed = BTreeMap::new();
        for (id, source) in &self.charts {
            let updated = map_chart_formulas(source, work, &mut map)?;
            if updated != *source {
                changed.insert(id.clone(), updated);
            }
        }
        self.charts.extend(changed);
        Ok(())
    }
}

/// Visit chart formulas in document order without exposing XML details to
/// spreadsheet clients. Unchanged formulas preserve the exact input text;
/// other chart properties and derived caches remain intact.
pub fn map_chart_formulas(
    source: &str,
    work: &mut usize,
    mut map: impl FnMut(&str) -> Result<String, String>,
) -> Result<String, String> {
    let mut nodes = parse(source, work)?;
    let chart = root(&nodes)?;
    if chart.namespace != CHART || local(chart) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let mut dirty = false;
    visit(&mut nodes, |element| {
        if element.namespace == CHART && local(element) == "f" {
            let old = text(element);
            let value = map(&old)?;
            if old != value {
                element.children = vec![Node::Text(value, None)];
                element.self_closing = false;
                dirty = true;
            }
        }
        Ok(())
    })?;
    if dirty {
        serialize(&nodes, work)
    } else {
        pay(work, source.len())?;
        Ok(source.to_owned())
    }
}

pub(in crate::commands) fn import(
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
    work: &mut usize,
) -> Result<WorksheetDrawing, String> {
    let source = entries
        .get(path.trim_start_matches('/'))
        .ok_or("Missing worksheet drawings part")?;
    pay(work, source.len())?;
    let source = super::office_xml::decode(source)?;
    let (directory, name) = path
        .rsplit_once('/')
        .ok_or("Invalid worksheet drawings path")?;
    let relations = format!("{directory}/_rels/{name}.rels");
    let mut charts = BTreeMap::new();
    if let Some(bytes) = entries.get(relations.trim_start_matches('/')) {
        let nodes = parse(&super::office_xml::decode(bytes)?, work)?;
        if root(&nodes)?.namespace != "http://schemas.openxmlformats.org/package/2006/relationships"
            || local(root(&nodes)?) != "Relationships"
        {
            return Err("Invalid worksheet drawings relationships".into());
        }
        for relation in walk(&nodes).filter(|e| local(e) == "Relationship") {
            if attribute(relation, "TargetMode").is_some_and(|mode| mode != "Internal")
                || attribute(relation, "Type") != Some(&format!("{REL}/chart"))
            {
                return Err("Unsupported worksheet drawings relationship".into());
            }
            let id = attribute(relation, "Id").ok_or("Missing drawing relationship ID")?;
            let target =
                attribute(relation, "Target").ok_or("Missing drawing relationship target")?;
            let target = crate::vfs::resolve_posix_path(&format!("/{directory}"), target);
            let bytes = entries
                .get(target.trim_start_matches('/'))
                .ok_or("Missing drawing chart part")?;
            pay(work, bytes.len())?;
            let (dir, name) = target.rsplit_once('/').ok_or("Invalid chart path")?;
            if let Some(rels) =
                entries.get(format!("{dir}/_rels/{name}.rels").trim_start_matches('/'))
            {
                let nodes = parse(&super::office_xml::decode(rels)?, work)?;
                if walk(&nodes).any(|e| local(e) == "Relationship") {
                    return Err("Unsupported chart related parts".into());
                }
            }
            if charts
                .insert(id.to_owned(), super::office_xml::decode(bytes)?)
                .is_some()
            {
                return Err("Duplicate drawing chart relationship".into());
            }
        }
    }
    let drawing = WorksheetDrawing {
        xml: source,
        charts,
    };
    drawing.validate(work)?;
    Ok(drawing)
}

pub(super) fn validate_theme(source: &str, work: &mut usize) -> Result<(), String> {
    let nodes = parse(source, work)?;
    let theme = root(&nodes)?;
    if theme.namespace != MAIN || local(theme) != "theme" {
        return Err("Invalid workbook theme".into());
    }
    if walk(&nodes).any(|element| {
        element.attrs.iter().any(|(name, _)| {
            name.contains(':')
                && !name.starts_with("xmlns:")
                && matches!(name.rsplit(':').next(), Some("id" | "embed" | "link"))
        })
    }) {
        return Err("Unsupported workbook theme related parts".into());
    }
    Ok(())
}

pub(super) fn import_theme(
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
    work: &mut usize,
) -> Result<String, String> {
    let bytes = entries
        .get(path.trim_start_matches('/'))
        .ok_or("Missing workbook theme")?;
    pay(work, bytes.len())?;
    let source = super::office_xml::decode(bytes)?;
    validate_theme(&source, work)?;
    let (directory, name) = path.rsplit_once('/').ok_or("Invalid workbook theme path")?;
    if let Some(bytes) =
        entries.get(format!("{directory}/_rels/{name}.rels").trim_start_matches('/'))
    {
        let nodes = parse(&super::office_xml::decode(bytes)?, work)?;
        if walk(&nodes).any(|e| local(e) == "Relationship") {
            return Err("Unsupported workbook theme related parts".into());
        }
    }
    Ok(source)
}

fn node(prefix: &str, name: &str, attrs: Vec<(String, String)>, children: Vec<Node>) -> Node {
    Node::Element(Element {
        tag: format!("{prefix}{name}"),
        namespace: CHART.into(),
        attrs,
        self_closing: children.is_empty(),
        children,
    })
}

impl Spreadsheet {
    pub(super) fn validate_drawings(&self, work: &mut usize) -> Result<(), String> {
        if let Some(theme) = &self.options.theme {
            validate_theme(theme, work)?;
        }
        for (&sheet, drawing) in &self.options.drawings {
            if sheet >= self.sheets.len() {
                return Err("Unknown drawing worksheet".into());
            }
            drawing.validate(work)?;
        }
        Ok(())
    }

    pub(super) fn xlsx_drawings(
        &self,
        work: &mut usize,
    ) -> Result<BTreeMap<usize, WorksheetDrawing>, String> {
        self.validate_drawings(work)?;
        let count = self
            .options
            .drawings
            .values()
            .map(|d| d.charts.len())
            .sum::<usize>();
        let query_budget = *work / 4 / count.max(1);
        let mut output = BTreeMap::new();
        for (&sheet, drawing) in &self.options.drawings {
            let mut charts = BTreeMap::new();
            for (id, source) in &drawing.charts {
                let nodes = self.chart_nodes(sheet, source, false, query_budget, work)?;
                charts.insert(id.clone(), serialize(&nodes, work)?);
            }
            output.insert(
                sheet,
                WorksheetDrawing {
                    xml: drawing.xml.clone(),
                    charts,
                },
            );
        }
        Ok(output)
    }
    fn chart_nodes(
        &self,
        sheet: usize,
        source: &str,
        rendering: bool,
        query_budget: usize,
        work: &mut usize,
    ) -> Result<Vec<Node>, String> {
        let mut nodes = parse(source, work)?;
        let visible_only = rendering
            && child(root(&nodes)?, "chart")
                .and_then(|chart| child(chart, "plotVisOnly"))
                .and_then(|setting| attribute(setting, "val"))
                .is_none_or(|value| !matches!(value, "0" | "false"));
        let requests: Vec<_> = walk(&nodes)
            .filter(|e| e.namespace == CHART && matches!(local(e), "numRef" | "strRef"))
            .filter_map(|e| child(e, "f").map(text))
            .collect();
        // Resolve ordinary chart sources together, without recalculating
        // volatile cells. Invalid references have no derived cache.
        let budget = query_budget;
        pay(work, budget)?;
        let input: Vec<_> = requests
            .iter()
            .map(|s| (s.as_str(), (sheet, 0, 0)))
            .collect();
        let ranges = match self.resolve_ranges(&input, budget) {
            Ok(ranges) => ranges.into_iter().map(Some).collect::<Vec<_>>(),
            Err(error) if error.contains("limit") => return Err(error),
            Err(_) => {
                let budget = query_budget;
                pay(work, budget)?;
                input
                    .iter()
                    .map(|request| {
                        match self.resolve_ranges(&[*request], budget / input.len().max(1)) {
                            Ok(ranges) => Ok(ranges.first().copied()),
                            Err(error) if error.contains("limit") => Err(error),
                            Err(_) => Ok(None),
                        }
                    })
                    .collect::<Result<Vec<_>, String>>()?
            }
        };
        let mut ranges = ranges.into_iter();
        visit(&mut nodes, |element| {
            if element.namespace != CHART {
                return Ok(());
            }
            let name = local(element);
            if name == "multiLvlStrRef" {
                // This optional cache is derived. Excel resolves its
                // hierarchical categories from the preserved formula.
                element.children.retain(|n|!matches!(n,Node::Element(e) if e.namespace==CHART && local(e)=="multiLvlStrCache"));
                return Ok(());
            }
            if !matches!(name, "numRef" | "strRef") || child(element, "f").is_none() {
                return Ok(());
            }
            let numeric = name == "numRef";
            let range = ranges.next().flatten();
            // Preserve offline external-workbook caches. The engine
            // never fetches these sources, and structural edits leave
            // their qualified references intact.
            if range.is_none()
                && child(element, "f").is_some_and(|f| {
                    super::xlsx_references::external_reference(text(f).trim()).is_some()
                })
            {
                return Ok(());
            }
            let cache_name = if numeric { "numCache" } else { "strCache" };
            let format = child(element, cache_name)
                .and_then(|c| child(c, "formatCode"))
                .map(text)
                .unwrap_or_else(|| "General".into());
            let cache_index = element
                .children
                .iter()
                .position(
                    |n| matches!(n,Node::Element(e) if e.namespace==CHART && local(e)==cache_name),
                )
                .unwrap_or_else(|| {
                    element
                        .children
                        .iter()
                        .position(|n| matches!(n,Node::Element(e) if local(e)=="extLst"))
                        .unwrap_or(element.children.len())
                });
            element.children.retain(
                |n| !matches!(n,Node::Element(e) if e.namespace==CHART && local(e)==cache_name),
            );
            let Some((s, [top, left, bottom, right])) = range else {
                return Ok(());
            };
            let count = (bottom - top + 1)
                .checked_mul(right - left + 1)
                .ok_or(LIMIT)?;
            pay(work, count.checked_mul(256).ok_or(LIMIT)?)?;
            let prefix = element
                .tag
                .rsplit_once(':')
                .map_or(String::new(), |(p, _)| format!("{p}:"));
            let mut children = Vec::new();
            if numeric {
                children.push(node(
                    &prefix,
                    "formatCode",
                    vec![],
                    vec![Node::Text(format, None)],
                ));
            }
            children.push(node(
                &prefix,
                "ptCount",
                vec![("val".into(), count.to_string())],
                vec![],
            ));
            for row in top..=bottom {
                // Keep original point indices for per-point styles and labels.
                // Export caches retain all values; visibility is a render concern.
                if visible_only && self.sheets[s].rows.get(&row).is_some_and(|r| r.hidden) {
                    continue;
                }
                for column in left..=right {
                    let cell = self.cell(s, row, column);
                    let value = cell.as_ref().and_then(|c| c.value.as_ref());
                    let value = if numeric {
                        // XlsxWriter chart.py _write_num_cache: blank slots
                        // remain gaps and nonnumeric strings become zero.
                        match value {
                            None | Some(Value::Empty) => continue,
                            Some(Value::Number(n)) => n.to_string(),
                            Some(Value::Bool(b)) => usize::from(*b).to_string(),
                            Some(Value::Text(s)) => super::decimal(s).unwrap_or(0.).to_string(),
                            Some(Value::Error(_)) => "0".into(),
                        }
                    } else {
                        match value {
                            None | Some(Value::Empty) => continue,
                            Some(Value::Text(s) | Value::Error(s)) => s.clone(),
                            Some(Value::Number(n)) => n.to_string(),
                            Some(Value::Bool(b)) => if *b { "TRUE" } else { "FALSE" }.into(),
                        }
                    };
                    pay(work, value.len().checked_mul(8).ok_or(LIMIT)?)?;
                    let index = (row - top) * (right - left + 1) + column - left;
                    children.push(node(
                        &prefix,
                        "pt",
                        vec![("idx".into(), index.to_string())],
                        vec![node(&prefix, "v", vec![], vec![Node::Text(value, None)])],
                    ));
                }
            }
            element.children.insert(
                cache_index.min(element.children.len()),
                node(&prefix, cache_name, vec![], children),
            );
            element.self_closing = false;
            Ok(())
        })?;
        Ok(nodes)
    }
}

/// Emit workbook-wide part IDs while preserving drawing-local relationship IDs.
pub(in crate::commands) fn write_parts(
    drawings: &BTreeMap<usize, WorksheetDrawing>,
    sheet_count: usize,
    work: &mut usize,
    mut add: impl FnMut(String, Vec<u8>) -> Option<()>,
    types: &mut Vec<String>,
) -> Option<()> {
    const XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
    let mut chart_id = 0;
    for (&sheet, drawing) in drawings {
        if sheet >= sheet_count {
            return None;
        }
        drawing.validate(work).ok()?;
        let number = sheet + 1;
        add(
            format!("xl/drawings/drawing{number}.xml"),
            drawing.xml.as_bytes().to_vec(),
        )?;
        types.push(format!(r#"<Override PartName="/xl/drawings/drawing{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>"#));
        let mut relationships = String::new();
        for (id, chart) in &drawing.charts {
            chart_id += 1;
            add(
                format!("xl/charts/chart{chart_id}.xml"),
                chart.as_bytes().to_vec(),
            )?;
            write!(relationships,r#"<Relationship Id="{}" Type="{REL}/chart" Target="../charts/chart{chart_id}.xml"/>"#,crate::commands::structured::xml::Escaping::Unicode.escape(id, true)).ok()?;
            types.push(format!(r#"<Override PartName="/xl/charts/chart{chart_id}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>"#));
        }
        add(format!("xl/drawings/_rels/drawing{number}.xml.rels"),format!(r#"{XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{relationships}</Relationships>"#).into_bytes())?;
    }
    Some(())
}
