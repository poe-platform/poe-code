//! Edit properties in retained Excel control parts without replacing their shapes.
use super::super::{control_state::ControlFormula, drawing_package};
use super::*;
use crate::commands::archive::{base64_encode, sha256_bytes};

#[derive(Clone, PartialEq)]
pub struct FormControlProperties {
    pub kind: FormControlKind,
    pub label: String,
    pub link: Option<String>,
}

impl FormControl {
    pub fn properties(&self) -> FormControlProperties {
        let kind = if self.group_box {
            FormControlKind::GroupBox
        } else if self.radio.is_some() {
            FormControlKind::Radio
        } else if let Some(list) = &self.list {
            FormControlKind::List {
                source: list.source.clone().unwrap_or_default(),
                dropdown: list.dropdown,
                selection: if list.extended {
                    FormListSelection::Extended
                } else if list.multiple {
                    FormListSelection::Multiple
                } else {
                    FormListSelection::Single
                },
                drop_lines: list.drop_lines,
            }
        } else if let Some(spinner) = &self.spinner {
            FormControlKind::Spinner {
                scrollbar: spinner.scrollbar,
                min: spinner.min,
                max: spinner.max,
                increment: spinner.increment,
                page: spinner.page,
                horizontal: spinner.horizontal,
            }
        } else {
            FormControlKind::Checkbox
        };
        FormControlProperties {
            kind,
            label: self.label.clone(),
            link: self.link.clone(),
        }
    }
}

fn field(root: &mut Element, old: &str, new: &str, value: Option<&str>, modern: bool) {
    if modern {
        root.attrs.retain(|(key, _)| key != new);
        if let Some(value) = value {
            root.attrs.push((new.into(), value.into()));
        }
    } else {
        let index = root
            .children
            .iter()
            .position(|n| matches!(n,Node::Element(e) if e.namespace == EXCEL && local(e)==old));
        root.children
            .retain(|n| !matches!(n,Node::Element(e) if e.namespace == EXCEL && local(e)==old));
        if let Some(value) = value {
            let prefix = root.tag.rsplit_once(':').map(|(prefix, _)| prefix);
            root.children.insert(
                index.unwrap_or(root.children.len()),
                Node::Element(Element {
                    tag: prefix.map_or_else(|| old.into(), |prefix| format!("{prefix}:{old}")),
                    namespace: EXCEL.into(),
                    attrs: vec![],
                    children: vec![Node::Text(value.into(), None)],
                    self_closing: false,
                }),
            );
            root.self_closing = false;
        }
    }
}
fn settings(root: &mut Element, control: &FormControl, new: &FormControlProperties, modern: bool) {
    let old = control.properties();
    if old.link.is_some()
        && new.link.is_none()
        && control.list.is_none()
        && control.spinner.is_none()
        && !control.group_box
    {
        field(
            root,
            "Checked",
            "checked",
            Some(match (control.checked, modern) {
                (Some(true), true) => "Checked",
                (Some(false), true) => "Unchecked",
                (None, true) => "Mixed",
                (Some(true), false) => "1",
                (Some(false), false) => "0",
                (None, false) => "2",
            }),
            modern,
        );
    }
    if old.link != new.link {
        field(root, "FmlaLink", "fmlaLink", new.link.as_deref(), modern);
    }
    match (&old.kind, &new.kind) {
        (
            FormControlKind::List {
                source: a,
                selection: b,
                drop_lines: c,
                ..
            },
            FormControlKind::List {
                source,
                selection,
                drop_lines,
                ..
            },
        ) => {
            if a != source {
                field(
                    root,
                    "FmlaRange",
                    "fmlaRange",
                    (!source.is_empty()).then_some(source.as_str()),
                    modern,
                );
            }
            if b != selection {
                field(
                    root,
                    "SelType",
                    "seltype",
                    Some(match (selection, modern) {
                        (FormListSelection::Single, false) => "Single",
                        (FormListSelection::Single, true) => "single",
                        (FormListSelection::Multiple, false) => "Multi",
                        (FormListSelection::Multiple, true) => "multi",
                        (FormListSelection::Extended, false) => "Extend",
                        (FormListSelection::Extended, true) => "extend",
                    }),
                    modern,
                );
            }
            if c != drop_lines {
                field(
                    root,
                    "DropLines",
                    "dropLines",
                    Some(&drop_lines.to_string()),
                    modern,
                );
            }
        }
        (
            FormControlKind::Spinner {
                min: a,
                max: b,
                increment: c,
                page: d,
                horizontal: e,
                ..
            },
            FormControlKind::Spinner {
                min,
                max,
                increment,
                page,
                horizontal,
                ..
            },
        ) => {
            for (changed, old, new, value) in [
                (a != min, "Min", "min", min.to_string()),
                (b != max, "Max", "max", max.to_string()),
                (c != increment, "Inc", "inc", increment.to_string()),
                (d != page, "Page", "page", page.to_string()),
                (e != horizontal, "Horiz", "horiz", horizontal.to_string()),
            ] {
                if changed {
                    field(root, old, new, Some(&value), modern);
                }
            }
        }
        _ => (),
    }
}

