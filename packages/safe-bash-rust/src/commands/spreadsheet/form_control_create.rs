//! Author Excel form controls in the retained VML package.
//! Host-control geometry follows LibreOffice VMLExport::GetVMLShapeTypeDefinition
//! (d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a, MPL-2.0; LICENSE.LibreOffice).
//! Existing shapes, note identities and related package parts remain intact.
use super::super::{
    ControlState, DrawingCoordinates, control_state::ControlFormula, xml_escape_text,
};
use super::*;
use crate::commands::archive::{base64_encode, sha256_bytes};
use std::fmt::Write;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FormListSelection {
    Single,
    Multiple,
    Extended,
}
#[derive(Clone, PartialEq)]
pub enum FormControlKind {
    Checkbox,
    Radio,
    GroupBox,
    List {
        source: String,
        dropdown: bool,
        selection: FormListSelection,
        drop_lines: usize,
    },
    Spinner {
        scrollbar: bool,
        min: i64,
        max: i64,
        increment: u32,
        page: u32,
        horizontal: bool,
    },
}
#[derive(Clone)]
pub struct FormControlDefinition {
    pub kind: FormControlKind,
    pub label: String,
    pub link: Option<String>,
    pub anchor: DrawingAnchor,
}

impl FormControlKind {
    pub(super) fn object_type(&self) -> &'static str {
        match self {
            Self::Checkbox => "Checkbox",
            Self::Radio => "Radio",
            Self::GroupBox => "GBox",
            Self::List { dropdown, .. } => {
                if *dropdown {
                    "Drop"
                } else {
                    "List"
                }
            }
            Self::Spinner { scrollbar, .. } => {
                if *scrollbar {
                    "Scroll"
                } else {
                    "Spin"
                }
            }
        }
    }
}
pub(super) fn validate_label(label: &str, work: &mut usize) -> Result<(), String> {
    *work = work
        .checked_sub(label.len().saturating_mul(128).saturating_add(8192))
        .ok_or(LIMIT)?;
    if label.chars().any(|c| !matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)) {
        return Err("Control label contains an invalid XML character".into());
    }
    Ok(())
}
pub(super) fn validate_kind(kind: &FormControlKind, work: &mut usize) -> Result<(), String> {
    match kind {
        FormControlKind::List {
            source,
            dropdown,
            selection,
            drop_lines,
        } => {
            *work = work
                .checked_sub(source.len().saturating_mul(128))
                .ok_or(LIMIT)?;
            if *drop_lines == 0
                || *drop_lines > 32_767
                || *dropdown && *selection != FormListSelection::Single
            {
                return Err("Invalid form list settings".into());
            }
        }
        FormControlKind::Spinner { min, max, .. } => {
            if min > max || *min < i64::from(i32::MIN) || *max > i64::from(u32::MAX) {
                return Err("Invalid numeric control range".into());
            }
        }
        _ => (),
    }
    Ok(())
}
pub(super) fn validate_link(
    kind: &FormControlKind,
    link: Option<&str>,
    work: &mut usize,
) -> Result<(), String> {
    if let Some(link) = link {
        *work = work
            .checked_sub(link.len().saturating_mul(128))
            .ok_or(LIMIT)?;
        if link.trim().is_empty()
            || matches!(kind, FormControlKind::GroupBox)
            || matches!(kind, FormControlKind::List { selection, .. } if *selection != FormListSelection::Single)
        {
            return Err("This control cannot use that linked cell".into());
        }
    }
    Ok(())
}

pub(super) fn validate_ranges(
    book: &Spreadsheet,
    sheet: usize,
    mut ranges: Vec<(&str, bool)>,
    work: &mut usize,
) -> Result<(), String> {
    // Structural edits can leave authored links as error literals. Keep
    // those formulas, as imported Excel controls do, so they render disabled
    // and undo can restore the original target without losing the control.
    ranges.retain(|(source, _)| !matches!(source.trim(), "#REF!" | "#NAME?"));
    if !ranges.is_empty() {
        let requests = ranges
            .iter()
            .map(|(source, _)| (*source, (sheet, 0, 0)))
            .collect::<Vec<_>>();
        let budget = *work / 2;
        let resolved = book.resolve_ranges(&requests, budget)?;
        *work -= budget;
        for ((_, single), (_, [top, left, bottom, right])) in ranges.iter().zip(resolved) {
            if *single && (top != bottom || left != right) {
                return Err("Control link must identify one cell".into());
            }
            if !single {
                *work = work
                    .checked_sub((bottom - top + 1).saturating_mul(128))
                    .ok_or(LIMIT)?;
            }
        }
    }
    Ok(())
}

