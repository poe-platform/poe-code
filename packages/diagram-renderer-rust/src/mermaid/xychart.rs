use super::{
    Scene, Shape, config, esc, measure,
    raster::{BoxStyle, Paint},
    scanner::{self, Statement},
};

#[derive(Default)]
pub struct XyChart {
    pub title: Option<String>,
    horizontal: bool,
    x_title: String,
    y_title: String,
    categories: Vec<String>,
    x_range: Option<[f64; 2]>,
    y_range: Option<[f64; 2]>,
    series: Vec<(bool, Vec<f64>)>,
}

fn number(raw: &str, stmt: &Statement) -> Result<f64, String> {
    let raw = raw.trim();
    // Mermaid 13 accepts decimal literals, without exponents or radix prefixes.
    let digits = raw.strip_prefix(['-', '+']).unwrap_or(raw);
    let valid = !digits.is_empty()
        && digits.chars().all(|c| c.is_ascii_digit() || c == '.')
        && digits.chars().filter(|&c| c == '.').count() <= 1;
    raw.parse::<f64>()
        .ok()
        .filter(|n| valid && n.is_finite())
        .ok_or_else(|| {
            stmt.error(
                "E_SYNTAX",
                &stmt.text,
                "Chart values must be finite decimal numbers",
            )
        })
}

fn array<'a>(raw: &'a str, stmt: &Statement, max_items: usize) -> Result<Vec<&'a str>, String> {
    let mut rest = raw
        .trim()
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .ok_or_else(|| stmt.error("E_SYNTAX", &stmt.text, "Expected chart value array"))?;
    let mut values = Vec::new();
    loop {
        let end = scanner::outside(rest, |s| s.starts_with(',')).unwrap_or(rest.len());
        let value = rest[..end].trim();
        if value.is_empty() {
            return Err(stmt.error("E_SYNTAX", &stmt.text, "Empty chart value"));
        }
        if values.len() >= max_items {
            return Err("mmdc: E_LIMIT: Chart item limit exceeded\n".into());
        }
        values.push(value);
        if end == rest.len() {
            return Ok(values);
        }
        rest = &rest[end + 1..];
    }
}

impl XyChart {
    pub fn parse(stmts: &[Statement], limit: usize) -> Result<Self, String> {
        let mut header = stmts[0].text.split_ascii_whitespace();
        header.next();
        let mut chart = Self::default();
        match header.next() {
            Some("horizontal") => chart.horizontal = true,
            Some("vertical") | None => {}
            _ => {
                return Err(stmts[0].error(
                    "E_SYNTAX",
                    &stmts[0].text,
                    "Invalid XY chart orientation",
                ));
            }
        }
        if header.next().is_some() {
            return Err(stmts[0].error("E_SYNTAX", &stmts[0].text, "Invalid XY chart header"));
        }
        let mut items = 0;
        let mut description = None;
        for stmt in &stmts[1..] {
            if stmt.read_metadata(&mut chart.title, &mut description)? {
                continue;
            }
            let text = stmt.text.as_str();
            let end = text
                .find(|c: char| c.is_ascii_whitespace() || c == '[')
                .unwrap_or(text.len());
            let (keyword, rest) = text.split_at(end);
            let mut rest = rest.trim();
            match keyword {
                "x-axis" | "y-axis" => {
                    let x = keyword == "x-axis";
                    if rest.starts_with('"') {
                        let end = rest[1..]
                            .char_indices()
                            .find(|&(i, c)| c == '"' && !rest[..i + 1].ends_with('\\'))
                            .map(|(i, _)| i + 2)
                            .ok_or_else(|| stmt.error("E_SYNTAX", text, "Unclosed axis title"))?;
                        let title = scanner::label(&rest[..end], stmt, text)?;
                        if x {
                            chart.x_title = title;
                        } else {
                            chart.y_title = title;
                        }
                        rest = rest[end..].trim();
                    }
                    if rest.is_empty() {
                        continue;
                    }
                    if x && rest.starts_with('[') {
                        let values = array(rest, stmt, (limit / 256).min(4096) - items)?;
                        items += values.len();
                        if items > (limit / 256).min(4096) {
                            return Err("mmdc: E_LIMIT: Chart item limit exceeded\n".into());
                        }
                        chart.categories = values
                            .into_iter()
                            .map(|s| scanner::label(s, stmt, text))
                            .collect::<Result<_, _>>()?;
                        chart.x_range = None;
                    } else {
                        let (min, max) = rest.split_once("-->").ok_or_else(|| {
                            stmt.error("E_SYNTAX", text, "Expected chart axis range")
                        })?;
                        let range = [number(min, stmt)?, number(max, stmt)?];
                        if range[0] >= range[1] || !(range[1] - range[0]).is_finite() {
                            return Err(stmt.error("E_SYNTAX", text, "Invalid chart axis range"));
                        }
                        if x {
                            chart.x_range = Some(range);
                            chart.categories.clear();
                        } else {
                            chart.y_range = Some(range);
                        }
                    }
                }
                "bar" | "line" => {
                    let values = array(rest, stmt, (limit / 256).min(4096) - items)?;
                    items += values.len();
                    if items > (limit / 256).min(4096) {
                        return Err("mmdc: E_LIMIT: Chart item limit exceeded\n".into());
                    }
                    chart.series.push((
                        keyword == "bar",
                        values
                            .into_iter()
                            .map(|s| number(s, stmt))
                            .collect::<Result<_, _>>()?,
                    ));
                }
                _ => {
                    return Err(stmt.error(
                        "E_SYNTAX",
                        text,
                        "Expected chart axis, bar or line series",
                    ));
                }
            }
        }
        let count = chart.series.first().map_or(0, |(_, values)| values.len());
        if count == 0
            || chart.series.iter().any(|(_, values)| values.len() != count)
            || (!chart.categories.is_empty() && chart.categories.len() != count)
        {
            return Err(
                "mmdc: E_SYNTAX: Chart series and categories must have matching nonempty lengths\n"
                    .into(),
            );
        }
        if chart.y_range.is_none() {
            let mut min = f64::INFINITY;
            let mut max = f64::NEG_INFINITY;
            for &value in chart.series.iter().flat_map(|(_, values)| values) {
                min = min.min(value);
                max = max.max(value);
            }
            if min == max {
                let delta = (min.abs() * 0.1).max(1.);
                min -= delta;
                max += delta;
            }
            if !min.is_finite() || !max.is_finite() || !(max - min).is_finite() {
                return Err("mmdc: E_SYNTAX: Chart range exceeds numeric range\n".into());
            }
            chart.y_range = Some([min, max]);
        }
        Ok(chart)
    }