// Keep the untouched prefix/suffix in their original HTML-like VML text runs.
// Replacement text inherits the first changed run's font and paragraph style.
fn caption(root: &mut Element, replacement: &str, work: &mut usize) -> Result<(), String> {
    let original = text(root);
    *work = work
        .checked_sub((original.len() + replacement.len()).saturating_mul(16))
        .ok_or(LIMIT)?;
    let prefix = original
        .chars()
        .zip(replacement.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>();
    let suffix = original[prefix..]
        .chars()
        .rev()
        .zip(replacement[prefix..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>();
    fn visit(
        root: &mut Element,
        start: usize,
        end: usize,
        insertion: &str,
        offset: &mut usize,
        inserted: &mut bool,
        work: &mut usize,
    ) -> Result<(), String> {
        *work = work.checked_sub(128).ok_or(LIMIT)?;
        for node in &mut root.children {
            match node {
                Node::Text(value, _) | Node::Cdata(value) => {
                    let left = *offset;
                    let right = left + value.len();
                    *offset = right;
                    if right >= start && left <= end {
                        let mut next =
                            value[..start.saturating_sub(left).min(value.len())].to_owned();
                        if !*inserted && (!value.trim().is_empty() || start == end) {
                            next.push_str(insertion);
                            *inserted = true;
                        }
                        next.push_str(&value[end.saturating_sub(left).min(value.len())..]);
                        *node = Node::Text(next, None);
                    }
                }
                Node::Element(e) => visit(e, start, end, insertion, offset, inserted, work)?,
                _ => (),
            }
        }
        Ok(())
    }
    let mut inserted = false;
    visit(
        root,
        prefix,
        original.len() - suffix,
        &replacement[prefix..replacement.len() - suffix],
        &mut 0,
        &mut inserted,
        work,
    )?;
    if !inserted {
        root.children.push(Node::Text(replacement.into(), None));
        root.self_closing = false;
    }
    Ok(())
}
fn serialize(
    graph: &mut Drawing,
    path: &str,
    root: &Element,
    work: &mut usize,
) -> Result<(), String> {
    let mut xml = String::new();
    structured::serialize_xml_pretty(
        root,
        false,
        false,
        structured::xml::Escaping::Unicode,
        &mut xml,
    )
    .map_err(|_| LIMIT)?;
    *work = work.checked_sub(xml.len().saturating_mul(2)).ok_or(LIMIT)?;
    graph.parts.get_mut(path).ok_or("Missing control part")?.1 = Arc::new(xml.into_bytes());
    Ok(())
}

impl Spreadsheet {
    /// Change a batch atomically. Changing a radio link changes its whole group;
    /// conflicting links within a batch are rejected. Linked cells are never written.
    pub fn edit_form_control_properties(
        &mut self,
        sheet: usize,
        updates: &[(&str, &FormControlProperties)],
        limit: usize,
    ) -> Result<(), String> {
        let source = self.sheets.get(sheet).ok_or("Unknown worksheet")?;
        if updates.is_empty() {
            return Ok(());
        }
        let controls = self.form_controls(sheet, limit / 2)?;
        let mut work = limit / 2;
        let by_id = controls
            .iter()
            .map(|c| (c.id.as_str(), c))
            .collect::<BTreeMap<_, _>>();
        let mut edits = BTreeMap::new();
        let mut groups = BTreeMap::new();
        let mut ranges = Vec::new();
        for &(id, new) in updates {
            let control = by_id.get(id).ok_or("Form control no longer exists")?;
            let size = new
                .label
                .len()
                .saturating_add(new.link.as_ref().map_or(0, String::len))
                .saturating_add(match &new.kind {
                    FormControlKind::List { source, .. } => source.len(),
                    _ => 0,
                });
            work = work
                .checked_sub(size.saturating_mul(2).saturating_add(512))
                .ok_or(LIMIT)?;
            if edits.insert(id, new.clone()).is_some() {
                return Err("Duplicate form control edit".into());
            }
            let old = control.properties();
            if old == *new {
                continue;
            }
            if old.kind.object_type() != new.kind.object_type() {
                return Err("Cannot change a form control's type".into());
            }
            if old.label != new.label {
                create::validate_label(&new.label, &mut work)?;
            }
            if old.kind != new.kind {
                create::validate_kind(&new.kind, &mut work)?;
            }
            if new.link != old.link {
                create::validate_link(&new.kind, new.link.as_deref(), &mut work)?;
                if let Some(link) = &new.link {
                    ranges.push((link.as_str(), true));
                }
                if let Some(radio) = &control.radio {
                    if groups
                        .insert(radio.id.as_str(), new.link.clone())
                        .is_some_and(|previous| previous != new.link)
                    {
                        return Err("Conflicting radio group links".into());
                    }
                }
            }
            if let (
                FormControlKind::List { source: old, .. },
                FormControlKind::List { source: new, .. },
            ) = (&old.kind, &new.kind)
            {
                if old != new && !new.trim().is_empty() {
                    ranges.push((new.as_str(), false));
                }
            }
        }
        create::validate_ranges(self, sheet, ranges, &mut work)?;
        for control in &controls {
            if let Some(link) = control
                .radio
                .as_ref()
                .and_then(|r| groups.get(r.id.as_str()))
            {
                work = work
                    .checked_sub(
                        control
                            .label
                            .len()
                            .saturating_add(link.as_ref().map_or(0, String::len))
                            .saturating_add(512),
                    )
                    .ok_or(LIMIT)?;
                let new = edits
                    .entry(control.id.as_str())
                    .or_insert_with(|| control.properties());
                new.link = link.clone();
            }
        }
        edits.retain(|id, new| by_id[id].properties() != *new);
        if edits.is_empty() {
            return Ok(());
        }
        let old_key = source.legacy_drawing.as_ref().map(|(key, _)| key.clone());
        let mut legacy = old_key
            .as_ref()
            .map(|key| {
                self.options
                    .vml_drawings
                    .get(key)
                    .map(|g| g.as_ref().clone())
                    .ok_or("Missing control drawing")
            })
            .transpose()?;
        let mut modern = source.controls.as_deref().cloned();
        let mut drawing = source.drawing.as_deref().cloned();
        let mut state = source
            .control_state
            .clone()
            .ok_or("Missing control state")?;
        for (&id, new) in &edits {
            let control = by_id[id];
            let old = control.properties();
            work = work
                .checked_sub(
                    state
                        .formulas
                        .len()
                        .saturating_add(state.anchors.len())
                        .saturating_mul(128),
                )
                .ok_or(LIMIT)?;
            for (old_field, new_field, before, after) in [
                (
                    "FmlaLink",
                    "fmlaLink",
                    old.link.as_deref(),
                    new.link.as_deref(),
                ),
                (
                    "FmlaRange",
                    "fmlaRange",
                    match &old.kind {
                        FormControlKind::List { source, .. } => Some(source.as_str()),
                        _ => None,
                    },
                    match &new.kind {
                        FormControlKind::List { source, .. } => Some(source.as_str()),
                        _ => None,
                    },
                ),
            ] {
                if before == after {
                    continue;
                }
                state.formulas.retain(|f| {
                    !(f.vml && f.shape.as_deref() == Some(id) && f.field == old_field
                        || !f.vml
                            && Some(&f.part) == control.property.as_ref()
                            && f.field == new_field)
                });
                if let Some(formula) = after.filter(|s| !s.is_empty()) {
                    if state.anchors.iter().any(|a| a.vml && a.shape == id) {
                        state.formulas.push(ControlFormula {
                            vml: true,
                            part: legacy
                                .as_ref()
                                .ok_or("Missing control drawing")?
                                .root
                                .clone(),
                            shape: Some(id.into()),
                            field: old_field.into(),
                            formula: formula.into(),
                        });
                    }
                    if let Some(part) = &control.property {
                        state.formulas.push(ControlFormula {
                            vml: false,
                            part: part.clone(),
                            shape: None,
                            field: new_field.into(),
                            formula: formula.into(),
                        });
                    }
                }
            }
            if old.link.is_some() && new.link.is_none() {
                if let Some(list) = &control.list {
                    state.lists.insert(id.into(), list.selected.clone());
                } else if let Some(spinner) = &control.spinner {
                    state.spinners.insert(id.into(), spinner.value);
                } else if let Some(radio) = &control.radio {
                    work = work
                        .checked_sub(controls.len().saturating_mul(64))
                        .ok_or(LIMIT)?;
                    let selected = controls
                        .iter()
                        .find(|c| {
                            c.radio.as_ref().is_some_and(|r| r.id == radio.id)
                                && c.checked == Some(true)
                        })
                        .map(|c| c.id.clone());
                    if let Some(selected) = selected {
                        state.radios.insert(radio.id.clone(), selected);
                    } else {
                        state.radios.remove(&radio.id);
                    }
                } else if let Some(checked) = control.checked {
                    state.checks.insert(id.into(), checked);
                } else {
                    state.checks.remove(id);
                }
            }
            if let FormControlKind::Spinner { min, max, .. } = &new.kind {
                if let Some(value) = state.spinners.get_mut(id) {
                    *value = (*value).clamp(*min, *max);
                }
            }
            if let Some(path) = &control.property {
                let graph = modern.as_mut().ok_or("Missing control properties")?;
                let mut root = parse(
                    &graph.parts.get(path).ok_or("Missing control part")?.1,
                    &mut work,
                )?;
                settings(&mut root, control, new, true);
                serialize(graph, path, &root, &mut work)?;
            }
        }
        if let Some(graph) = &mut legacy {
            let path = graph.root.clone();
            let bytes = &graph
                .parts
                .get(&path)
                .ok_or("Missing control drawing root")?
                .1;
            work = work
                .checked_sub(bytes.len().saturating_mul(16))
                .ok_or(LIMIT)?;
            let mut root = note_vml::parse(bytes)?;
            fn visit(
                root: &mut Element,
                edits: &BTreeMap<&str, FormControlProperties>,
                controls: &BTreeMap<&str, &FormControl>,
                work: &mut usize,
            ) -> Result<(), String> {
                *work = work.checked_sub(128).ok_or(LIMIT)?;
                if root.namespace == VML && local(root) == "shape" {
                    if let Some(new) = attr(root, "id").and_then(|id| edits.get(id)) {
                        let control = controls[attr(root, "id").unwrap()];
                        let old = control.properties();
                        let mut textbox = false;
                        for node in &mut root.children {
                            if let Node::Element(e) = node {
                                if e.namespace == EXCEL && local(e) == "ClientData" {
                                    settings(e, control, new, false);
                                }
                                if e.namespace == VML && local(e) == "textbox" {
                                    textbox = true;
                                    if old.label != new.label {
                                        caption(e, &new.label, work)?;
                                    }
                                }
                            }
                        }
                        if !textbox && old.label != new.label {
                            root.children.push(Node::Element(Element {
                                tag: "v:textbox".into(),
                                namespace: VML.into(),
                                attrs: vec![("xmlns:v".into(), VML.into())],
                                children: vec![Node::Text(new.label.clone(), None)],
                                self_closing: false,
                            }));
                            root.self_closing = false;
                        }
                    }
                }
                for node in &mut root.children {
                    if let Node::Element(e) = node {
                        visit(e, edits, controls, work)?;
                    }
                }
                Ok(())
            }
            visit(&mut root, &edits, &by_id, &mut work)?;
            serialize(graph, &path, &root, &mut work)?;
        }
        // Worksheet control names are identities used by Excel automation.
        // Use a name as the caption only when no VML or DrawingML caption exists.
        let mut fallback: BTreeSet<&str> = edits
            .keys()
            .copied()
            .filter(|id| !state.anchors.iter().any(|a| a.vml && a.shape == *id))
            .collect();
        if let Some(graph) = &mut drawing {
            let path = graph.root.clone();
            let mut root = parse(
                &graph.parts.get(&path).ok_or("Missing drawing root")?.1,
                &mut work,
            )?;
            fn visit(
                root: &mut Element,
                edits: &BTreeMap<&str, FormControlProperties>,
                controls: &BTreeMap<&str, &FormControl>,
                fallback: &mut BTreeSet<&str>,
                work: &mut usize,
            ) -> Result<bool, String> {
                *work = work.checked_sub(128).ok_or(LIMIT)?;
                let mut changed = false;
                if local(root) == "sp" {
                    for (&id, new) in edits {
                        if controls[id].label == new.label {
                            continue;
                        }
                        if render::matching_shape(root, id, work)?.is_some() {
                            for node in &mut root.children {
                                if let Node::Element(e) = node {
                                    if local(e) == "txBody" {
                                        fallback.remove(id);
                                        changed |= drawing_package::text::edit::replace(
                                            e, &new.label, work,
                                        )?;
                                    }
                                }
                            }
                            break;
                        }
                    }
                } else {
                    for node in &mut root.children {
                        if let Node::Element(e) = node {
                            changed |= visit(e, edits, controls, fallback, work)?;
                        }
                    }
                }
                Ok(changed)
            }
            if visit(&mut root, &edits, &by_id, &mut fallback, &mut work)? {
                serialize(graph, &path, &root, &mut work)?;
            }
        }
        if let Some(graph) = &mut modern
            && !fallback.is_empty()
        {
            let path = graph.root.clone();
            let mut root = parse(
                &graph.parts.get(&path).ok_or("Missing control metadata")?.1,
                &mut work,
            )?;
            fn visit(
                root: &mut Element,
                edits: &BTreeMap<&str, FormControlProperties>,
                controls: &BTreeMap<&str, &FormControl>,
                fallback: &BTreeSet<&str>,
                work: &mut usize,
            ) -> Result<bool, String> {
                *work = work.checked_sub(128).ok_or(LIMIT)?;
                let mut changed = false;
                if local(root) == "control" {
                    if let Some(id) = attr(root, "shapeId").map(|id| format!("_x0000_s{id}")) {
                        if let Some(new) = edits.get(id.as_str()).filter(|p| {
                            fallback.contains(id.as_str()) && p.label != controls[id.as_str()].label
                        }) {
                            root.attrs.retain(|(key, _)| key != "name");
                            root.attrs.push(("name".into(), new.label.clone()));
                            changed = true;
                        }
                    }
                }
                for node in &mut root.children {
                    if let Node::Element(e) = node {
                        changed |= visit(e, edits, controls, fallback, work)?;
                    }
                }
                Ok(changed)
            }
            if visit(&mut root, &edits, &by_id, &fallback, &mut work)? {
                serialize(graph, &path, &root, &mut work)?;
            }
        }
        let key = legacy
            .as_ref()
            .map(|graph| {
                let encoded = mcp_protocol_rust::json::stringify(&graph.json());
                work = work.checked_sub(encoded.len()).ok_or(LIMIT)?;
                Ok::<_, String>(base64_encode(&sha256_bytes(encoded.as_bytes())))
            })
            .transpose()?;
        let source = &mut self.sheets[sheet];
        if let (Some(key), Some(graph)) = (key, legacy) {
            for note in &mut source.comments {
                if let Some(vml) = &mut note.vml {
                    if Some(&vml.drawing) == old_key.as_ref() {
                        vml.drawing = key.clone();
                    }
                }
            }
            let owned = source
                .legacy_drawing
                .take()
                .map_or_else(Vec::new, |(_, owned)| owned);
            source.legacy_drawing = Some((key.clone(), owned));
            self.options.vml_drawings.insert(key, Arc::new(graph));
        }
        source.controls = modern.map(Arc::new);
        source.drawing = drawing.map(Arc::new);
        source.control_state = Some(state);
        Ok(())
    }
}