fn identities(root: &Element, ids: &mut BTreeSet<String>, work: &mut usize) -> Result<(), String> {
    *work = work.checked_sub(128).ok_or(LIMIT)?;
    if let Some(id) = attr(root, "id") {
        *work = work.checked_sub(id.len()).ok_or(LIMIT)?;
        ids.insert(id.into());
    }
    for child in children(root) {
        identities(child, ids, work)?;
    }
    Ok(())
}
impl Spreadsheet {
    /// Create a batch atomically, sharing one package parse and one resource
    /// update. Caller-supplied identities remain stable across collaborative edits.
    /// Creation never writes linked cells or executes control macros.
    pub fn insert_form_controls(
        &mut self,
        sheet: usize,
        controls: &[(&str, &FormControlDefinition)],
        limit: usize,
    ) -> Result<(), String> {
        let source = self.sheets.get(sheet).ok_or("Unknown worksheet")?;
        if controls.is_empty() {
            return Ok(());
        }
        if source.chart_sheet.is_some() {
            return Err("Form controls require a worksheet".into());
        }
        let mut work = limit;
        let old_key = source.legacy_drawing.as_ref().map(|(key, _)| key.clone());
        let mut graph = if let Some(key) = &old_key {
            self.options
                .vml_drawings
                .get(key)
                .ok_or("Missing control drawing")?
                .as_ref()
                .clone()
        } else {
            let root = "xl/drawings/controls.vml".to_owned();
            Drawing { root: root.clone(), parts: BTreeMap::from([(root, (
                "application/vnd.openxmlformats-officedocument.vmlDrawing".into(),
                Arc::new(format!(r#"<xml xmlns:v="{VML}" xmlns:x="{EXCEL}" xmlns:o="urn:schemas-microsoft-com:office:office"/>"#).into_bytes()),
            ))]) }
        };
        let bytes = &graph
            .parts
            .get(&graph.root)
            .ok_or("Missing control drawing root")?
            .1;
        work = work
            .checked_sub(bytes.len().saturating_mul(16))
            .ok_or(LIMIT)?;
        let mut root = note_vml::parse(bytes)?;
        let mut ids = BTreeSet::new();
        identities(&root, &mut ids, &mut work)?;
        // Include modern-only controls, whose identities do not appear in VML.
        if let Some(controls) = &source.controls {
            let bytes = &controls
                .parts
                .get(&controls.root)
                .ok_or("Missing control properties")?
                .1;
            let modern = parse(bytes, &mut work)?;
            let mut nodes = Vec::new();
            descendants(&modern, "control", &mut nodes, &mut work)?;
            for node in nodes {
                if let Some(id) = attr(node, "shapeId") {
                    ids.insert(format!("_x0000_s{id}"));
                }
            }
        }
        let mut state = source.control_state.clone().map(Ok).unwrap_or_else(|| {
            ControlState::read(source, &self.options, &mut work).map(Option::unwrap_or_default)
        })?;
        let coordinates = DrawingCoordinates::new(
            &source.columns,
            &source.rows,
            [
                source.default_column_width.unwrap_or(48.),
                source.default_row_height.unwrap_or(12.75),
            ],
            &BTreeSet::new(),
            &mut work,
        )?;
        let mut ranges = Vec::new();
        for &(id, definition) in controls {
            if id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                || !id.as_bytes()[0].is_ascii_alphabetic() && id.as_bytes()[0] != b'_'
            {
                return Err("Invalid form control identity".into());
            }
            let shape_type = format!("{id}-type");
            if !ids.insert(id.into()) || !ids.insert(shape_type.clone()) {
                return Err("Form control identity already exists".into());
            }
            validate_label(&definition.label, &mut work)?;
            validate_kind(&definition.kind, &mut work)?;
            validate_link(&definition.kind, definition.link.as_deref(), &mut work)?;
            let kind = definition.kind.object_type();
            if let Some(link) = &definition.link {
                ranges.push((link.as_str(), true));
            }
            let [x, y, width, height] = coordinates.bounds(&definition.anchor)?;
            if [x, y, width, height]
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1e7)
                || width <= 0.
                || height <= 0.
            {
                return Err("Invalid form control placement".into());
            }
            let points = [x, y, x + width, y + height].map(|v| v * 0.75);
            let mut anchor = [0; 8];
            for (i, point) in points.into_iter().enumerate() {
                let (cell, offset) = note_vml::locate(source, i % 2 == 0, point);
                anchor[i * 2] = cell;
                anchor[i * 2 + 1] = offset.round() as i64;
            }
            let moves = !matches!(definition.anchor, DrawingAnchor::Absolute { .. });
            let sizes = matches!(definition.anchor, DrawingAnchor::TwoCell { .. });
            let position =
                ControlAnchor::capture(id.into(), true, anchor, source, moves, sizes, 0.75)?;
            let mut xml = format!(
                r##"<xml xmlns:v="{VML}" xmlns:x="{EXCEL}" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shapetype id="{shape_type}" coordsize="21600,21600" o:spt="201" path="m,l,21600l21600,21600l21600,xe"><v:stroke joinstyle="miter"/><v:path shadowok="f" o:extrusionok="f" strokeok="f" fillok="f" o:connecttype="rect"/><o:lock v:ext="edit" shapetype="t"/></v:shapetype><v:shape id="{id}" type="#{shape_type}" style="position:absolute;margin-left:{}pt;margin-top:{}pt;width:{}pt;height:{}pt;visibility:visible" filled="f" stroked="f" o:insetmode="auto"><v:textbox><div>{}</div></v:textbox><x:ClientData ObjectType="{kind}"><x:MoveWithCells>{moves}</x:MoveWithCells><x:SizeWithCells>{sizes}</x:SizeWithCells><x:Anchor>{}</x:Anchor>"##,
                points[0],
                points[1],
                width * 0.75,
                height * 0.75,
                xml_escape_text(&definition.label),
                anchor.map(|v| v.to_string()).join(", ")
            );
            let mut formula = |field: &str, value: &str| {
                write!(xml, "<x:{field}>{}</x:{field}>", xml_escape_text(value)).unwrap();
                state.formulas.push(ControlFormula {
                    vml: true,
                    part: graph.root.clone(),
                    shape: Some(id.into()),
                    field: field.into(),
                    formula: value.into(),
                });
            };
            if let Some(link) = &definition.link {
                formula("FmlaLink", link);
            }
            if let FormControlKind::List { source, .. } = &definition.kind
                && !source.trim().is_empty()
            {
                formula("FmlaRange", source);
                ranges.push((source.as_str(), false));
            }
            match &definition.kind {
                FormControlKind::List {
                    dropdown,
                    selection,
                    drop_lines,
                    ..
                } => {
                    let selection = match selection {
                        FormListSelection::Single => "Single",
                        FormListSelection::Multiple => "Multi",
                        FormListSelection::Extended => "Extend",
                    };
                    write!(xml, "<x:Sel>0</x:Sel><x:SelType>{selection}</x:SelType><x:DropLines>{drop_lines}</x:DropLines>").unwrap();
                    if *dropdown {
                        xml.push_str("<x:DropStyle>Combo</x:DropStyle>");
                    }
                }
                FormControlKind::Spinner {
                    min,
                    max,
                    increment,
                    page,
                    horizontal,
                    ..
                } => {
                    write!(xml,"<x:Val>{min}</x:Val><x:Min>{min}</x:Min><x:Max>{max}</x:Max><x:Inc>{increment}</x:Inc><x:Page>{page}</x:Page><x:Horiz>{horizontal}</x:Horiz>").unwrap();
                }
                _ => (),
            }
            xml.push_str("</x:ClientData></v:shape></xml>");
            let mut addition = parse(xml.as_bytes(), &mut work)?;
            for mut child in std::mem::take(&mut addition.children) {
                if let Node::Element(element) = &mut child {
                    element.attrs.extend(addition.attrs.clone());
                }
                root.children.push(child);
            }
            root.self_closing = false;
            state.anchors.push(position);
        }
        validate_ranges(self, sheet, ranges, &mut work)?;
        let mut xml = String::new();
        structured::serialize_xml_pretty(
            &root,
            false,
            false,
            structured::xml::Escaping::Unicode,
            &mut xml,
        )
        .map_err(|_| LIMIT)?;
        work = work.checked_sub(xml.len().saturating_mul(2)).ok_or(LIMIT)?;
        graph
            .parts
            .get_mut(&graph.root)
            .ok_or("Missing control drawing root")?
            .1 = Arc::new(xml.into_bytes());
        let encoded = mcp_protocol_rust::json::stringify(&graph.json());
        work.checked_sub(encoded.len()).ok_or(LIMIT)?;
        let key = base64_encode(&sha256_bytes(encoded.as_bytes()));
        // Repoint only this worksheet's note graph. Shape ordinals, positions and
        // shared copies of the original drawing remain unchanged.
        let source = &mut self.sheets[sheet];
        for note in &mut source.comments {
            if let Some(vml) = &mut note.vml
                && Some(&vml.drawing) == old_key.as_ref()
            {
                vml.drawing = key.clone();
            }
        }
        let owned = source
            .legacy_drawing
            .take()
            .map_or_else(Vec::new, |(_, owned)| owned);
        source.legacy_drawing = Some((key.clone(), owned));
        source.control_state = Some(state);
        self.options.vml_drawings.insert(key, Arc::new(graph));
        Ok(())
    }
}
