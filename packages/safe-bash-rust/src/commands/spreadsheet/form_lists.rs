//! Excel form lists: ISO/IEC 29500-4 Sel/MultiSel and MS-XLSX CT_FormControlPr.
//! Selection indices are one-based; multiple selection ignores FmlaLink.
//! Range lists read the first column, as LibreOffice OCellListSource does in
//! sc/source/ui/unoobj/celllistsource.cxx (d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a).
use super::*;

pub struct FormList {
    pub dropdown: bool,
    pub multiple: bool,
    pub extended: bool,
    pub items: Vec<String>,
    /// Sorted, one-based indices. An empty vector means no selection.
    pub selected: Vec<usize>,
    pub source: Option<String>,
    pub drop_lines: usize,
    pub top: usize,
}

pub(super) fn parse_list(
    legacy: Option<&Element>,
    modern: Option<&Element>,
    id: &str,
    path: Option<&str>,
    state: &super::super::ControlState,
) -> Result<Option<FormList>, String> {
    let kind = modern
        .and_then(|e| attr(e, "objectType"))
        .or_else(|| legacy.and_then(|e| attr(e, "ObjectType")));
    if !matches!(kind, Some("List" | "Drop")) {
        return Ok(None);
    }
    let field = |old, new| {
        modern
            .and_then(|e| attr(e, new))
            .map(str::to_owned)
            .or_else(|| {
                legacy
                    .and_then(|e| children(e).find(|c| c.namespace == EXCEL && local(c) == old))
                    .map(text)
            })
    };
    let selection = field("SelType", "seltype")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let dropdown = kind == Some("Drop");
    let multiple = !dropdown && matches!(selection.as_str(), "multi" | "extend" | "extended");
    let selected = selection_indices(
        field("Sel", "sel").as_deref(),
        multiple
            .then(|| field("MultiSel", "multiSel"))
            .flatten()
            .as_deref(),
    )?;
    let source = state
        .formulas
        .iter()
        .find(|f| f.vml && f.shape.as_deref() == Some(id) && f.field == "FmlaRange")
        .or_else(|| {
            state
                .formulas
                .iter()
                .find(|f| !f.vml && Some(f.part.as_str()) == path && f.field == "fmlaRange")
        })
        .map(|f| f.formula.clone())
        .or_else(|| field("FmlaRange", "fmlaRange"))
        .filter(|s| !s.trim().is_empty());
    let items =
        if let Some(items) = modern.and_then(|e| children(e).find(|c| local(c) == "itemLst")) {
            children(items)
                .filter(|e| local(e) == "item")
                .map(|e| attr(e, "val").unwrap_or("").to_owned())
                .collect()
        } else {
            legacy
                .into_iter()
                .flat_map(children)
                .filter(|e| e.namespace == EXCEL && local(e) == "ListItem")
                .map(text)
                .collect()
        };
    let number = |old, new, default| -> Result<usize, String> {
        field(old, new).map_or(Ok(default), |s| {
            s.trim()
                .parse()
                .map_err(|_| "Invalid list control number".into())
        })
    };
    Ok(Some(FormList {
        dropdown,
        multiple,
        extended: matches!(selection.as_str(), "extend" | "extended"),
        items,
        selected,
        source,
        drop_lines: number("DropLines", "dropLines", 8)?,
        top: number("Val", "val", 0)?,
    }))
}

fn selection_indices(single: Option<&str>, multiple: Option<&str>) -> Result<Vec<usize>, String> {
    let mut indices = Vec::new();
    for value in multiple
        .or(single)
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let index: usize = value
            .parse()
            .map_err(|_| "Invalid list control selection")?;
        if index > 0 {
            indices.push(index);
        }
    }
    indices.sort_unstable();
    indices.dedup();
    Ok(indices)
}

