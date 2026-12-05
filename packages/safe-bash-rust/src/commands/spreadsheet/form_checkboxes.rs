//! Floating Excel form controls. Package resources stay immutable; unlinked
//! values are small independent overrides and linked values use the formula AST.
use super::{
    ControlAnchor, Drawing, DrawingAnchor, DrawingMarker, Spreadsheet,
    model::{Sheet, Value},
    note_vml,
};
use crate::commands::{archive::office_xml, structured};
use office_package_rust::xml::{self, Element, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

const VML: &str = "urn:schemas-microsoft-com:vml";
const EXCEL: &str = "urn:schemas-microsoft-com:office:excel";
const PROPS: &str = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const LIMIT: &str = "Checkboxes exceed their calculation limit";

#[path = "form_lists.rs"]
mod lists;
#[path = "form_radios.rs"]
mod radios;
pub use lists::FormList;
#[path = "form_spinners.rs"]
mod spinners;
pub use spinners::FormSpinner;
#[path = "form_control_create.rs"]
mod create;
pub use create::{FormControlDefinition, FormControlKind, FormListSelection};
#[path = "form_control_properties.rs"]
mod edit;
pub use edit::FormControlProperties;
#[path = "form_checkbox_render.rs"]
mod render;

/// Resolved Excel form control, without mutating retained package resources.
pub struct FormControl {
    pub id: String,
    pub label: String,
    /// Left, top, width and height in worksheet pixels.
    pub bounds: [f64; 4],
    /// Cell-relative placement for hosts with personal row/column sizes or filters.
    pub anchor: DrawingAnchor,
    /// None is Excel's indeterminate state.
    pub checked: Option<bool>,
    pub enabled: bool,
    pub visible: bool,
    pub printable: bool,
    pub link: Option<String>,
    pub target: Option<(usize, usize, usize)>,
    pub error: Option<String>,
    pub radio: Option<FormRadioGroup>,
    /// Decorative group boxes cannot be selected or linked to a cell.
    pub group_box: bool,
    pub list: Option<FormList>,
    pub spinner: Option<FormSpinner>,
    flat: bool,
    property: Option<String>,
}

/// Compatibility name for callers that only request checkboxes.
pub type FormCheckbox = FormControl;

pub struct FormRadioGroup {
    /// Stable worksheet-local group identity; the group box shape or "default".
    pub id: String,
    /// Excel linked cells store the one-based member index.
    pub index: usize,
    pub label: String,
}

fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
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
fn text(e: &Element) -> String {
    let mut result = String::new();
    for node in &e.children {
        match node {
            Node::Text(t, _) | Node::Cdata(t) => result.push_str(t),
            Node::Element(e) => result.push_str(&text(e)),
            _ => (),
        }
    }
    result
}
fn parse(bytes: &[u8], work: &mut usize) -> Result<Element, String> {
    *work = work
        .checked_sub(bytes.len().saturating_mul(16))
        .ok_or(LIMIT)?;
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
        .ok_or("Missing checkbox XML root".into())
}
fn descendants<'a>(
    e: &'a Element,
    name: &str,
    result: &mut Vec<&'a Element>,
    work: &mut usize,
) -> Result<(), String> {
    *work = work.checked_sub(64).ok_or(LIMIT)?;
    if local(e) == name {
        result.push(e);
    }
    for child in children(e) {
        descendants(child, name, result, work)?;
    }
    Ok(())
}
fn state(value: Option<&str>) -> Result<Option<bool>, String> {
    match value.map(str::trim) {
        None | Some("0" | "Unchecked" | "False" | "false") => Ok(Some(false)),
        Some("1" | "Checked" | "True" | "true") => Ok(Some(true)),
        Some("2" | "Mixed") => Ok(None),
        _ => Err("Invalid checkbox state".into()),
    }
}
fn properties(
    graph: Option<&Drawing>,
    work: &mut usize,
) -> Result<BTreeMap<String, (String, Element, Element)>, String> {
    let Some(graph) = graph else {
        return Ok(BTreeMap::new());
    };
    let root = parse(
        &graph
            .parts
            .get(&graph.root)
            .ok_or("Missing checkbox control part")?
            .1,
        work,
    )?;
    let (directory, file) = graph
        .root
        .rsplit_once('/')
        .ok_or("Invalid checkbox control part")?;
    let rels = graph
        .parts
        .get(&format!("{directory}/_rels/{file}.rels"))
        .map(|(_, bytes)| parse(bytes, work))
        .transpose()?;
    let mut controls = Vec::new();
    descendants(&root, "control", &mut controls, work)?;
    let mut result = BTreeMap::new();
    for control in controls {
        let Some(id) = attr(control, "shapeId") else {
            continue;
        };
        let Some(rid) = control
            .attrs
            .iter()
            .find(|(key, _)| key.ends_with(":id"))
            .map(|(_, value)| value)
        else {
            continue;
        };
        let relation = rels
            .as_ref()
            .and_then(|rels| children(rels).find(|r| attr(r, "Id") == Some(rid)));
        let Some(relation) = relation.filter(|r| attr(r, "TargetMode") != Some("External")) else {
            continue;
        };
        let target = attr(relation, "Target").ok_or("Missing checkbox property target")?;
        let path = crate::vfs::resolve_posix_path(&format!("/{directory}"), target)
            .trim_start_matches('/')
            .to_owned();
        let Some((kind, bytes)) = graph.parts.get(&path) else {
            return Err("Missing checkbox property part".into());
        };
        if kind != "application/vnd.ms-excel.controlproperties+xml" {
            continue;
        }
        let property = parse(bytes, work)?;
        if property.namespace == PROPS
            && matches!(
                attr(&property, "objectType"),
                Some("CheckBox" | "Radio" | "GroupBox" | "List" | "Drop" | "Spin" | "Scroll")
            )
            && result
                .insert(format!("_x0000_s{id}"), (path, property, control.clone()))
                .is_some()
        {
            return Err("Duplicate checkbox identity".into());
        }
    }
    Ok(result)
}

