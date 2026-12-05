//! Form controls use group-box containment, independently of ActiveX controls.
//! This follows LibreOffice oox/source/vml/vmldrawing.cxx and its
//! testActiveXOptionButtonGroup regression (MPL-2.0), revision
//! d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a. Partial overlap is not containment.
use super::*;

pub(super) fn group(
    controls: &mut [FormControl],
    boxes: &[(String, String, [f64; 4])],
    work: &mut usize,
) -> Result<BTreeMap<String, Vec<usize>>, String> {
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, control) in controls.iter_mut().enumerate() {
        let Some(radio) = &mut control.radio else {
            continue;
        };
        *work = work.checked_sub(128).ok_or(LIMIT)?;
        radio.id = "default".into();
        radio.label = "Options".into();
        let [x, y, w, h] = control.bounds;
        for (id, label, [left, top, width, height]) in boxes {
            *work = work.checked_sub(64).ok_or(LIMIT)?;
            if x >= *left && y >= *top && x + w <= left + width && y + h <= top + height {
                radio.id = id.clone();
                radio.label = label.clone();
                break;
            }
        }
        let members = groups.entry(radio.id.clone()).or_default();
        members.push(i);
        radio.index = members.len();
    }
    // Excel may store FmlaLink on only one member. Resolve it through the same
    // AST as checkboxes, then verify that all explicit links agree below.
    for members in groups.values() {
        let link = members.iter().find_map(|&i| controls[i].link.clone());
        if let Some(link) = link {
            for &i in members {
                *work = work.checked_sub(link.len() + 64).ok_or(LIMIT)?;
                if controls[i].link.is_none() {
                    controls[i].link = Some(link.clone());
                }
            }
        }
    }
    Ok(groups)
}

pub(super) fn resolve(
    book: &Spreadsheet,
    sheet: usize,
    controls: &mut [FormControl],
    groups: &BTreeMap<String, Vec<usize>>,
    work: &mut usize,
) -> Result<(), String> {
    for (group, members) in groups {
        *work = work
            .checked_sub(members.len().saturating_mul(256))
            .ok_or(LIMIT)?;
        let target = controls[members[0]].target;
        let error = members
            .iter()
            .find_map(|&i| controls[i].error.clone())
            .or_else(|| {
                members
                    .iter()
                    .any(|&i| controls[i].target != target)
                    .then(|| "Radio group links must identify the same cell".into())
            });
        if let Some(error) = error {
            for &i in members {
                controls[i].enabled = false;
                controls[i].error = Some(error.clone());
            }
            continue;
        }
        let selected = if let Some((s, r, c)) = target {
            let value = book.cell(s, r, c);
            match value.as_deref().and_then(|cell| cell.value.as_ref()) {
                Some(Value::Number(n)) => members.iter().copied().find(|&i| {
                    controls[i]
                        .radio
                        .as_ref()
                        .is_some_and(|g| g.index as f64 == *n)
                }),
                _ => None,
            }
        } else if let Some(id) = book.sheets[sheet]
            .control_state
            .as_ref()
            .and_then(|state| state.radios.get(group))
        {
            members.iter().copied().find(|&i| controls[i].id == *id)
        } else {
            members
                .iter()
                .copied()
                .find(|&i| controls[i].checked == Some(true))
        };
        for &i in members {
            controls[i].checked = Some(selected == Some(i));
        }
    }
    Ok(())
}

impl Spreadsheet {
    pub fn select_form_radio(
        &mut self,
        sheet: usize,
        id: &str,
        limit: usize,
    ) -> Result<(), String> {
        let control = self
            .form_controls(sheet, limit / 2)?
            .into_iter()
            .find(|c| c.id == id && c.radio.is_some())
            .ok_or("Radio button no longer exists")?;
        if !control.enabled {
            return Err(control.error.unwrap_or("Radio button is disabled".into()));
        }
        if control.checked == Some(true) {
            return Ok(());
        }
        let radio = control.radio.unwrap();
        if let Some((s, r, c)) = control.target {
            if self
                .spill_range(s, r, c)
                .is_some_and(|range| range[..2] != [r, c])
            {
                return Err("Cannot edit part of an array formula".into());
            }
            self.edit(&[(s, r, c, &radio.index.to_string())], limit / 2)?;
        } else {
            self.sheets[sheet]
                .control_state
                .as_mut()
                .ok_or("Missing radio state")?
                .radios
                .insert(radio.id, id.into());
        }
        Ok(())
    }
}
