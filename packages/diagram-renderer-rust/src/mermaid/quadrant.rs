use super::raster::{BoxStyle, Paint};
use super::{Scene, Shape, Statement, config::Theme, esc, measure, scanner};

#[derive(Default)]
pub struct Quadrant {
    axes: [[String; 2]; 2],
    labels: [String; 4],
    points: Vec<(String, [f64; 2])>,
}

impl Quadrant {
    pub fn parse(
        statements: &[Statement],
        title: &mut Option<String>,
        description: &mut Option<String>,
        limit: usize,
    ) -> Result<Self, String> {
        let mut chart = Self::default();
        let header = &statements[0];
        if header.text != "quadrantChart" {
            return Err(header.error("E_SYNTAX", &header.text, "Invalid quadrant chart header"));
        }
        for stmt in &statements[1..] {
            if stmt.read_metadata(title, description)? {
                continue;
            }
            let text = stmt.text.as_str();
            let keyword = text.split_ascii_whitespace().next().unwrap_or("");
            let rest = text[keyword.len()..].trim();
            match keyword {
                "x-axis" | "y-axis" => {
                    let axis = &mut chart.axes[usize::from(keyword == "y-axis")];
                    let arrow = scanner::outside(rest, |tail| {
                        tail.starts_with("--") && tail.trim_start_matches('-').starts_with('>')
                    });
                    let (start, end) = if let Some(at) = arrow {
                        let end = rest[at..]
                            .trim_start_matches('-')
                            .strip_prefix('>')
                            .unwrap();
                        (&rest[..at], end)
                    } else {
                        (rest, "")
                    };
                    if start.trim().is_empty() {
                        return Err(stmt.error("E_SYNTAX", text, "Axis requires a start label"));
                    }
                    *axis = [
                        scanner::label(start, stmt, text)?,
                        scanner::label(end, stmt, text)?,
                    ];
                    if arrow.is_some() && end.trim().is_empty() {
                        axis[0].push_str(" ⟶");
                    }
                }
                "quadrant-1" | "quadrant-2" | "quadrant-3" | "quadrant-4" => {
                    let index = usize::from(keyword.as_bytes()[9] - b'1');
                    chart.labels[index] = scanner::label(rest, stmt, text)?;
                }
                _ => {
                    let invalid = || {
                        stmt.error(
                            "E_SYNTAX",
                            text,
                            "Expected a point label and coordinates in [0, 1]",
                        )
                    };
                    let at =
                        scanner::outside(text, |tail| tail.starts_with(':')).ok_or_else(invalid)?;
                    let label = scanner::label(&text[..at], stmt, text)?;
                    let coords = text[at + 1..]
                        .trim()
                        .strip_prefix('[')
                        .and_then(|s| s.strip_suffix(']'))
                        .ok_or_else(invalid)?;
                    let (x, y) = coords.split_once(',').ok_or_else(invalid)?;
                    let mut position = [0.; 2];
                    for (slot, raw) in position.iter_mut().zip([x, y]) {
                        let raw = raw.trim();
                        if raw != "0"
                            && raw != "1"
                            && !raw.strip_prefix("0.").is_some_and(|digits| {
                                !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())
                            })
                        {
                            return Err(invalid());
                        }
                        *slot = raw.parse::<f64>().map_err(|_| invalid())?;
                    }
                    if label.is_empty() {
                        return Err(invalid());
                    }
                    if chart.points.len() >= (limit / 1024).min(4096) {
                        return Err(stmt.error("E_LIMIT", text, "Quadrant point limit exceeded"));
                    }
                    chart.points.push((label, position));
                }
            }
        }
        Ok(chart)
    }

    pub fn layout(
        &self,
        theme: &Theme<'_>,
        padding: f64,
        title: Option<&str>,
        mut limit: usize,
    ) -> Result<Scene, String> {
        let output_limit = limit;
        super::config::charge_attributes(&mut limit, &[(&theme.font, self.points.len() + 9)])?;
        let title = title.filter(|s| !s.is_empty());
        let y_label_width = self.axes[1]
            .iter()
            .map(|s| measure(s, 14., false))
            .fold(0., f64::max);
        let left = padding
            + if y_label_width > 0. {
                y_label_width + 16.
            } else {
                0.
            };
        let top = padding + if title.is_some() { 36. } else { 0. };
        let side = self
            .labels
            .iter()
            .chain(self.axes[0].iter())
            .map(|s| measure(s, 14., false) * 2. + 32.)
            .chain(
                self.points
                    .iter()
                    .map(|(s, _)| measure(s, 14., false) + 24.),
            )
            .fold(400., f64::max);
        let title_width = title.map_or(0., |s| measure(s, 18., true));
        let mut scene = Scene {
            width: (left + side + padding).max(title_width + padding * 2.),
            height: top
                + side
                + padding
                + if self.axes[0].iter().any(|s| !s.is_empty()) {
                    32.
                } else {
                    0.
                },
            elements: Vec::new(),
            paint: Vec::new(),
        };
        // Quadrants are numbered counterclockwise, starting at the upper right.
        for (index, (x, y, fill)) in [
            (left + side / 2., top, "accentSurface"),
            (left, top, "surface"),
            (left, top + side / 2., "groupSurface"),
            (left + side / 2., top + side / 2., "surfaceElevated"),
        ]
        .into_iter()
        .enumerate()
        {
            shape(
                &mut scene,
                [x, y, side / 2., side / 2.],
                Shape::Rect,
                theme.color(fill),
                theme.color("border"),
            );
            text(
                &mut scene,
                &self.labels[index],
                [x + side / 4., y + 24.],
                14.,
                false,
                theme,
                true,
            );
        }
        if let Some(title) = title {
            let center = scene.width / 2.;
            text(
                &mut scene,
                title,
                [center, padding + 18.],
                18.,
                true,
                theme,
                true,
            );
        }
        for (i, label) in self.axes[0].iter().enumerate() {
            text(
                &mut scene,
                label,
                [left + side * (0.25 + i as f64 * 0.5), top + side + 24.],
                14.,
                false,
                theme,
                true,
            );
        }
        for (i, label) in self.axes[1].iter().enumerate() {
            text(
                &mut scene,
                label,
                [
                    padding + y_label_width / 2.,
                    top + side * (0.75 - i as f64 * 0.5) + 5.,
                ],
                14.,
                false,
                theme,
                true,
            );
        }
        for (label, [x, y]) in &self.points {
            let (cx, cy) = (left + x * side, top + (1. - y) * side);
            shape(
                &mut scene,
                [cx - 5., cy - 5., 10., 10.],
                Shape::Circle,
                theme.color("accent"),
                theme.color("accentBorder"),
            );
            // Keep boundary-point labels inside the plot without moving the data point.
            let label_width = measure(label, 14., false);
            let start = (cx + 10.).min(left + side - label_width - 8.);
            let baseline = (cy + 5.).clamp(top + 16., top + side - 8.);
            text(
                &mut scene,
                label,
                [start, baseline],
                14.,
                false,
                theme,
                false,
            );
            let bytes = scene.elements.iter().rev().take(2).map(String::len).sum();
            limit = limit
                .checked_sub(bytes)
                .ok_or("mmdc: E_LIMIT: Quadrant output byte limit exceeded\n")?;
        }
        if scene.elements.iter().map(String::len).sum::<usize>() > output_limit {
            return Err("mmdc: E_LIMIT: Quadrant output byte limit exceeded\n".into());
        }
        Ok(scene)
    }
}