pub(super) fn resolve(
    book: &Spreadsheet,
    sheet: usize,
    controls: &mut [FormControl],
    work: &mut usize,
) -> Result<(), String> {
    let requests = controls
        .iter()
        .filter_map(|c| {
            c.list
                .as_ref()?
                .source
                .as_deref()
                .map(|s| (s, (sheet, 0, 0)))
        })
        .collect::<Vec<_>>();
    let budget = *work / 2;
    let ranges = match book.resolve_ranges(&requests, budget) {
        Ok(ranges) => ranges.into_iter().map(Ok).collect::<Vec<_>>(),
        Err(error) if error.contains("limit") => return Err(error),
        Err(_) => requests
            .iter()
            .map(|request| {
                book.resolve_ranges(&[*request], budget / requests.len())
                    .and_then(|mut ranges| ranges.pop().ok_or("Missing list source".into()))
            })
            .collect(),
    };
    if !requests.is_empty() {
        *work -= budget;
    }
    let mut ranges = ranges.into_iter();
    for control in controls {
        let Some(list) = &mut control.list else {
            continue;
        };
        control.checked = None;
        if list.source.is_some() {
            match ranges.next().ok_or("Missing list source")? {
                Ok((s, [first, column, last, _])) => {
                    *work = work
                        .checked_sub((last - first + 1).saturating_mul(128))
                        .ok_or(LIMIT)?;
                    list.items.clear();
                    for row in first..=last {
                        let value = match book.cell(s, row, column).as_deref() {
                            Some(cell) => {
                                super::super::csv::cell_text(
                                    cell,
                                    None,
                                    book.options.date1904,
                                    super::super::number_format::Mode::ExcelDisplay,
                                    work,
                                )
                                .ok_or(LIMIT)?
                                .0
                            }
                            None => String::new(),
                        };
                        *work = work.checked_sub(value.len()).ok_or(LIMIT)?;
                        list.items.push(value);
                    }
                }
                Err(error) => {
                    control.enabled = false;
                    control.error = Some(error);
                }
            }
        }
        *work = work
            .checked_sub(
                list.items
                    .iter()
                    .map(|s| s.len().saturating_add(128))
                    .sum::<usize>(),
            )
            .ok_or(LIMIT)?;
        if let Some((s, r, c)) = control.target {
            list.selected.clear();
            if let Some(Value::Number(n)) =
                book.cell(s, r, c).as_deref().and_then(|c| c.value.as_ref())
                && n.is_finite()
                && n.fract() == 0.
                && *n > 0.
                && *n <= list.items.len() as f64
            {
                list.selected.push(*n as usize);
            }
        } else if let Some(selected) = book.sheets[sheet]
            .control_state
            .as_ref()
            .and_then(|s| s.lists.get(&control.id))
        {
            list.selected.clone_from(selected);
        }
        list.selected.retain(|i| *i > 0 && *i <= list.items.len());
        if !list.multiple {
            list.selected.truncate(1);
        }
    }
    Ok(())
}

impl FormList {
    pub fn validate_selection(&self, selected: &[usize]) -> Result<(), String> {
        if (!self.multiple && selected.len() > 1)
            || selected.iter().any(|i| *i == 0 || *i > self.items.len())
            || selected.windows(2).any(|p| p[0] >= p[1])
        {
            return Err("Invalid list control selection".into());
        }
        Ok(())
    }
}

impl Spreadsheet {
    pub fn select_form_list(
        &mut self,
        sheet: usize,
        id: &str,
        selected: &[usize],
        limit: usize,
    ) -> Result<(), String> {
        let control = self
            .form_controls(sheet, limit / 2)?
            .into_iter()
            .find(|c| c.id == id && c.list.is_some())
            .ok_or("List control no longer exists")?;
        if !control.enabled {
            return Err(control.error.unwrap_or("List control is disabled".into()));
        }
        let list = control.list.unwrap();
        list.validate_selection(selected)?;
        if selected == list.selected {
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
                &[(s, r, c, &selected.first().copied().unwrap_or(0).to_string())],
                limit / 2,
            )?;
        } else {
            self.sheets[sheet]
                .control_state
                .as_mut()
                .ok_or("Missing list state")?
                .lists
                .insert(id.into(), selected.to_vec());
        }
        Ok(())
    }
}

pub(super) fn apply_vml(client: &mut Element, list: &FormList) -> Result<bool, String> {
    let mut changed = false;
    for (field, value) in selection_fields(list, true) {
        let prefix = client.tag.rsplit_once(':').map_or("", |(p, _)| p);
        let tag = if prefix.is_empty() {
            field.into()
        } else {
            format!("{prefix}:{field}")
        };
        if let Some(node) = client.children.iter_mut().find_map(|n| match n {
            Node::Element(e) if e.namespace == EXCEL && local(e) == field => Some(e),
            _ => None,
        }) {
            if text(node).trim() == value {
                continue;
            }
            node.children = vec![Node::Text(value, None)];
            node.self_closing = false;
        } else {
            if value.is_empty() || value == "0" {
                continue;
            }
            client.children.push(Node::Element(Element {
                tag,
                namespace: EXCEL.into(),
                attrs: vec![],
                children: vec![Node::Text(value, None)],
                self_closing: false,
            }));
        }
        changed = true;
    }
    Ok(changed)
}