fn placement(
    anchor: &ControlAnchor,
    source: &Sheet<String>,
) -> Result<([f64; 4], DrawingAnchor), String> {
    let (points, cells) = anchor.placement(source);
    let bounds = [
        points[0] / 0.75,
        points[1] / 0.75,
        (points[2] - points[0]) / 0.75,
        (points[3] - points[1]) / 0.75,
    ];
    if bounds.iter().any(|n| !n.is_finite()) || bounds[2] < 0. || bounds[3] < 0. {
        return Err("Invalid checkbox bounds".into());
    }
    let scale = if anchor.vml {
        anchor.pixel_size
    } else {
        1. / 12700.
    };
    let marker = |i: usize| DrawingMarker {
        column: cells[i] as usize,
        column_offset: (cells[i + 1] as f64 * scale * 12700.).round() as i64,
        row: cells[i + 2] as usize,
        row_offset: (cells[i + 3] as f64 * scale * 12700.).round() as i64,
    };
    let placement = if !anchor.moves && !anchor.sizes {
        DrawingAnchor::Absolute {
            x: (points[0] * 12700.).round() as i64,
            y: (points[1] * 12700.).round() as i64,
            width: (bounds[2] * 9525.).round() as i64,
            height: (bounds[3] * 9525.).round() as i64,
        }
    } else if anchor.sizes {
        DrawingAnchor::TwoCell {
            from: marker(0),
            to: marker(4),
        }
    } else {
        DrawingAnchor::OneCell {
            from: marker(0),
            width: (bounds[2] * 9525.).round() as i64,
            height: (bounds[3] * 9525.).round() as i64,
        }
    };
    Ok((bounds, placement))
}

impl Spreadsheet {
    pub fn form_checkboxes(&self, sheet: usize, limit: usize) -> Result<Vec<FormCheckbox>, String> {
        Ok(self
            .form_controls(sheet, limit)?
            .into_iter()
            .filter(|c| {
                c.radio.is_none() && !c.group_box && c.list.is_none() && c.spinner.is_none()
            })
            .collect())
    }