fn shape(
    scene: &mut Scene,
    bounds: [f64; 4],
    shape: Shape,
    fill: (&str, [u8; 4]),
    border: (&str, [u8; 4]),
) {
    let [x, y, w, h] = bounds;
    let (fill_css, fill) = fill;
    let (stroke_css, border) = border;
    scene.elements.push(if shape == Shape::Circle {
        format!(
            r#"<circle cx="{}" cy="{}" r="{}" fill="{}" stroke="{}"/>"#,
            x + w / 2.,
            y + h / 2.,
            w / 2.,
            esc(fill_css),
            esc(stroke_css)
        )
    } else {
        format!(
            r#"<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{}" stroke="{}"/>"#,
            esc(fill_css),
            esc(stroke_css)
        )
    });
    scene.paint.push(Paint::Box {
        bounds,
        shape,
        shadow: None,
        style: BoxStyle {
            dash: None,
            dashed: false,
            radius: 0.,
            fill,
            header: None,
            border,
            thickness: 1.,
        },
    });
}

fn text(
    scene: &mut Scene,
    label: &str,
    [x, y]: [f64; 2],
    size: f64,
    bold: bool,
    theme: &Theme<'_>,
    centered: bool,
) {
    if label.is_empty() {
        return;
    }
    let start = x - if centered {
        measure(label, size, bold) / 2.
    } else {
        0.
    };
    let (color, rgba) = theme.color("text");
    let weight = if bold { 700 } else { 400 };
    scene.elements.push(format!(r#"<text x="{start}" y="{y}" fill="{color}" font-family="{}" font-size="{size}" font-weight="{weight}">{}</text>"#, theme.font, esc(label)));
    scene.paint.push(Paint::Text {
        mono: false,
        italic: false,
        start,
        baseline: y,
        size,
        weight,
        color: rgba,
        text: label.into(),
    });
}
