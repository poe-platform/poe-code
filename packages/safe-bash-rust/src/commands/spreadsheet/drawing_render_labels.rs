//! DrawingML label inheritance and presentation. Original compatibility cases:
//! XlsxWriter chart_data_labels01–54 (see the fixture README and retained license).
use super::*;
use crate::commands::spreadsheet::number_format;

type Properties<'a> = BTreeMap<&'a str, &'a Element>;

pub(super) struct Labels<'a> {
    base: Properties<'a>,
    points: BTreeMap<usize, Properties<'a>>,
    value_format: String,
    category_format: String,
    x_format: String,
    numeric_categories: bool,
    total: f64,
}

fn properties<'a>(
    node: &'a Element,
    into: &mut Properties<'a>,
    work: &mut usize,
) -> Result<(), String> {
    for node in &node.children {
        pay(work, 1)?;
        if let Node::Element(e) = node
            && e.namespace == CHART
            && matches!(
                local(e),
                "delete"
                    | "tx"
                    | "numFmt"
                    | "spPr"
                    | "txPr"
                    | "dLblPos"
                    | "showLegendKey"
                    | "showVal"
                    | "showCatName"
                    | "showSerName"
                    | "showPercent"
                    | "separator"
                    | "showLeaderLines"
            )
        {
            into.insert(local(e), e);
        }
    }
    Ok(())
}
fn main_child<'a>(node: &'a Element, name: &str) -> Option<&'a Element> {
    node.children.iter().find_map(|n| match n {
        Node::Element(e) if e.namespace == MAIN && local(e) == name => Some(e),
        _ => None,
    })
}
fn enabled(node: Option<&Element>) -> bool {
    node.is_some_and(|e| !matches!(attribute(e, "val"), Some("0" | "false" | "off")))
}
fn cache_format(node: Option<&Element>) -> String {
    node.and_then(|n| walk(&n.children).find(|e| e.namespace == CHART && local(e) == "formatCode"))
        .map(text)
        .unwrap_or_else(|| "General".into())
}
pub(super) fn formatted(
    value: f64,
    format: &str,
    date1904: bool,
    work: &mut usize,
) -> Result<String, String> {
    number_format::text(
        value,
        format,
        date1904,
        number_format::Mode::ExcelDisplay,
        work,
    )
    .ok_or_else(|| LIMIT.into())
}

pub(super) enum Position {
    Bar {
        horizontal: bool,
        category: f64,
        end: f64,
        base: f64,
        stacked: bool,
    },
    Point {
        x: f64,
        y: f64,
        area_base: Option<f64>,
        plot: [f64; 4],
    },
    Pie {
        center: [f64; 2],
        radius: f64,
        inner: f64,
        angle: f64,
    },
}

