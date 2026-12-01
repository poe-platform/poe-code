// SPDX-License-Identifier: MPL-2.0
//! Native cell-sized chart rendering. See sparkline-NOTICE.md.
use super::Spreadsheet;
use std::collections::BTreeMap;
#[derive(Clone, PartialEq)]
pub struct Sparkline {
    pub row: usize,
    pub column: usize,
    pub formula: String,
}

#[derive(Clone, PartialEq)]
pub struct SparklineGroup {
    /// Stable group identity retained by editors and SpreadsheetML import.
    pub uid: Option<String>,
    /// Authored SpreadsheetML attributes, including omitted/default distinctions.
    pub attributes: BTreeMap<String, String>,
    /// Resolved ARGB, matching the native model's regular and conditional colors.
    /// `None` is the automatic color, not an absent color element.
    pub colors: BTreeMap<String, Option<String>>,
    pub formula: Option<String>,
    pub sparklines: Vec<Sparkline>,
}

pub(super) const COLORS: [&str; 8] = [
    "colorSeries",
    "colorNegative",
    "colorAxis",
    "colorMarkers",
    "colorFirst",
    "colorLast",
    "colorHigh",
    "colorLow",
];

impl SparklineGroup {
    pub(super) fn valid(&self) -> bool {
        self.uid.as_ref().is_none_or(|uid| {
            !uid.is_empty() && uid.len() <= 256 && !uid.chars().any(char::is_control)
        }) && !self.sparklines.is_empty()
            && self
                .sparklines
                .iter()
                .all(|s| s.row < 1_048_576 && s.column < 16_384 && !s.formula.trim().is_empty())
            && self.formula.as_ref().is_none_or(|f| !f.trim().is_empty())
            && self.colors.iter().all(|(key, color)| {
                COLORS.contains(&key.as_str())
                    && color
                        .as_ref()
                        .is_none_or(|c| c.len() == 8 && c.bytes().all(|b| b.is_ascii_hexdigit()))
            })
            && self
                .attributes
                .iter()
                .all(|(key, value)| match key.as_str() {
                    "manualMax" | "manualMin" => value.parse::<f64>().is_ok_and(f64::is_finite),
                    "lineWeight" => value.parse::<f64>().is_ok_and(|n| n.is_finite() && n >= 0.),
                    "type" => matches!(value.as_str(), "line" | "column" | "stacked"),
                    "displayEmptyCellsAs" => matches!(value.as_str(), "span" | "gap" | "zero"),
                    "minAxisType" | "maxAxisType" => {
                        matches!(value.as_str(), "individual" | "group" | "custom")
                    }
                    "dateAxis" | "markers" | "high" | "low" | "first" | "last" | "negative"
                    | "displayXAxis" | "displayHidden" | "rightToLeft" => {
                        matches!(value.as_str(), "1" | "0" | "true" | "false")
                    }
                    _ => false,
                })
    }
}

fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Sparkline rendering exceeds its limit")?;
    Ok(())
}
impl SparklineGroup {
    fn attribute(&self, name: &str) -> &str {
        self.attributes.get(name).map_or("", String::as_str)
    }
    fn enabled(&self, name: &str) -> bool {
        matches!(self.attribute(name), "1" | "true")
    }
    fn color(&self, name: &str) -> String {
        match self.colors.get(name) {
            Some(Some(color)) => format!("#{}{}", &color[2..], &color[..2]),
            Some(None) => "currentColor".into(),
            None => match name {
                "colorAxis" => "currentColor",
                "colorSeries" => "#376092",
                _ => "#D00000",
            }
            .into(),
        }
    }
}
pub(super) struct Point {
    pub(super) x: f64,
    pub(super) value: Option<f64>,
    // Errors break a line even when empty cells are spanned.
    pub(super) error: bool,
}
fn extrema(points: &[Point]) -> Option<[f64; 2]> {
    points
        .iter()
        .filter_map(|p| p.value)
        .fold(None, |bounds, n| {
            Some(bounds.map_or([n, n], |[min, max]: [f64; 2]| [min.min(n), max.max(n)]))
        })
}
fn fraction(value: f64, min: f64, max: f64) -> f64 {
    if min == max {
        return 0.5;
    }
    let delta = max - min;
    if delta.is_finite() {
        return ((value - min) / delta).clamp(0., 1.);
    }
    // Scaling first avoids overflow for valid opposite-sign values near MAX.
    let scale = min
        .abs()
        .max(max.abs())
        .max(value.abs())
        .max(f64::MIN_POSITIVE);
    ((value / scale - min / scale) / (max / scale - min / scale)).clamp(0., 1.)
}
impl Spreadsheet {
    /// Render requested members of a group with live workbook data and shared scales.
    /// Each request is (member index, [width, height]) in CSS pixels.
    /// Read-only: calculated values and spills are reused, never recalculated.
    pub fn render_sparklines(
        &self,
        sheet: usize,
        group: &SparklineGroup,
        targets: &[(usize, [f64; 2])],
        limit: usize,
    ) -> Result<Vec<String>, String> {
        use std::collections::BTreeSet;
        let mut work = limit;
        pay(
            &mut work,
            group
                .sparklines
                .len()
                .saturating_mul(128)
                .saturating_add(targets.len().saturating_mul(256)),
        )?;
        for (key, value) in &group.attributes {
            pay(&mut work, key.len().saturating_add(value.len()))?;
        }
        for (key, value) in &group.colors {
            pay(
                &mut work,
                key.len()
                    .saturating_add(value.as_ref().map_or(0, String::len)),
            )?;
        }
        for line in &group.sparklines {
            pay(&mut work, line.formula.len())?;
        }
        pay(&mut work, group.formula.as_ref().map_or(0, String::len))?;
        if sheet >= self.sheets.len() || !group.valid() {
            return Err("Invalid sparkline group".into());
        }
        if targets.iter().any(|(i, size)| {
            *i >= group.sparklines.len()
                || size
                    .iter()
                    .any(|n| !n.is_finite() || *n <= 0. || *n > 8_000_000.)
        }) {
            return Err("Invalid sparkline destination size".into());
        }
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        let shared =
            group.attribute("minAxisType") == "group" || group.attribute("maxAxisType") == "group";
        let requested: BTreeSet<_> = targets.iter().map(|(i, _)| *i).collect();
        let indices: Vec<_> = (0..group.sparklines.len())
            .filter(|i| shared || requested.contains(i))
            .collect();
        let mut queries: Vec<_> = indices
            .iter()
            .map(|&i| {
                let line = &group.sparklines[i];
                (line.formula.as_str(), (sheet, line.row, line.column))
            })
            .collect();
        if group.enabled("dateAxis") {
            queries.push((
                group
                    .formula
                    .as_deref()
                    .ok_or("Missing sparkline date range")?,
                (sheet, 0, 0),
            ));
        }
        let query_budget = work / 3;
        pay(&mut work, query_budget)?;
        let ranges = self.resolve_ranges(&queries, query_budget)?;
        let mut hidden = BTreeMap::new();
        if !group.enabled("displayHidden") {
            let sheets: BTreeSet<_> = ranges.iter().take(indices.len()).map(|r| r.0).collect();
            let budget = work / 4 / sheets.len().max(1);
            for sheet in sheets {
                pay(&mut work, budget)?;
                hidden.insert(sheet, self.filtered_rows(sheet, budget)?);
            }
        }
        let dates = if group.enabled("dateAxis") {
            let &(s, [r, c, b, d]) = ranges.last().unwrap();
            if r != b && c != d {
                return Err("Sparkline dates must be one row or column".into());
            }
            let count = b - r + d - c + 1;
            pay(&mut work, count.saturating_mul(32))?;
            Some(
                (0..count)
                    .map(|i| {
                        self.cell(
                            s,
                            r + if r == b { 0 } else { i },
                            c + if c == d { 0 } else { i },
                        )
                        .and_then(|cell| match cell.value {
                            Some(super::Value::Number(n)) if n.is_finite() => Some(n),
                            _ => None,
                        })
                    })
                    .collect::<Vec<_>>(),
            )
        } else {
            None
        };
        let mut series = BTreeMap::new();
        let mut group_bounds: Option<[f64; 2]> = None;
        for (&i, &(s, [r, c, b, d])) in indices.iter().zip(&ranges) {
            if r != b && c != d {
                return Err("Sparkline data must be one row or column".into());
            }
            let count = b - r + d - c + 1;
            pay(&mut work, count.saturating_mul(128))?;
            if dates.as_ref().is_some_and(|dates| dates.len() != count) {
                return Err("Sparkline dates and data have different lengths".into());
            }
            let mut points = Vec::new();
            for index in 0..count {
                let row = r + if r == b { 0 } else { index };
                let column = c + if c == d { 0 } else { index };
                if !group.enabled("displayHidden")
                    && (self.sheets[s].rows.get(&row).is_some_and(|a| a.hidden)
                        || self.sheets[s]
                            .columns
                            .get(&column)
                            .is_some_and(|a| a.hidden)
                        || hidden.get(&s).is_some_and(|rows| rows.contains(&row)))
                {
                    continue;
                }
                let x = if let Some(dates) = &dates {
                    let Some(date) = dates[index] else {
                        continue;
                    };
                    date
                } else {
                    points.len() as f64
                };
                let cell = self.cell(s, row, column);
                let value = cell.as_ref().and_then(|c| c.value.as_ref());
                let error = matches!(value, Some(super::Value::Error(_)));
                let value = match value {
                    Some(super::Value::Number(n)) if n.is_finite() => Some(*n),
                    None | Some(super::Value::Empty)
                        if group.attribute("displayEmptyCellsAs") == "zero" =>
                    {
                        Some(0.)
                    }
                    _ => None,
                };
                points.push(Point { x, value, error });
            }
            if dates.is_some() {
                pay(
                    &mut work,
                    points
                        .len()
                        .saturating_mul(points.len().max(1).ilog2() as usize + 1),
                )?;
                points.sort_by(|a, b| a.x.total_cmp(&b.x));
            }
            if let Some([min, max]) = extrema(&points) {
                group_bounds =
                    Some(group_bounds.map_or([min, max], |[a, b]| [a.min(min), b.max(max)]));
            }
            series.insert(i, points);
        }
        targets
            .iter()
            .map(|(i, size)| render(group, &series[i], group_bounds, *size, &mut work))
            .collect()
    }
}
pub(super) fn render(
    group: &SparklineGroup,
    points: &[Point],
    group_bounds: Option<[f64; 2]>,
    [width, height]: [f64; 2],
    work: &mut usize,
) -> Result<String, String> {
    use std::fmt::Write;
    pay(work, 1024 + points.len().saturating_mul(512))?;
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" class="spreadsheet-sparkline" width="100%" height="100%" viewBox="0 0 {width} {height}" overflow="hidden" role="img"><title>Sparkline</title><style>.spreadsheet-sparkline{{color:#222}}@media(prefers-color-scheme:dark){{.spreadsheet-sparkline{{color:#eee}}}}</style>"#
    );
    let Some(bounds) = extrema(points) else {
        svg.push_str("</svg>");
        return Ok(svg);
    };
    let column = matches!(group.attribute("type"), "column" | "stacked");
    let stacked = group.attribute("type") == "stacked";
    let mut limits = bounds;
    for (i, key, manual) in [
        (0, "minAxisType", "manualMin"),
        (1, "maxAxisType", "manualMax"),
    ] {
        limits[i] = match group.attribute(key) {
            "group" => group_bounds.unwrap_or(bounds)[i],
            "custom" => group
                .attribute(manual)
                .parse()
                .map_err(|_| "Missing custom sparkline axis bound")?,
            _ => limits[i],
        };
    }
    if stacked {
        limits = [-1., 1.];
    } else if column {
        if group.attribute("minAxisType") != "custom" {
            limits[0] = limits[0].min(0.);
        }
        if group.attribute("maxAxisType") != "custom" {
            limits[1] = limits[1].max(0.);
        }
    }
    if limits[0] > limits[1] {
        return Err("Sparkline minimum exceeds maximum".into());
    }
    let px = 3_f64.min(width / 4.);
    let py = 3_f64.min(height / 4.);
    let w = width - 2. * px;
    let h = height - 2. * py;
    let y = |v| py + h * (1. - fraction(v, limits[0], limits[1]));
    let baseline = y(0.);
    let first = points.iter().position(|p| p.value.is_some());
    let last = points.iter().rposition(|p| p.value.is_some());
    let xmin = points.first().map_or(0., |p| p.x);
    let xmax = points.last().map_or(0., |p| p.x);
    let step = if group.enabled("dateAxis") {
        let scale = xmin.abs().max(xmax.abs()).max(f64::MIN_POSITIVE);
        let min_step = points
            .windows(2)
            .map(|p| p[1].x / scale - p[0].x / scale)
            .filter(|v| *v > 0.)
            .fold(f64::INFINITY, f64::min);
        if min_step.is_finite() {
            w * min_step / (xmax / scale - xmin / scale + min_step)
        } else {
            w
        }
    } else {
        w / points.len().max(1) as f64
    };
    let x = |p: &Point| {
        let f = fraction(p.x, xmin, xmax);
        let f = if group.enabled("rightToLeft") {
            1. - f
        } else {
            f
        };
        px + if column {
            step / 2. + (w - step) * f
        } else {
            w * f
        }
    };
    if group.enabled("displayXAxis") && limits[0] <= 0. && limits[1] >= 0. {
        write!(svg,r#"<path d="M{px:.3} {baseline:.3}H{:.3}" fill="none" stroke="{}" stroke-width="0.5"/>"#,width-px,group.color("colorAxis")).unwrap();
    }
    let mut path = String::new();
    let mut markers = String::new();
    let mut connected = false;
    let mut previous: Option<(f64, f64)> = None;
    for (i, p) in points.iter().enumerate() {
        let Some(value) = p.value else {
            if p.error || group.attribute("displayEmptyCellsAs") != "span" {
                connected = false;
                previous = None;
            }
            continue;
        };
        let color = if group.enabled("first") && first == Some(i) {
            Some("colorFirst")
        } else if group.enabled("last") && last == Some(i) {
            Some("colorLast")
        } else if group.enabled("high") && value == bounds[1] {
            Some("colorHigh")
        } else if group.enabled("low") && value == bounds[0] {
            Some("colorLow")
        } else if group.enabled("negative") && value < 0. {
            Some("colorNegative")
        } else if !column && group.enabled("markers") {
            Some("colorMarkers")
        } else {
            None
        };
        let x = x(p);
        let point_y = y(if stacked {
            if value == 0. { 0. } else { value.signum() }
        } else {
            value
        });
        if column {
            if value != 0. {
                let bar_width = step * 0.7;
                write!(svg,r#"<rect x="{:.3}" y="{:.3}" width="{bar_width:.3}" height="{:.3}" fill="{}"/>"#,x-bar_width/2.,point_y.min(baseline),(point_y-baseline).abs(),group.color(color.unwrap_or("colorSeries"))).unwrap();
            }
        } else {
            let inside = value >= limits[0] && value <= limits[1];
            if let Some((old_x, old_value)) = previous {
                // Clip in data space before projection. Clamping each endpoint
                // would change the slope where a line enters custom bounds.
                if old_value.max(value) >= limits[0] && old_value.min(value) <= limits[1] {
                    let start = old_value.clamp(limits[0], limits[1]);
                    let end = value.clamp(limits[0], limits[1]);
                    let start_x = if start == old_value {
                        old_x
                    } else {
                        old_x + (x - old_x) * fraction(start, old_value, value)
                    };
                    let end_x = if end == value {
                        x
                    } else {
                        old_x + (x - old_x) * fraction(end, old_value, value)
                    };
                    if !connected {
                        write!(path, "M{start_x:.3} {:.3}", y(start)).unwrap();
                    }
                    write!(path, "L{end_x:.3} {:.3}", y(end)).unwrap();
                }
            } else if inside {
                write!(path, "M{x:.3} {point_y:.3}").unwrap();
            }
            connected = inside;
            previous = Some((x, value));
            if let Some(color) = color.filter(|_| inside) {
                write!(
                    markers,
                    r#"<rect x="{:.3}" y="{:.3}" width="4" height="4" fill="{}"/>"#,
                    x - 2.,
                    point_y - 2.,
                    group.color(color)
                )
                .unwrap();
            }
        }
    }
    if !column {
        let weight = group
            .attribute("lineWeight")
            .parse::<f64>()
            .unwrap_or(0.75)
            .min(409.)
            * 4.
            / 3.;
        write!(svg,r#"<path d="{path}" fill="none" stroke="{}" stroke-width="{weight:.3}" stroke-linejoin="round"/>{markers}"#,group.color("colorSeries")).unwrap();
    }
    svg.push_str("</svg>");
    pay(work, svg.len())?;
    Ok(svg)
}

#[cfg(test)]
#[path = "sparkline_render_tests.rs"]
mod tests;