    pub fn layout(
        &self,
        theme: &config::Theme,
        padding: f64,
        mut limit: usize,
    ) -> Result<Scene, String> {
        let count = self.series[0].1.len();
        let items = count * (self.series.len() + 1) + 20;
        limit = limit
            .checked_sub(items * 256)
            .ok_or("mmdc: E_LIMIT: Chart render budget exceeded\n")?;
        config::charge_attributes(&mut limit, &[(&theme.font, count + 9)])?;
        let [min, max] = self.y_range.unwrap();
        let labels: Vec<String> = (0..count)
            .map(|i| {
                if let Some(label) = self.categories.get(i) {
                    return label.clone();
                }
                if let Some([low, high]) = self.x_range {
                    return (low + (high - low) * i as f64 / count.saturating_sub(1).max(1) as f64)
                        .to_string();
                }
                (i + 1).to_string()
            })
            .collect();
        let ticks: Vec<String> = (0..=5)
            .map(|i| {
                let value = min + (max - min) * (f64::from(i) / 5.);
                // Avoid long floating-point tails on ordinary axis ticks.
                if value.abs() < 1e9 {
                    format!("{value:.6}")
                        .trim_end_matches('0')
                        .trim_end_matches('.')
                        .to_owned()
                } else {
                    format!("{value:.4e}")
                }
            })
            .collect();
        let widest = |values: &[String]| {
            values
                .iter()
                .map(|s| measure(s, 13., false))
                .fold(0., f64::max)
        };
        let left = padding + widest(if self.horizontal { &labels } else { &ticks }) + 16.;
        let top = padding + 60.;
        let plot_width = if self.horizontal {
            480.
        } else {
            480_f64.max((widest(&labels) + 16.) * count as f64)
        };
        let plot_height = if self.horizontal {
            360_f64.max(26. * count as f64)
        } else {
            360.
        };
        let mut scene = Scene {
            width: left + plot_width + padding + 16.,
            height: top + plot_height + padding + 60.,
            elements: Vec::new(),
            paint: Vec::new(),
        };
        if let Some(title) = &self.title {
            scene.width = scene.width.max(measure(title, 16., true) + 2. * padding);
            let center = scene.width / 2.;
            text(
                &mut scene,
                title,
                (center, padding + 16.),
                16.,
                true,
                0.5,
                theme,
            );
        }
        text(
            &mut scene,
            if self.horizontal {
                &self.x_title
            } else {
                &self.y_title
            },
            (left, top - 16.),
            13.,
            false,
            0.,
            theme,
        );
        text(
            &mut scene,
            if self.horizontal {
                &self.y_title
            } else {
                &self.x_title
            },
            (left + plot_width / 2., top + plot_height + 48.),
            13.,
            false,
            0.5,
            theme,
        );
        for (i, label) in ticks.iter().enumerate() {
            let fraction = i as f64 / 5.;
            let points = if self.horizontal {
                let x = left + fraction * plot_width;
                text(
                    &mut scene,
                    label,
                    (x, top + plot_height + 24.),
                    13.,
                    false,
                    0.5,
                    theme,
                );
                vec![(x, top), (x, top + plot_height)]
            } else {
                let y = top + (1. - fraction) * plot_height;
                text(
                    &mut scene,
                    label,
                    (left - 12., y + 4.),
                    13.,
                    false,
                    1.,
                    theme,
                );
                vec![(left, y), (left + plot_width, y)]
            };
            path(&mut scene, "mmdc-xy-grid", points, theme.color("border"));
        }
        let slot = if self.horizontal {
            plot_height
        } else {
            plot_width
        } / count as f64;
        let position = |i: usize, value: f64| {
            let fraction = (value.clamp(min, max) - min) / (max - min);
            if self.horizontal {
                (left + fraction * plot_width, top + (i as f64 + 0.5) * slot)
            } else {
                (
                    left + (i as f64 + 0.5) * slot,
                    top + (1. - fraction) * plot_height,
                )
            }
        };
        let bars = self.series.iter().filter(|(bar, _)| *bar).count();
        let mut bar_index = 0;
        for (index, (bar, values)) in self.series.iter().enumerate() {
            let (color, rgba) = theme.color(["accent", "edge", "borderStrong"][index % 3]);
            if *bar {
                let thickness = slot * 0.7 / bars as f64;
                let offset = -slot * 0.35 + bar_index as f64 * thickness;
                for (i, &value) in values.iter().enumerate() {
                    let point = position(i, value);
                    let base = position(i, 0.);
                    let [x, y, width, height] = if self.horizontal {
                        [
                            point.0.min(base.0),
                            point.1 + offset,
                            (point.0 - base.0).abs(),
                            thickness,
                        ]
                    } else {
                        [
                            point.0 + offset,
                            point.1.min(base.1),
                            thickness,
                            (point.1 - base.1).abs(),
                        ]
                    };
                    scene.elements.push(format!(r#"<rect class="mmdc-xy-bar" x="{x}" y="{y}" width="{width}" height="{height}" fill="{color}"/>"#));
                    scene.paint.push(Paint::Box {
                        bounds: [x, y, width, height],
                        shape: Shape::Rect,
                        shadow: None,
                        style: BoxStyle {
                            dash: None,
                            dashed: false,
                            header: None,
                            radius: 0.,
                            fill: rgba,
                            border: rgba,
                            thickness: 0.,
                        },
                    });
                }
                bar_index += 1;
            } else {
                path(
                    &mut scene,
                    "mmdc-xy-line",
                    values
                        .iter()
                        .enumerate()
                        .map(|(i, &v)| position(i, v))
                        .collect(),
                    (color, rgba),
                );
            }
        }
        for (i, label) in labels.iter().enumerate() {
            let (point, align) = if self.horizontal {
                ((left - 12., top + (i as f64 + 0.5) * slot + 4.), 1.)
            } else {
                (
                    (left + (i as f64 + 0.5) * slot, top + plot_height + 24.),
                    0.5,
                )
            };
            text(&mut scene, label, point, 13., false, align, theme);
        }
        Ok(scene)
    }
}

fn text(
    scene: &mut Scene,
    value: &str,
    (x, y): (f64, f64),
    size: f64,
    bold: bool,
    align: f64,
    theme: &config::Theme,
) {
    if value.is_empty() {
        return;
    }
    let width = measure(value, size, bold);
    let start = x - width * align;
    let (color, rgba) = theme.color("text");
    let weight = if bold { 600 } else { 400 };
    scene.elements.push(format!(r#"<text x="{start}" y="{y}" fill="{color}" font-family="{}" font-size="{size}" font-weight="{weight}">{}</text>"#, theme.font, esc(value)));
    scene.paint.push(Paint::Text {
        mono: false,
        italic: false,
        start,
        baseline: y,
        size,
        weight,
        color: rgba,
        text: value.into(),
    });
}

fn path(scene: &mut Scene, class: &str, points: Vec<(f64, f64)>, (color, rgba): (&str, [u8; 4])) {
    use std::fmt::Write;
    let mut d = String::new();
    for (i, (x, y)) in points.iter().enumerate() {
        write!(d, "{} {x} {y} ", if i == 0 { 'M' } else { 'L' }).unwrap();
    }
    scene.elements.push(format!(
        r#"<path class="{class}" d="{d}" fill="none" stroke="{color}" stroke-width="2"/>"#
    ));
    scene.paint.push(Paint::Path {
        points,
        fill: None,
        stroke: rgba,
        width: 2.,
        dashed: false,
    });
}