impl<'a> Labels<'a> {
    pub(super) fn new(
        group: &'a Element,
        series: &Series<'a>,
        work: &mut usize,
    ) -> Result<Self, String> {
        pay(work, series.values.len())?;
        let cat = children(series.node, "cat").next();
        let mut labels = Self {
            base: BTreeMap::new(),
            points: BTreeMap::new(),
            value_format: cache_format(
                children(series.node, "val")
                    .next()
                    .or_else(|| children(series.node, "yVal").next()),
            ),
            category_format: cache_format(cat),
            x_format: cache_format(children(series.node, "xVal").next()),
            numeric_categories: cat.is_some_and(|e| {
                children(e, "numRef").next().is_some() || children(e, "numLit").next().is_some()
            }),
            total: series
                .values
                .iter()
                .filter(|n| n.is_finite())
                .map(|n| n.abs())
                .sum(),
        };
        for node in [group, series.node] {
            for node in children(node, "dLbls") {
                properties(node, &mut labels.base, work)?;
                for point in children(node, "dLbl") {
                    pay(work, 64)?;
                    let index = children(point, "idx")
                        .next()
                        .and_then(|e| attribute(e, "val"))
                        .and_then(|s| s.parse::<usize>().ok())
                        .ok_or("Invalid data label index")?;
                    properties(point, labels.points.entry(index).or_default(), work)?;
                }
            }
        }
        Ok(labels)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn render(
        &self,
        out: &mut String,
        series: &Series<'_>,
        index: usize,
        position: Position,
        colors: &[String],
        paint: &str,
        date1904: bool,
        canvas: [f64; 2],
        work: &mut usize,
    ) -> Result<(), String> {
        pay(work, 1)?;
        let point = self.points.get(&index);
        if self.base.is_empty() && point.is_none() {
            return Ok(());
        }
        let property = |name: &str| {
            point
                .and_then(|p| p.get(name))
                .or_else(|| self.base.get(name))
                .copied()
        };
        if enabled(property("delete")) {
            return Ok(());
        }
        let value = series.values[index];
        if !value.is_finite() {
            return Ok(());
        }
        let circular = matches!(position, Position::Pie { .. });
        let num_fmt = property("numFmt");
        let format = num_fmt
            .filter(|e| !matches!(attribute(e, "sourceLinked"), Some("1" | "true")))
            .and_then(|e| attribute(e, "formatCode"));
        let tx = property("tx");
        let mut parts = Vec::new();
        if let Some(tx) = tx {
            if let Some(rich) = children(tx, "rich").next() {
                let mut paragraphs = Vec::new();
                for node in &rich.children {
                    if let Node::Element(p) = node
                        && p.namespace == MAIN
                        && local(p) == "p"
                    {
                        let mut paragraph = String::new();
                        for e in walk(&p.children).filter(|e| e.namespace == MAIN) {
                            pay(work, 1)?;
                            match local(e) {
                                "t" => paragraph.push_str(&text(e)),
                                "br" => paragraph.push('\n'),
                                _ => (),
                            }
                        }
                        paragraphs.push(paragraph);
                    }
                }
                parts.push(paragraphs.join("\n"));
            } else {
                parts.push(
                    points(Some(tx), work)?
                        .into_iter()
                        .next()
                        .flatten()
                        .unwrap_or_default(),
                );
            }
        } else {
            if enabled(property("showSerName")) {
                parts.push(series.name.clone());
            }
            if enabled(property("showCatName")) {
                let category = series.categories.get(index).and_then(|v| v.as_deref());
                parts.push(if self.numeric_categories {
                    match category.and_then(|s| s.parse().ok()) {
                        Some(n) => formatted(n, &self.category_format, date1904, work)?,
                        None => String::new(),
                    }
                } else if let Some(category) = category {
                    category.to_owned()
                } else if let Some(x) = series.x.get(index).filter(|n| n.is_finite()) {
                    formatted(*x, &self.x_format, date1904, work)?
                } else {
                    (index + 1).to_string()
                });
            }
            if enabled(property("showVal")) {
                parts.push(formatted(
                    value,
                    format.unwrap_or(&self.value_format),
                    date1904,
                    work,
                )?);
            }
            if circular && enabled(property("showPercent")) {
                if self.total > 0. {
                    parts.push(formatted(
                        value.abs() / self.total,
                        format.unwrap_or("0%"),
                        date1904,
                        work,
                    )?);
                }
            }
        }
        let separator = property("separator")
            .map(text)
            .unwrap_or_else(|| "\n".into());
        let text_value = parts.join(&separator);
        let key = enabled(property("showLegendKey"));
        if text_value.is_empty() && !key {
            return Ok(());
        }
        // Charge before escaping/layout/output; every character can expand in XML.
        pay(
            work,
            text_value
                .len()
                .checked_mul(24)
                .and_then(|n| n.checked_add(2048))
                .ok_or(LIMIT)?,
        )?;

        // Text properties inherit independently, including explicit false bold/italic.
        let mut fonts = Vec::new();
        for node in [
            tx,
            point.and_then(|p| p.get("txPr")).copied(),
            self.base.get("txPr").copied(),
        ]
        .into_iter()
        .flatten()
        {
            for e in walk(&node.children) {
                pay(work, 16)?;
                if e.namespace == MAIN && matches!(local(e), "rPr" | "defRPr") {
                    fonts.push(e);
                }
            }
        }
        let font_attr = |name: &str| fonts.iter().find_map(|e| attribute(e, name));
        let size = font_attr("sz")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|s| s.is_finite())
            .map(|n| n / 75.)
            .unwrap_or(12.)
            .clamp(1., 400.);
        let font = fonts
            .iter()
            .find_map(|e| main_child(e, "latin").and_then(|e| attribute(e, "typeface")))
            .unwrap_or("Arial, sans-serif");
        let ink = fonts
            .iter()
            .find(|e| main_child(e, "solidFill").is_some() || main_child(e, "noFill").is_some())
            .map(|e| color(Some(e), colors, "var(--chart-ink)"))
            .unwrap_or_else(|| "var(--chart-ink)".into());
        let bold = matches!(font_attr("b"), Some("1" | "true"));
        let italic = matches!(font_attr("i"), Some("1" | "true"));
        let body = property("txPr").and_then(|e| main_child(e, "bodyPr"));
        let rotation = body
            .and_then(|e| attribute(e, "rot"))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite())
            .map(|n| n / 60000.)
            .unwrap_or(0.)
            .clamp(-360., 360.);
        let lines: Vec<_> = text_value.split('\n').collect();
        let key_width = if key { size + 4. } else { 0. };
        let width = lines.iter().map(|s| s.chars().count()).max().unwrap_or(0) as f64 * size * 0.6
            + key_width
            + 6.;
        let height = lines.len() as f64 * size * 1.2 + 4.;
        let bounds = chart::oriented_bounds(chart::OrientedRectangle {
            center: [0., 0.],
            width,
            height,
            angle: rotation.to_radians(),
        });
        let (w, h) = (bounds.width, bounds.height);
        let requested = property("dLblPos").and_then(|e| attribute(e, "val"));
        let (x, y, leader) = match position {
            Position::Bar {
                horizontal,
                category,
                end,
                base,
                stacked,
            } => {
                let direction = if end >= base { 1. } else { -1. };
                let half = if horizontal { w / 2. } else { h / 2. };
                let p = match requested.unwrap_or(if stacked { "ctr" } else { "outEnd" }) {
                    "ctr" => (end + base) / 2.,
                    "inBase" => base + direction * (half + 3.),
                    "inEnd" => end - direction * (half + 3.),
                    _ => end + direction * (half + 3.),
                };
                if horizontal {
                    (p, category, None)
                } else {
                    (category, p, None)
                }
            }
            Position::Point {
                x,
                y,
                area_base,
                plot: [left, top, width, height],
            } => {
                let desired =
                    match requested.unwrap_or(if area_base.is_some() { "ctr" } else { "r" }) {
                        "t" => (x, y - h / 2. - 4., None),
                        "b" => (x, y + h / 2. + 4., None),
                        "l" => (x - w / 2. - 4., y, None),
                        "ctr" => (x, area_base.map_or(y, |b| (b + y) / 2.), None),
                        _ => (x + w / 2. + 4., y, None),
                    };
                // Automatic point labels may change sides to avoid axis and
                // legend space. Explicit positions retain their authored offset.
                if requested.is_none()
                    && area_base.is_none()
                    && x >= left
                    && x <= left + width
                    && y >= top
                    && y <= top + height
                {
                    let dx = w / 2. + 4.;
                    let dy = h / 2. + 4.;
                    [
                        (dx, 0.),
                        (-dx, 0.),
                        (0., -dy),
                        (0., dy),
                        (dx, -dy),
                        (-dx, -dy),
                        (dx, dy),
                        (-dx, dy),
                    ]
                    .into_iter()
                    .map(|(dx, dy)| (x + dx, y + dy, None))
                    .find(|(x, y, _)| {
                        x - w / 2. >= left
                            && x + w / 2. <= left + width
                            && y - h / 2. >= top
                            && y + h / 2. <= top + height
                    })
                    .unwrap_or(desired)
                } else {
                    desired
                }
            }
            Position::Pie {
                center: [cx, cy],
                radius,
                inner,
                angle,
            } => {
                let outside = requested == Some("outEnd");
                let distance = if outside {
                    radius + 12.
                } else if requested == Some("inEnd") {
                    (radius - h / 2. - 4.).max(inner)
                } else {
                    (radius + inner) / 2.
                };
                let x = cx
                    + distance * angle.cos()
                    + if outside {
                        w / 2. * angle.cos().signum()
                    } else {
                        0.
                    };
                let y = cy + distance * angle.sin();
                (
                    x,
                    y,
                    if outside && enabled(property("showLeaderLines")) {
                        Some([cx + radius * angle.cos(), cy + radius * angle.sin()])
                    } else {
                        None
                    },
                )
            }
        };
        if !x.is_finite() || !y.is_finite() || x.abs() == f64::MAX || y.abs() == f64::MAX {
            return Ok(());
        }
        // Labels may extend beyond the plot, but must remain inside the chart.
        // Use rotated bounds so angled text also fits; oversized labels retain
        // their authored position until wrapping/collision layout is available.
        let x = if w + 4. <= canvas[0] {
            x.clamp(w / 2. + 2., canvas[0] - w / 2. - 2.)
        } else {
            x
        };
        let y = if h + 4. <= canvas[1] {
            y.clamp(h / 2. + 2., canvas[1] - h / 2. - 2.)
        } else {
            y
        };
        write!(out, r#"<g data-label="{index}">"#).unwrap();
        if let Some([sx, sy]) = leader {
            write!(out,r#"<path d="M{sx:.3} {sy:.3}L{:.3} {y:.3}" fill="none" stroke="var(--chart-ink)"/>"#,x+(sx-x).signum()*w/2.).unwrap();
        }
        write!(
            out,
            r#"<g transform="translate({x:.3} {y:.3}) rotate({rotation:.3})">"#
        )
        .unwrap();
        let shape = property("spPr");
        if let Some(shape) = shape {
            for _ in walk(&shape.children) {
                pay(work, 8)?;
            }
        }
        let fill = color(shape, colors, "none");
        let line = shape.and_then(|e| main_child(e, "ln"));
        let stroke = color(
            line,
            colors,
            if line.is_some() {
                "var(--chart-ink)"
            } else {
                "none"
            },
        );
        let stroke_width = line
            .and_then(|e| attribute(e, "w"))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite())
            .map(|n| n / 9525.)
            .unwrap_or(1.)
            .clamp(0., 100.);
        write!(out,r#"<rect x="{:.3}" y="{:.3}" width="{width:.3}" height="{height:.3}" fill="{fill}" stroke="{stroke}" stroke-width="{stroke_width:.3}"/>"#,-width/2.,-height/2.).unwrap();
        if key {
            write!(out,r#"<rect data-legend-key="true" x="{:.3}" y="{:.3}" width="{size:.3}" height="{size:.3}" fill="{paint}"/>"#,-width/2.+3.,-size/2.).unwrap();
        }
        write!(out,r#"<text font-family="{}" font-size="{size:.3}" font-weight="{}" font-style="{}" text-anchor="middle" fill="{ink}" xml:space="preserve">"#,escape(font),if bold {"bold"} else {"normal"},if italic {"italic"} else {"normal"}).unwrap();
        for (i, line) in lines.iter().enumerate() {
            write!(
                out,
                r#"<tspan x="{:.3}" y="{:.3}">{}</tspan>"#,
                key_width / 2.,
                (i as f64 - (lines.len() - 1) as f64 / 2.) * size * 1.2 + size * 0.35,
                escape(line)
            )
            .unwrap();
        }
        out.push_str("</text></g></g>");
        Ok(())
    }
}