    pub fn form_controls(&self, sheet: usize, limit: usize) -> Result<Vec<FormControl>, String> {
        let source = self.sheets.get(sheet).ok_or("Unknown worksheet")?;
        let mut work = limit;
        let root = source
            .legacy_drawing
            .as_ref()
            .map(|(drawing, _)| {
                let graph = self
                    .options
                    .vml_drawings
                    .get(drawing)
                    .ok_or("Missing checkbox drawing")?;
                let bytes = &graph
                    .parts
                    .get(&graph.root)
                    .ok_or("Missing checkbox drawing root")?
                    .1;
                work = work
                    .checked_sub(bytes.len().saturating_mul(16))
                    .ok_or(LIMIT)?;
                note_vml::parse(bytes)
            })
            .transpose()?;
        let mut props = properties(source.controls.as_deref(), &mut work)?;
        let mut shapes = Vec::new();
        if let Some(root) = &root {
            descendants(root, "shape", &mut shapes, &mut work)?;
        }
        let mut identities = BTreeSet::new();
        let mut result = Vec::new();
        let mut groups = Vec::new();
        for shape in shapes {
            if shape.namespace != VML {
                continue;
            }
            let Some(client) = children(shape).find(|c| {
                c.namespace == EXCEL
                    && local(c) == "ClientData"
                    && matches!(
                        attr(c, "ObjectType"),
                        Some("Checkbox" | "Radio" | "GBox" | "List" | "Drop" | "Spin" | "Scroll")
                    )
            }) else {
                continue;
            };
            let id = attr(shape, "id").ok_or("Missing checkbox identity")?;
            if !identities.insert(id.to_owned()) {
                return Err("Duplicate checkbox identity".into());
            }
            let field = |name| {
                children(client)
                    .find(|c| c.namespace == EXCEL && local(c) == name)
                    .map(text)
            };
            let (property, modern, metadata) = props
                .remove(id)
                .map_or((None, None, None), |(path, p, control)| {
                    (Some(path), Some(p), Some(control))
                });
            let control_state = source
                .control_state
                .as_ref()
                .ok_or("Missing checkbox anchors")?;
            let anchor = control_state
                .anchors
                .iter()
                .find(|a| a.vml && a.shape == id)
                .ok_or("Missing checkbox anchor")?;
            let (bounds, placement) = placement(anchor, source)?;
            let radio = (attr(client, "ObjectType") == Some("Radio")).then(|| FormRadioGroup {
                id: String::new(),
                index: 0,
                label: String::new(),
            });
            let textbox = children(shape).find(|e| e.namespace == VML && local(e) == "textbox");
            let label = textbox
                .map(text)
                .unwrap_or_default()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let group_box = attr(client, "ObjectType") == Some("GBox");
            if group_box {
                groups.push((id.to_owned(), label.clone(), bounds));
            }
            let flat = modern
                .as_ref()
                .and_then(|p| attr(p, "noThreeD"))
                .map(|v| matches!(v, "1" | "true"))
                .unwrap_or_else(|| {
                    field("NoThreeD").is_some_and(|v| !matches!(v.trim(), "0" | "false" | "False"))
                });
            let linked = field("FmlaLink");
            let link = control_state
                .formulas
                .iter()
                .find(|f| f.vml && f.shape.as_deref() == Some(id) && f.field == "FmlaLink")
                .map(|f| f.formula.clone())
                .or_else(|| {
                    control_state
                        .formulas
                        .iter()
                        .find(|f| {
                            !f.vml && property.as_ref() == Some(&f.part) && f.field == "fmlaLink"
                        })
                        .map(|f| f.formula.clone())
                })
                .or_else(|| {
                    modern
                        .as_ref()
                        .and_then(|p| attr(p, "fmlaLink"))
                        .map(str::to_owned)
                })
                .or(linked)
                .filter(|s| !s.trim().is_empty());
            let legacy = field("Checked");
            let checked = control_state
                .checks
                .get(id)
                .copied()
                .map(Some)
                .unwrap_or(state(
                    modern
                        .as_ref()
                        .and_then(|p| attr(p, "checked"))
                        .or(legacy.as_deref()),
                )?);
            let settings = metadata
                .as_ref()
                .and_then(|m| children(m).find(|c| local(c) == "controlPr"));
            let enabled = settings.and_then(|c| attr(c, "disabled")).map_or_else(
                || field("Disabled").is_none_or(|s| matches!(s.trim(), "0" | "False" | "false")),
                |s| matches!(s.trim(), "0" | "false"),
            );
            // Excel hides the DrawingML fallback even for visible controls.
            // VML visibility belongs to the live control, as in LibreOffice's
            // vmlshapecontext.cxx; PrintObject defaults to true.
            let visible = attr(shape, "style")
                .unwrap_or("")
                .split(';')
                .filter_map(|declaration| declaration.split_once(':'))
                .rfind(|(key, _)| key.trim().eq_ignore_ascii_case("visibility"))
                .is_none_or(|(_, value)| !value.trim().eq_ignore_ascii_case("hidden"));
            let printable = settings
                .and_then(|c| attr(c, "print"))
                .map(|s| !matches!(s.trim(), "0" | "false"))
                .unwrap_or_else(|| {
                    field("PrintObject")
                        .is_none_or(|s| !matches!(s.trim(), "0" | "False" | "false" | "f"))
                });
            work = work
                .checked_sub(label.len() + id.len() + 512)
                .ok_or(LIMIT)?;
            let list = lists::parse_list(
                Some(client),
                modern.as_ref(),
                id,
                property.as_deref(),
                control_state,
            )?;
            let spinner = spinners::parse_spinner(Some(client), modern.as_ref(), bounds)?;
            result.push(FormControl {
                id: id.into(),
                label,
                bounds,
                anchor: placement,
                checked,
                enabled,
                visible,
                printable,
                link,
                target: None,
                error: None,
                property,
                radio,
                group_box,
                list,
                spinner,
                flat,
            });
        }
        if !props.is_empty() {
            let drawing = source
                .drawing
                .as_ref()
                .map(|g| {
                    parse(
                        &g.parts.get(&g.root).ok_or("Missing drawing root")?.1,
                        &mut work,
                    )
                })
                .transpose()?;
            let control_state = source
                .control_state
                .as_ref()
                .ok_or("Missing checkbox anchors")?;
            for (id, (path, property, control)) in props {
                let shape_id = attr(&control, "shapeId").ok_or("Missing checkbox identity")?;
                let anchor = control_state
                    .anchors
                    .iter()
                    .find(|a| !a.vml && !a.drawing && a.shape == shape_id)
                    .ok_or("Missing checkbox anchor")?;
                let (bounds, anchor) = placement(anchor, source)?;
                let group_box = attr(&property, "objectType") == Some("GroupBox");
                let flat = attr(&property, "noThreeD").is_some_and(|v| matches!(v, "1" | "true"));
                let radio =
                    (attr(&property, "objectType") == Some("Radio")).then(|| FormRadioGroup {
                        id: String::new(),
                        index: 0,
                        label: String::new(),
                    });
                let caption = drawing
                    .as_ref()
                    .map(|root| render::matching_shape(root, &id, &mut work))
                    .transpose()?
                    .flatten();
                let label = caption
                    .and_then(|s| children(s).find(|c| local(c) == "txBody"))
                    .map(text)
                    .unwrap_or_else(|| attr(&control, "name").unwrap_or("").into())
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if group_box {
                    groups.push((id.clone(), label.clone(), bounds));
                }
                let settings = children(&control).find(|c| local(c) == "controlPr");
                let link = control_state
                    .formulas
                    .iter()
                    .find(|f| !f.vml && f.part == path && f.field == "fmlaLink")
                    .map(|f| f.formula.clone())
                    .or_else(|| attr(&property, "fmlaLink").map(str::to_owned))
                    .filter(|s| !s.trim().is_empty());
                let checked = control_state
                    .checks
                    .get(&id)
                    .copied()
                    .map(Some)
                    .unwrap_or(state(attr(&property, "checked"))?);
                let enabled = settings
                    .and_then(|c| attr(c, "disabled"))
                    .is_none_or(|s| matches!(s.trim(), "0" | "false"));
                let printable = settings
                    .and_then(|c| attr(c, "print"))
                    .is_none_or(|s| !matches!(s.trim(), "0" | "false"));
                work = work
                    .checked_sub(label.len() + id.len() + 512)
                    .ok_or(LIMIT)?;
                let list =
                    lists::parse_list(None, Some(&property), &id, Some(&path), control_state)?;
                let spinner = spinners::parse_spinner(None, Some(&property), bounds)?;
                result.push(FormControl {
                    id,
                    label,
                    bounds,
                    anchor,
                    checked,
                    enabled,
                    visible: true,
                    printable,
                    link,
                    target: None,
                    error: None,
                    property: Some(path),
                    radio,
                    group_box,
                    list,
                    spinner,
                    flat,
                });
            }
        }
        for control in result.iter_mut().filter(|c| c.group_box) {
            control.link = None;
            control.checked = None;
            control.enabled = false;
        }
        let radio_groups = radios::group(&mut result, &groups, &mut work)?;
        let linked = result
            .iter()
            .enumerate()
            .filter_map(|(i, c)| {
                c.link
                    .as_deref()
                    .filter(|_| !c.list.as_ref().is_some_and(|l| l.multiple))
                    .map(|s| (i, s))
            })
            .collect::<Vec<_>>();
        if !linked.is_empty() {
            let requests = linked
                .iter()
                .map(|(_, s)| (*s, (sheet, 0, 0)))
                .collect::<Vec<_>>();
            let budget = work / 2;
            let resolved = match self.resolve_ranges(&requests, budget) {
                Ok(ranges) => ranges.into_iter().map(Ok).collect::<Vec<_>>(),
                Err(error) if error.contains("limit") => return Err(error),
                Err(_) => requests
                    .iter()
                    .map(|request| {
                        self.resolve_ranges(&[*request], budget / requests.len())
                            .and_then(|mut ranges| {
                                ranges.pop().ok_or("Missing checkbox linked cell".into())
                            })
                    })
                    .collect(),
            };
            let indices = linked.iter().map(|(i, _)| *i).collect::<Vec<_>>();
            drop(linked);
            for (i, range) in indices.into_iter().zip(resolved) {
                let control = &mut result[i];
                match range {
                    Ok((s, [r, c, bottom, right])) if r == bottom && c == right => {
                        control.target = Some((s, r, c));
                        if control.radio.is_none()
                            && control.list.is_none()
                            && control.spinner.is_none()
                        {
                            control.checked = match self
                                .cell(s, r, c)
                                .as_deref()
                                .and_then(|cell| cell.value.as_ref())
                            {
                                None | Some(Value::Empty) => Some(false),
                                Some(Value::Bool(value)) => Some(*value),
                                Some(Value::Number(value)) => Some(*value != 0.),
                                _ => None,
                            };
                        }
                    }
                    Ok(_) => {
                        control.enabled = false;
                        control.error = Some("Checkbox link must identify one cell".into());
                    }
                    Err(error) if error.contains("limit") => return Err(error),
                    Err(error) => {
                        control.enabled = false;
                        control.error = Some(error);
                    }
                }
            }
        }
        radios::resolve(self, sheet, &mut result, &radio_groups, &mut work)?;
        lists::resolve(self, sheet, &mut result, &mut work)?;
        spinners::resolve(self, sheet, &mut result)?;
        Ok(result)
    }

