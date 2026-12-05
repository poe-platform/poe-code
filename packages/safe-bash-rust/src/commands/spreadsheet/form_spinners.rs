//! Excel Spin/Scroll form controls (VML ClientData and MS-XLSX CT_FormControlPr).
//! Numeric cell binding follows LibreOffice's translateExternalDoubleToControlIntValue
//! in forms/source/component/scrollbar.cxx at d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a.
use super::*;

pub struct FormSpinner {
    pub scrollbar: bool,
    pub horizontal: bool,
    pub min: i64,
    pub max: i64,
    pub value: i64,
    pub increment: u32,
    pub page: u32,
}

impl FormSpinner {
    fn geometry(&self, size: [f64; 2]) -> Result<[f64; 4], String> {
        if size.iter().any(|n| !n.is_finite() || *n <= 0. || *n > 1e7) || self.min > self.max {
            return Err("Invalid numeric control geometry".into());
        }
        let (length, thickness) = if self.horizontal {
            (size[0], size[1])
        } else {
            (size[1], size[0])
        };
        let button = if self.scrollbar {
            16_f64.min(thickness).min(length / 2.)
        } else {
            length / 2.
        };
        let track = (length - 2. * button).max(0.);
        let range = self.max as f64 - self.min as f64;
        let thumb = if range == 0. {
            track
        } else {
            (track * f64::from(self.page) / (range + f64::from(self.page)))
                .max(8.)
                .min(track)
        };
        let offset = if range == 0. {
            0.
        } else {
            (track - thumb) * (self.value as f64 - self.min as f64) / range
        };
        Ok([button, track, thumb, offset])
    }
    /// Hit testing and dragging share the exported SVG's geometry. A thumb hit
    /// returns its grab offset; pass that offset for subsequent captured moves.
    pub fn pointer(
        &self,
        size: [f64; 2],
        point: [f64; 2],
        drag_offset: Option<f64>,
    ) -> Result<(i64, Option<f64>), String> {
        if point.iter().any(|n| !n.is_finite()) || drag_offset.is_some_and(|n| !n.is_finite()) {
            return Err("Invalid numeric control pointer".into());
        }
        let [button, track, thumb, offset] = self.geometry(size)?;
        let (position, length) = if self.horizontal {
            (point[0], size[0])
        } else {
            (point[1], size[1])
        };
        if let Some(grab) = drag_offset.filter(|_| self.scrollbar) {
            let fraction = if track <= thumb {
                0.
            } else {
                ((position - button - grab) / (track - thumb)).clamp(0., 1.)
            };
            let value =
                (self.min as f64 + (self.max as f64 - self.min as f64) * fraction).round() as i64;
            return Ok((value.clamp(self.min, self.max), Some(grab)));
        }
        if point[0] < 0. || point[1] < 0. || point[0] > size[0] || point[1] > size[1] {
            return Ok((self.value, None));
        }
        if position < button {
            return Ok((
                self.next(if !self.scrollbar && !self.horizontal {
                    "increase"
                } else {
                    "decrease"
                })?,
                None,
            ));
        }
        if position >= length - button {
            return Ok((
                self.next(if !self.scrollbar && !self.horizontal {
                    "decrease"
                } else {
                    "increase"
                })?,
                None,
            ));
        }
        if position < button + offset {
            return Ok((self.next("page-decrease")?, None));
        }
        if position > button + offset + thumb {
            return Ok((self.next("page-increase")?, None));
        }
        Ok((self.value, Some(position - button - offset)))
    }
    pub fn validate_value(&self, value: i64) -> Result<(), String> {
        if !(self.min..=self.max).contains(&value) {
            return Err("Control value is outside its range".into());
        }
        Ok(())
    }
    pub fn next(&self, action: &str) -> Result<i64, String> {
        if self.min > self.max {
            return Err("Invalid numeric control range".into());
        }
        Ok(match action {
            "increase" => self.value.saturating_add(i64::from(self.increment)),
            "decrease" => self.value.saturating_sub(i64::from(self.increment)),
            "page-increase" => self.value.saturating_add(i64::from(self.page)),
            "page-decrease" => self.value.saturating_sub(i64::from(self.page)),
            "first" => self.min,
            "last" => self.max,
            _ => return Err("Unknown numeric control action".into()),
        }
        .clamp(self.min, self.max))
    }
}