fn selection_fields(list: &FormList, vml: bool) -> Vec<(&'static str, String)> {
    let mut fields = vec![(
        if vml { "Sel" } else { "sel" },
        list.selected.first().copied().unwrap_or(0).to_string(),
    )];
    if list.multiple {
        fields.push((
            if vml { "MultiSel" } else { "multiSel" },
            list.selected
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join(","),
        ));
    }
    fields
}

pub(super) fn apply_modern(root: &mut Element, list: &FormList) -> Result<bool, String> {
    let mut changed = false;
    for (field, value) in selection_fields(list, false) {
        if let Some((_, old)) = root.attrs.iter_mut().find(|(k, _)| k == field) {
            if old.trim() == value {
                continue;
            }
            *old = value;
        } else {
            if value.is_empty() || value == "0" {
                continue;
            }
            root.attrs.push((field.into(), value));
        }
        changed = true;
    }
    Ok(changed)
}

pub(super) fn render(
    control: &FormControl,
    list: &FormList,
    [width, height]: [f64; 2],
    mut work: usize,
) -> Result<String, String> {
    use super::super::xml_escape_text;
    work = work.checked_sub(1024).ok_or(LIMIT)?;
    let id = format!(
        "list-{}",
        crate::commands::archive::base64_encode(control.id.as_bytes())
    );
    let inner_width = (width - if list.dropdown { 20. } else { 4. }).max(0.);
    let mut content = String::new();
    let start = if list.dropdown {
        list.selected
            .first()
            .copied()
            .unwrap_or(0)
            .saturating_sub(1)
    } else {
        list.top.min(list.items.len().saturating_sub(1))
    };
    let count = if list.dropdown {
        usize::from(!list.selected.is_empty())
    } else {
        ((height - 2.).max(0.) / 18.).ceil() as usize
    };
    for (offset, item) in list.items.iter().enumerate().skip(start).take(count) {
        work = work
            .checked_sub(item.len().saturating_mul(6).saturating_add(256))
            .ok_or(LIMIT)?;
        let y = if list.dropdown {
            ((height - 18.) / 2.).max(0.)
        } else {
            1. + (offset - start) as f64 * 18.
        };
        let selected = !list.dropdown && list.selected.binary_search(&(offset + 1)).is_ok();
        if selected {
            content.push_str(&format!(
                r#"<rect x="1" y="{y}" width="{}" height="18" fill="var(--list-selected)"/>"#,
                (width - 2.).max(0.)
            ));
        }
        content.push_str(&format!(r#"<text x="4" y="{}" fill="{}" font-family="Tahoma,Arial,sans-serif" font-size="13.333">{}</text>"#, y + 14., if selected {"var(--list-selected-ink)"} else {"var(--list-ink)"}, xml_escape_text(item)));
    }
    let arrow = if list.dropdown {
        let x = (width - 10.).max(0.);
        let y = height / 2.;
        format!(
            r#"<path d="M{} {}l4 4 4-4" fill="none" stroke="var(--list-ink)" stroke-width="1.5"/>"#,
            x - 4.,
            y - 2.
        )
    } else {
        String::new()
    };
    let opacity = if control.enabled { 1. } else { 0.5 };
    let svg = format!(
        r##"<svg class="form-list" xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}"><style>svg{{--list-bg:#fff;--list-ink:#222;--list-selected:#dbeafe;--list-selected-ink:#172554;--list-border:#888}}@media(prefers-color-scheme:dark){{svg{{--list-bg:#222;--list-ink:#ddd;--list-selected:#1e3a5f;--list-selected-ink:#fff;--list-border:#aaa}}}}</style><defs><clipPath id="{id}"><rect x="2" y="1" width="{inner_width}" height="{}"/></clipPath></defs><g opacity="{opacity}"><rect x="0.5" y="0.5" width="{}" height="{}" fill="var(--list-bg)" stroke="var(--list-border)"/><g clip-path="url(#{id})">{content}</g>{arrow}</g></svg>"##,
        (height - 2.).max(0.),
        (width - 1.).max(0.),
        (height - 1.).max(0.)
    );
    work.checked_sub(svg.len()).ok_or(LIMIT)?;
    Ok(svg)
}