    pub fn set_form_checkbox(
        &mut self,
        sheet: usize,
        id: &str,
        checked: bool,
        limit: usize,
    ) -> Result<(), String> {
        let control = self
            .form_checkboxes(sheet, limit / 2)?
            .into_iter()
            .find(|c| c.id == id)
            .ok_or("Checkbox no longer exists")?;
        if !control.enabled {
            return Err(control.error.unwrap_or("Checkbox is disabled".into()));
        }
        if control.checked == Some(checked) {
            return Ok(());
        }
        if let Some((s, r, c)) = control.target {
            if self
                .spill_range(s, r, c)
                .is_some_and(|range| range[..2] != [r, c])
            {
                return Err("Cannot edit part of an array formula".into());
            }
            self.edit(
                &[(s, r, c, if checked { "TRUE" } else { "FALSE" })],
                limit / 2,
            )?;
        } else {
            self.sheets[sheet]
                .control_state
                .as_mut()
                .ok_or("Missing checkbox state")?
                .checks
                .insert(id.into(), checked);
        }
        Ok(())
    }
}

pub(super) fn apply(
    graph: &mut Drawing,
    vml: bool,
    controls: &[FormCheckbox],
    work: &mut usize,
) -> Result<(), String> {
    if controls.is_empty() {
        return Ok(());
    }
    fn update(
        e: &mut Element,
        controls: &[FormCheckbox],
        work: &mut usize,
    ) -> Result<bool, String> {
        *work = work.checked_sub(64).ok_or(LIMIT)?;
        let id = attr(e, "id").unwrap_or("");
        if e.namespace == VML
            && local(e) == "shape"
            && let Some(control) = controls
                .iter()
                .find(|c| c.id == id && c.error.is_none() && !c.group_box)
        {
            for node in &mut e.children {
                let Node::Element(client) = node else {
                    continue;
                };
                if client.namespace != EXCEL || local(client) != "ClientData" {
                    continue;
                }
                if let Some(list) = &control.list {
                    return lists::apply_vml(client, list);
                }
                if let Some(spinner) = &control.spinner {
                    return spinners::apply_vml(client, spinner);
                }
                let value = match control.checked {
                    Some(false) => "0",
                    Some(true) => "1",
                    None => "2",
                };
                let prefix = client.tag.rsplit_once(':').map_or("", |(p, _)| p);
                let tag = if prefix.is_empty() {
                    "Checked".into()
                } else {
                    format!("{prefix}:Checked")
                };
                if let Some(node) = client.children.iter_mut().find_map(|n| {
                    if let Node::Element(e) = n {
                        (e.namespace == EXCEL && local(e) == "Checked").then_some(e)
                    } else {
                        None
                    }
                }) {
                    if text(node).trim() == value {
                        return Ok(false);
                    }
                    node.children = vec![Node::Text(value.into(), None)];
                    node.self_closing = false;
                } else {
                    if control.checked == Some(false) {
                        return Ok(false);
                    }
                    client.children.push(Node::Element(Element {
                        tag,
                        namespace: EXCEL.into(),
                        attrs: vec![],
                        children: vec![Node::Text(value.into(), None)],
                        self_closing: false,
                    }));
                }
                return Ok(true);
            }
        }
        let mut changed = false;
        for node in &mut e.children {
            if let Node::Element(e) = node {
                changed |= update(e, controls, work)?;
            }
        }
        Ok(changed)
    }
    for (path, (kind, bytes)) in &mut graph.parts {
        if vml && path != &graph.root
            || !vml && kind != "application/vnd.ms-excel.controlproperties+xml"
        {
            continue;
        }
        let mut root = if vml {
            *work = work
                .checked_sub(bytes.len().saturating_mul(16))
                .ok_or(LIMIT)?;
            note_vml::parse(bytes)?
        } else {
            parse(bytes, work)?
        };
        let changed = if vml {
            update(&mut root, controls, work)?
        } else if let Some(control) = controls
            .iter()
            .find(|c| c.property.as_ref() == Some(path) && c.error.is_none() && !c.group_box)
        {
            if let Some(list) = &control.list {
                lists::apply_modern(&mut root, list)?
            } else if let Some(spinner) = &control.spinner {
                spinners::apply_modern(&mut root, spinner)?
            } else {
                let value = match control.checked {
                    Some(false) => "Unchecked",
                    Some(true) => "Checked",
                    None => "Mixed",
                };
                if state(attr(&root, "checked"))? == control.checked {
                    false
                } else {
                    if let Some((_, v)) = root.attrs.iter_mut().find(|(k, _)| k == "checked") {
                        *v = value.into();
                    } else {
                        root.attrs.push(("checked".into(), value.into()));
                    }
                    true
                }
            }
        } else {
            false
        };
        if changed {
            let mut output = String::new();
            structured::serialize_xml_pretty(
                &root,
                false,
                false,
                structured::xml::Escaping::Unicode,
                &mut output,
            )
            .map_err(|_| LIMIT)?;
            *work = work.checked_sub(output.len()).ok_or(LIMIT)?;
            *bytes = Arc::new(output.into_bytes());
        }
    }
    Ok(())
}
