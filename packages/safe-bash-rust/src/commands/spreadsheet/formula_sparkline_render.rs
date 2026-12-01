// SPDX-License-Identifier: MPL-2.0
//! Formula charts reuse the LibreOffice-derived cell renderer; see sparkline-NOTICE.md.
use super::super::super::{
    SparklineGroup,
    sparkline_render::{Point, render},
};
use super::{FormulaSparkline, SparklineKind, SparklineOption, color};
use std::{collections::BTreeMap, fmt::Write};
impl FormulaSparkline {
    /// Render locally at the destination size. `foreground` is the cell text
    /// color; an omitted color follows the system theme. No resources are loaded.
    pub fn render(
        &self,
        size: [f64; 2],
        foreground: Option<&str>,
        limit: usize,
    ) -> Result<String, String> {
        let mut work = limit
            .checked_sub(self.points.len().saturating_mul(1024).saturating_add(4096))
            .ok_or("Sparkline rendering exceeds its limit")?;
        if size
            .iter()
            .any(|n| !n.is_finite() || *n <= 0. || *n > 8_000_000.)
            || self.points.is_empty()
            || self.points.iter().flatten().any(|n| !n.is_finite())
        {
            return Err("Invalid sparkline geometry".into());
        }
        for (key, value) in &self.options {
            let bytes = key
                .len()
                .saturating_add(match value {
                    SparklineOption::Text(s) => s.len(),
                    _ => 0,
                })
                .saturating_add(128);
            work = work
                .checked_sub(bytes)
                .ok_or("Sparkline rendering exceeds its limit")?;
        }
        work = work
            .checked_sub(foreground.map_or(0, str::len))
            .ok_or("Sparkline rendering exceeds its limit")?;
        let number = |name: &str| match self.options.get(name) {
            Some(SparklineOption::Number(n)) if n.is_finite() => Some(*n),
            _ => None,
        };
        let enabled =
            |name: &str| matches!(self.options.get(name), Some(SparklineOption::Bool(true)));
        let foreground = foreground
            .map(|s| color(s).ok_or("Invalid sparkline foreground"))
            .transpose()?;
        let paint = |name: &str| -> Result<Option<String>, String> {
            match self.options.get(name) {
                Some(SparklineOption::Text(s)) => color(s)
                    .map(Some)
                    .ok_or_else(|| "Invalid sparkline color".into()),
                _ => Ok(None),
            }
        };
        if self.kind == SparklineKind::Bar {
            let scale = self
                .points
                .iter()
                .map(|p| p[1].max(0.))
                .fold(0., f64::max)
                .max(f64::MIN_POSITIVE);
            let total = self
                .points
                .iter()
                .map(|p| p[1].max(0.) / scale)
                .sum::<f64>();
            let max = number("max").map_or(total, |n| n / scale);
            if number("max").is_some_and(|n| n <= 0.) {
                return Err("Invalid sparkline maximum".into());
            }
            let colors = [
                paint("color1")?.unwrap_or_else(|| "#3366CC".into()),
                paint("color2")?.unwrap_or_else(|| "#DC3912".into()),
            ];
            let [width, height] = size;
            let mut svg = format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 {width} {height}" role="img"><title>Sparkline</title>"#
            );
            let mut consumed = 0.;
            for (i, point) in self.points.iter().enumerate() {
                let value = point[1].max(0.) / scale;
                let fraction = |v: f64| {
                    if max == 0. {
                        if v > 0. { 1. } else { 0. }
                    } else {
                        (v / max).clamp(0., 1.)
                    }
                };
                let left = fraction(consumed) * width;
                consumed += value;
                let right = fraction(consumed) * width;
                if right <= left {
                    continue;
                }
                let x = if enabled("rtl") { width - right } else { left };
                write!(
                    svg,
                    r#"<rect x="{x:.3}" y="0" width="{:.3}" height="{height}" fill="{}"/>"#,
                    right - left,
                    colors[i % 2]
                )
                .unwrap();
            }
            svg.push_str("</svg>");
            if svg.len() > work {
                return Err("Sparkline rendering exceeds its limit".into());
            }
            return Ok(svg);
        }
        let mut group = SparklineGroup {
            uid: None,
            attributes: BTreeMap::new(),
            colors: BTreeMap::new(),
            formula: None,
            sparklines: Vec::new(),
        };
        group.attributes.insert(
            "type".into(),
            match self.kind {
                SparklineKind::Column => "column",
                SparklineKind::WinLoss => "stacked",
                _ => "line",
            }
            .into(),
        );
        group
            .attributes
            .insert("displayEmptyCellsAs".into(), "span".into());
        for (source, target) in [("rtl", "rightToLeft"), ("axis", "displayXAxis")] {
            if enabled(source) && (source != "axis" || self.kind != SparklineKind::Line) {
                group.attributes.insert(target.into(), "1".into());
            }
        }
        for (source, target, highlight) in [
            ("color", "colorSeries", ""),
            ("axiscolor", "colorAxis", ""),
            ("firstcolor", "colorFirst", "first"),
            ("lastcolor", "colorLast", "last"),
            ("highcolor", "colorHigh", "high"),
            ("lowcolor", "colorLow", "low"),
            ("negcolor", "colorNegative", "negative"),
        ] {
            if self.kind == SparklineKind::Line && !highlight.is_empty() {
                continue;
            }
            if let Some(color) = paint(source)? {
                group
                    .colors
                    .insert(target.into(), Some(format!("FF{}", &color[1..])));
                if !highlight.is_empty() {
                    group.attributes.insert(highlight.into(), "1".into());
                }
            }
        }
        group
            .colors
            .entry("colorSeries".into())
            .or_insert_with(|| foreground.as_ref().map(|c| format!("FF{}", &c[1..])));
        if let Some(weight) = number("linewidth") {
            if weight <= 0. {
                return Err("Invalid sparkline line width".into());
            }
            group
                .attributes
                .insert("lineWeight".into(), (weight * 0.75).to_string());
        }
        for (source, axis, manual) in [
            ("ymin", "minAxisType", "manualMin"),
            ("ymax", "maxAxisType", "manualMax"),
        ] {
            if let Some(n) = number(source) {
                group.attributes.insert(axis.into(), "custom".into());
                group.attributes.insert(manual.into(), n.to_string());
            }
        }
        let points = if self.kind == SparklineKind::Line {
            let min = number("xmin").unwrap_or_else(|| {
                self.points
                    .iter()
                    .map(|p| p[0])
                    .fold(f64::INFINITY, f64::min)
            });
            let max = number("xmax").unwrap_or_else(|| {
                self.points
                    .iter()
                    .map(|p| p[0])
                    .fold(f64::NEG_INFINITY, f64::max)
            });
            if min > max {
                return Err("Sparkline minimum exceeds maximum".into());
            }
            let mut points = vec![Point {
                x: 0.,
                value: None,
                error: false,
            }];
            let mut previous = None;
            for segment in self.points.windows(2) {
                let [a, b] = [segment[0], segment[1]];
                if a[0].max(b[0]) < min || a[0].min(b[0]) > max {
                    previous = None;
                    continue;
                }
                let clipped = |p: [f64; 2]| {
                    let x = p[0].clamp(min, max);
                    let y = if x == p[0] {
                        p[1]
                    } else {
                        let t = fraction(x, a[0], b[0]);
                        (1. - t) * a[1] + t * b[1]
                    };
                    [fraction(x, min, max), y]
                };
                let start = clipped(a);
                let end = clipped(b);
                if previous != Some(start) {
                    points.push(Point {
                        x: 0.,
                        value: None,
                        error: true,
                    });
                    points.push(Point {
                        x: start[0],
                        value: Some(start[1]),
                        error: false,
                    });
                }
                points.push(Point {
                    x: end[0],
                    value: Some(end[1]),
                    error: false,
                });
                previous = if b[0] >= min && b[0] <= max {
                    Some(end)
                } else {
                    None
                };
            }
            points.push(Point {
                x: 1.,
                value: None,
                error: false,
            });
            points
        } else {
            self.points
                .iter()
                .enumerate()
                .map(|(i, p)| Point {
                    x: i as f64,
                    value: Some(p[1]),
                    error: false,
                })
                .collect()
        };
        render(&group, &points, None, size, &mut work)
    }
}
// Scaling before subtraction retains endpoints at opposite f64 extremes.
fn fraction(value: f64, min: f64, max: f64) -> f64 {
    if min == max {
        return 0.5;
    }
    let scale = min
        .abs()
        .max(max.abs())
        .max(value.abs())
        .max(f64::MIN_POSITIVE);
    ((value / scale - min / scale) / (max / scale - min / scale)).clamp(0., 1.)
}
#[cfg(test)]
#[path = "formula_sparkline_render_tests.rs"]
mod tests;