pub(super) fn parse_spinner(
    legacy: Option<&Element>,
    modern: Option<&Element>,
    bounds: [f64; 4],
) -> Result<Option<FormSpinner>, String> {
    let kind = modern
        .and_then(|e| attr(e, "objectType"))
        .or_else(|| legacy.and_then(|e| attr(e, "ObjectType")));
    if !matches!(kind, Some("Spin" | "Scroll")) {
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
    let number = |old, new| -> Result<i64, String> {
        let n = field(old, new)
            .map_or(Ok(0), |s| s.trim().parse::<i64>())
            .map_err(|_| "Invalid numeric control value")?;
        // VML uses signed integers; modern control properties use unsigned 32-bit integers.
        if !(i64::from(i32::MIN)..=i64::from(u32::MAX)).contains(&n) {
            return Err("Numeric control value exceeds its limit".into());
        }
        Ok(n)
    };
    let min = number("Min", "min")?;
    let max = number("Max", "max")?;
    if min > max {
        return Err("Invalid numeric control range".into());
    }
    Ok(Some(FormSpinner {
        scrollbar: kind == Some("Scroll"),
        horizontal: field("Horiz", "horiz").map_or(bounds[2] > bounds[3], |s| {
            !matches!(s.trim(), "0" | "false" | "False" | "f")
        }),
        min,
        max,
        value: number("Val", "val")?.clamp(min, max),
        increment: u32::try_from(number("Inc", "inc")?).map_err(|_| "Invalid control increment")?,
        page: u32::try_from(number("Page", "page")?)
            .map_err(|_| "Invalid control page increment")?,
    }))
}

pub(super) fn resolve(
    book: &Spreadsheet,
    sheet: usize,
    controls: &mut [FormControl],
) -> Result<(), String> {
    for control in controls {
        let Some(spinner) = &mut control.spinner else {
            continue;
        };
        control.checked = None;
        if let Some((s, r, c)) = control.target {
            spinner.value = match book.cell(s, r, c).as_deref().and_then(|c| c.value.as_ref()) {
                Some(Value::Number(n)) => {
                    n.round().clamp(spinner.min as f64, spinner.max as f64) as i64
                }
                Some(Value::Bool(b)) => i64::from(*b).clamp(spinner.min, spinner.max),
                _ => spinner.min,
            };
        } else if let Some(value) = book.sheets[sheet]
            .control_state
            .as_ref()
            .and_then(|s| s.spinners.get(&control.id))
        {
            spinner.validate_value(*value)?;
            spinner.value = *value;
        }
    }
    Ok(())
}

impl Spreadsheet {
    pub fn set_form_spinner(
        &mut self,
        sheet: usize,
        id: &str,
        value: i64,
        limit: usize,
    ) -> Result<(), String> {
        let control = self
            .form_controls(sheet, limit / 2)?
            .into_iter()
            .find(|c| c.id == id && c.spinner.is_some())
            .ok_or("Numeric control no longer exists")?;
        if !control.enabled {
            return Err(control
                .error
                .unwrap_or("Numeric control is disabled".into()));
        }
        let spinner = control.spinner.unwrap();
        spinner.validate_value(value)?;
        if spinner.value == value {
            return Ok(());
        }
        if let Some((s, r, c)) = control.target {
            if self
                .spill_range(s, r, c)
                .is_some_and(|range| range[..2] != [r, c])
            {
                return Err("Cannot edit part of an array formula".into());
            }
            self.edit(&[(s, r, c, &value.to_string())], limit / 2)?;
        } else {
            self.sheets[sheet]
                .control_state
                .as_mut()
                .ok_or("Missing control state")?
                .spinners
                .insert(id.into(), value);
        }
        Ok(())
    }
}

pub(super) fn apply_vml(client: &mut Element, spinner: &FormSpinner) -> Result<bool, String> {
    let value = spinner.value.to_string();
    if let Some(node) = client.children.iter_mut().find_map(|n| match n {
        Node::Element(e) if e.namespace == EXCEL && local(e) == "Val" => Some(e),
        _ => None,
    }) {
        if text(node).trim() == value {
            return Ok(false);
        }
        node.children = vec![Node::Text(value, None)];
        node.self_closing = false;
    } else {
        if spinner.value == 0 {
            return Ok(false);
        }
        let prefix = client.tag.rsplit_once(':').map_or("", |(p, _)| p);
        client.children.push(Node::Element(Element {
            tag: if prefix.is_empty() {
                "Val".into()
            } else {
                format!("{prefix}:Val")
            },
            namespace: EXCEL.into(),
            attrs: vec![],
            children: vec![Node::Text(value, None)],
            self_closing: false,
        }));
    }
    Ok(true)
}
pub(super) fn apply_modern(root: &mut Element, spinner: &FormSpinner) -> Result<bool, String> {
    let value = spinner.value.to_string();
    if let Some((_, old)) = root.attrs.iter_mut().find(|(k, _)| k == "val") {
        if old.trim() == value {
            return Ok(false);
        }
        *old = value;
    } else {
        if spinner.value == 0 {
            return Ok(false);
        }
        root.attrs.push(("val".into(), value));
    }
    Ok(true)
}

pub(super) fn render(
    control: &FormControl,
    spinner: &FormSpinner,
    [width, height]: [f64; 2],
    limit: usize,
) -> Result<String, String> {
    if limit < 4096 {
        return Err(LIMIT.into());
    }
    let (length, thickness) = if spinner.horizontal {
        (width, height)
    } else {
        (height, width)
    };
    let [button, _, thumb, offset] = spinner.geometry([width, height])?;
    let arrow = 3_f64.min(button / 3.).min(thickness / 3.);
    let center = thickness / 2.;
    let mut content = format!(
        "<rect class=\"track\" x=\"0.5\" y=\"0.5\" width=\"{}\" height=\"{}\"/><rect class=\"button\" x=\"0.5\" y=\"0.5\" width=\"{}\" height=\"{}\"/><rect class=\"button\" x=\"{}\" y=\"0.5\" width=\"{}\" height=\"{}\"/>",
        (length - 1.).max(0.),
        (thickness - 1.).max(0.),
        (button - 1.).max(0.),
        (thickness - 1.).max(0.),
        length - button,
        (button - 0.5).max(0.),
        (thickness - 1.).max(0.)
    );
    content.push_str(&format!(
        "<path class=\"arrow\" d=\"M{},{} l{},{} v{} z M{},{} l{},{} v{} z\"/>",
        button / 2. - arrow / 2.,
        center,
        arrow,
        -arrow,
        2. * arrow,
        length - button / 2. + arrow / 2.,
        center,
        -arrow,
        -arrow,
        2. * arrow
    ));
    if spinner.scrollbar {
        content.push_str(&format!(
            "<rect class=\"button\" x=\"{}\" y=\"0.5\" width=\"{}\" height=\"{}\"/>",
            button + offset,
            thumb,
            (thickness - 1.).max(0.)
        ));
    }
    let transform = if spinner.horizontal {
        String::new()
    } else {
        format!("translate({width} 0) rotate(90)")
    };
    let opacity = if control.enabled { "1" } else { "0.5" };
    Ok(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\"><style>.track{{fill:#f2f2f2;stroke:#888}}.button{{fill:#e6e6e6;stroke:#888}}.arrow{{fill:#222}}@media(prefers-color-scheme:dark){{.track{{fill:#222;stroke:#888}}.button{{fill:#444;stroke:#888}}.arrow{{fill:#eee}}}}</style><g class=\"form-spinner\" transform=\"{transform}\" opacity=\"{opacity}\">{content}</g></svg>"
    ))
}
