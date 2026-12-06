use super::*;
#[path = "drawing_render_grid.rs"]
mod grid;
#[path = "drawing_render_scale.rs"]
mod scale;
use scale::ticks;
use crate::commands::spreadsheet::drawing_package::render::shape;
use crate::commands::spreadsheet::chart::{
    self, AxisMap, AxisRequest, AxisScale, Interpolation, NegativeMode, PathCommand, PieRequest,
    SeriesRequest,
};

#[path = "drawing_render_labels.rs"]
mod labels;
use labels::{Labels, Position};

// Wrap at word boundaries, falling back to glyph boundaries for an oversized word.
// Measure the same fallback face and kerning used by the other chart labels.
fn legend_lines<'a>(value: &'a str, width: f64, size: f64,
    font: &terminal_png_rust::font::Font<'_>, work: &mut usize,
) -> Result<Vec<&'a str>, String> {
    let mut lines = Vec::new();
    for paragraph in value.split('\n') {
        let paragraph = paragraph.trim_end();
        let mut start = 0;
        let mut boundary = None;
        let mut wrapped = false;
        for (i, c) in paragraph.char_indices() {
            let end = i + c.len_utf8();
            while i > start {
                pay(work, end - start)?;
                if shape::text::width(&paragraph[start..end], size, font) <= width { break; }
                let cut = boundary.filter(|&b| b > start).unwrap_or(i);
                pay(work, 32)?;
                lines.push(paragraph[start..cut].trim_end());
                start = cut;
                wrapped = true;
                boundary = None;
            }
            if wrapped && start == i && c.is_whitespace() { start = end; continue; }
            if c.is_whitespace() || c == '-' { boundary = Some(end); }
        }
        pay(work, 32)?;
        lines.push(paragraph[start..].trim_end());
    }
    Ok(lines)
}

fn children<'a>(node: &'a Element, name: &'a str) -> impl Iterator<Item = &'a Element> {
    node.children.iter().filter_map(move |n| match n {
        Node::Element(e) if e.namespace == CHART && local(e) == name => Some(e),
        _ => None,
    })
}
fn val<'a>(node: &'a Element, name: &str) -> Option<&'a str> {
    child(node, name).and_then(|e| attribute(e, "val"))
}
fn number(node: &Element, name: &str) -> Option<f64> {
    val(node, name)
        .and_then(|n| n.parse::<f64>().ok())
        .filter(|n| n.is_finite())
}
fn escape(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .fold(String::new(), |mut out, c| {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                _ => out.push(c),
            };
            out
        })
}
fn label(out: &mut String, x: f64, y: f64, value: &str, anchor: &str, size: usize, style: Option<&str>) {
    let value = escape(value);
    if let Some(style) = style {
        write!(out,r#"<text x="{x:.3}" y="{y:.3}" {style} text-anchor="{anchor}">{value}</text>"#).unwrap();
    } else {
        write!(out,r#"<text x="{x:.3}" y="{y:.3}" font-size="{size}" text-anchor="{anchor}" fill="var(--chart-ink)">{value}</text>"#).unwrap();
    }
}
#[allow(clippy::too_many_arguments)]
fn axis_label(out: &mut String, x: f64, y: f64, value: &str, anchor: &str,
    axis: Option<&Element>, style: &labels::TextStyle<'_>, theme: &[Node], id: &str, work: &mut usize) -> Result<(), String> {
    pay(work, value.len().saturating_mul(16).saturating_add(512))?;
    if let Some(paint) = axis.and_then(|e| child(e, "spPr")).and_then(shape::paint_source)
        && !value.is_empty() {
        let (size, font) = (style.size, style.font);
        let width = shape::text::width(value, size, font);
        let ascent = f64::from(font.ascent()) * size / f64::from(font.units_per_em());
        let descent = f64::from(font.descent()) * size / f64::from(font.units_per_em());
        let left = x - match anchor { "end" => width, "middle" => width / 2., _ => 0. };
        let top = y - ascent;
        let height = ascent - descent;
        let mut defs = String::new();
        let (paint, opacity) = shape::fill(Some(paint), theme, None,
            &format!("{id}-axis-label-{}", out.len()), [left, top, width, height], [left, top, left + width, top + height], &mut defs, work)?;
        if paint != "none" {
            write!(out, r#"{defs}<rect data-axis-label-fill="true" x="{left:.3}" y="{top:.3}" width="{width:.3}" height="{height:.3}" fill="{paint}" fill-opacity="{opacity:.6}"/>"#).unwrap();
        }
    }
    style.label(out, x, y, value, anchor, 0., theme, id, work)?;
    Ok(())
}

fn rich(node: &Element) -> String {
    walk(&node.children)
        .filter(|e| e.namespace == MAIN && local(e) == "t")
        .map(text)
        .collect::<Vec<_>>()
        .join("")
}
fn points(node: Option<&Element>, work: &mut usize) -> Result<Vec<Option<String>>, String> {
    let Some(node) = node else {
        return Ok(Vec::new());
    };
    let cache = walk(&node.children).find(|e| {
        e.namespace == CHART && matches!(local(e), "numCache" | "strCache" | "numLit" | "strLit")
    });
    let Some(cache) = cache else {
        return Ok(Vec::new());
    };
    let mut count = val(cache, "ptCount")
        .map(|n| n.parse::<usize>().map_err(|_| "Invalid chart point count"))
        .transpose()?
        .unwrap_or(0);
    for point in children(cache, "pt") {
        let index = attribute(point, "idx")
            .ok_or("Missing chart point index")?
            .parse::<usize>()
            .map_err(|_| "Invalid chart point index")?;
        count = count.max(index.checked_add(1).ok_or(LIMIT)?);
    }
    pay(work, count.checked_mul(64).ok_or(LIMIT)?)?;
    let mut values = vec![None; count];
    for point in children(cache, "pt") {
        let index = attribute(point, "idx").unwrap().parse::<usize>().unwrap();
        if let Some(value) = child(point, "v") {
            values[index] = Some(text(value));
        }
    }
    Ok(values)
}
fn numeric(points: Vec<Option<String>>) -> Vec<f64> {
    points
        .into_iter()
        .map(|n| n.and_then(|n| n.parse::<f64>().ok()).unwrap_or(f64::NAN))
        .collect()
}
fn palette(theme: Option<&str>, work: &mut usize) -> Result<Vec<String>, String> {
    let mut colors = ["4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"]
        .map(|s| format!("#{s}"))
        .to_vec();
    if let Some(theme) = theme {
        let nodes = parse(theme, work)?;
        if let Some(scheme) = walk(&nodes).find(|e| e.namespace == MAIN && local(e) == "clrScheme")
        {
            for (i, color) in colors.iter_mut().enumerate() {
                if let Some(entry) = child(scheme, &format!("accent{}", i + 1))
                    && let Some(value) = walk(&entry.children).find_map(|e| match local(e) {
                        "srgbClr" => attribute(e, "val"),
                        "sysClr" => attribute(e, "lastClr"),
                        _ => None,
                    })
                    && value.len() == 6
                    && value.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    *color = format!("#{value}");
                }
            }
        }
    }
    Ok(colors)
}
fn color(node: Option<&Element>, colors: &[String], fallback: &str) -> String {
    let Some(node) = node else {
        return fallback.into();
    };
    if main_child(node, "noFill").is_some() {
        return "none".into();
    }
    let Some(fill) = main_child(node, "solidFill") else {
        return fallback.into();
    };
    for element in walk(&fill.children).filter(|e| e.namespace == MAIN) {
        match local(element) {
            "srgbClr" => {
                if let Some(s) = attribute(element, "val")
                    .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                {
                    return format!("#{s}");
                }
            }
            "schemeClr" => {
                if let Some(i) = attribute(element, "val")
                    .and_then(|s| s.strip_prefix("accent"))
                    .and_then(|s| s.parse::<usize>().ok())
                    .filter(|&i| i > 0 && i <= colors.len())
                {
                    return colors[i - 1].clone();
                }
            }
            _ => (),
        }
    }
    fallback.into()
}
struct Series<'a> {
    index: usize,
    identity: usize,
    order: u32,
    node: &'a Element,
    name: String,
    values: Vec<f64>,
    x: Vec<f64>,
    categories: Vec<Option<String>>,
    color: String,
    line: Option<shape::ChartOutline>,
    marker_color: Element,
    marker_line: Option<&'a Element>,
    points: BTreeMap<usize, &'a Element>,
}
impl Series<'_> {
    fn point_explosion(&self, index: usize) -> f64 {
        self.points.get(&index).and_then(|point| number(point, "explosion"))
            .or_else(|| number(self.node, "explosion"))
            .unwrap_or(0.).clamp(0., 400.) / 100.
    }
    fn point_color(&self, index: usize, colors: &[String], fallback: &str) -> String {
        let base = color(child(self.node, "spPr"), colors, fallback);
        color(
            self.points.get(&index).and_then(|p| child(p, "spPr")),
            colors,
            &base,
        )
    }
}
#[allow(clippy::too_many_arguments)]
fn draw_marker(out: &mut String, s: &Series<'_>, point: Option<usize>, symbol: &str,
    [x, y]: [f64; 2], colors: &[String], theme: &[Node], id: &str, work: &mut usize) -> Result<Option<chart::OrientedRectangle>, String> {
    pay(work, 256)?;
    let marker = child(s.node, "marker");
    let point_marker = point.and_then(|i| s.points.get(&i)).and_then(|p| child(p, "marker"));
    let symbol = point_marker
        .and_then(|m| val(m, "symbol"))
        .unwrap_or(symbol);
    if symbol == "none" {
        return Ok(None);
    }
    let symbol = match symbol {
        "triangle" => "triangle-up",
        "plus" => "cross",
        "star" => "asterisk",
        "auto" => {
            ["diamond", "square", "triangle-up", "x", "circle"][s.identity % 5]
        }
        other => other,
    };
    let size = point_marker
        .and_then(|m| number(m, "size"))
        .or_else(|| marker.and_then(|m| number(m, "size")))
        .unwrap_or(5.)
        .clamp(2., 72.) as u32;
    let extent = size as f64 * 4. / 3.;
    let geometry = chart::marker_geometry(symbol, size, [x, y], 4. / 3.);
    let path = |commands: &[chart::MarkerCommand]| {
        let mut path = String::new();
        for command in commands {
            match command {
                chart::MarkerCommand::Move([x, y]) => {
                    write!(path, "M{x:.3} {y:.3}")
                }
                chart::MarkerCommand::Line([x, y]) => {
                    write!(path, "L{x:.3} {y:.3}")
                }
                chart::MarkerCommand::Cubic([[a, b], [c, d], [x, y]]) => {
                    write!(path, "C{a:.3} {b:.3} {c:.3} {d:.3} {x:.3} {y:.3}")
                }
                chart::MarkerCommand::Close => write!(path, "Z"),
            }
            .unwrap();
        }
        path
    };
    let shape = marker.and_then(|m| child(m, "spPr"));
    let point_shape = point_marker.and_then(|m| child(m, "spPr"));
    // Marker defaults follow series identity, independently of an authored line paint.
    let automatic = &colors[s.identity % colors.len()];
    let fill = color(point_shape, colors, &color(shape, colors, automatic));
    let fallback_line = if s.marker_line.is_none() {
        parse(&format!(r#"<a:ln xmlns:a="{MAIN}" w="{}" cap="sq"><a:miter lim="400000"/></a:ln>"#, geometry.stroke_width * 9525.), work)?
    } else { Vec::new() };
    let inherited = s.marker_line.map(Ok).unwrap_or_else(|| root(&fallback_line))?;
    let outline = shape::chart_outline([
        point_shape.and_then(|p| main_child(p, "ln")),
        shape.and_then(|p| main_child(p, "ln")),
    ], Some((inherited, &s.marker_color, 1.)), automatic, theme, id,
        [x - extent / 2., y - extent / 2., extent, extent], work)?;
    let glow = point.and_then(|_| point_shape.and_then(|p| main_child(p, "effectLst"))
        .or_else(|| shape.and_then(|p| main_child(p, "effectLst"))))
        .and_then(|e| main_child(e, "glow"));
    let glow = marker_glow(glow, &geometry, &fill, &outline, theme, id, work)?;
    write!(out,r#"<g data-marker="{}">{}{glow}<path d="{}" fill="{fill}"/><path d="{}" fill="none" {}/>"#,geometry.shape,outline.defs,path(&geometry.fill),path(&geometry.outline),outline.attributes).unwrap();
    if let Some(i) = point {
        write!(out, "<title>{}: {}</title>", escape(&s.name), s.values[i]).unwrap();
    }
    out.push_str("</g>");
    let stroke = if matches!(outline.paint.as_str(), "none" | "rgba(0,0,0,0)") { 0. }
        else { outline.geometry.width * 4. / 3. };
    // The built-in polygon joins fit within 1.5 stroke widths of the marker.
    let extent = extent + 3. * stroke;
    Ok((geometry.shape != "none" && (fill != "none" || stroke > 0.)).then_some(
        chart::OrientedRectangle { center: [x,y], width: extent, height: extent, angle: 0. }))
}

fn marker_glow(
    glow: Option<&Element>,
    geometry: &chart::MarkerGeometry,
    fill: &str,
    outline: &shape::ChartOutline,
    theme: &[Node],
    id: &str,
    work: &mut usize,
) -> Result<String, String> {
    let Some(glow) = glow else {
        return Ok(String::new());
    };
    use document_ast_rust::vector::{Path, PathSegment};
    let mut path = |commands: &[chart::MarkerCommand]| -> Result<Path, String> {
        let mut path = Path::default();
        for command in commands {
            pay(work, 64)?;
            path.segments.push(match command {
                chart::MarkerCommand::Move(p) => PathSegment::MoveTo(p.map(|n| n * 0.75)),
                chart::MarkerCommand::Line(p) => PathSegment::LineTo(p.map(|n| n * 0.75)),
                chart::MarkerCommand::Cubic(p) => PathSegment::CurveTo([
                    p[0][0] * 0.75,
                    p[0][1] * 0.75,
                    p[1][0] * 0.75,
                    p[1][1] * 0.75,
                    p[2][0] * 0.75,
                    p[2][1] * 0.75,
                ]),
                chart::MarkerCommand::Close => PathSegment::Close,
            });
        }
        Ok(path)
    };
    let fill_path = path(&geometry.fill)?;
    let line_path = path(&geometry.outline)?;
    let outline_path = office_package_rust::geometry::stroke_outline(
        &line_path,
        &outline.geometry,
        work,
    )?;
    shape::chart_glow(
        glow,
        &[(&fill_path, fill), (&outline_path, &outline.paint)],
        theme,
        id,
        work,
    )
}

fn axis(scale: AxisScale, min: f64, max: f64, offset: f64, length: f64, inverted: bool) -> AxisMap {
    AxisMap::new(AxisRequest {
        scale,
        minimum: min,
        maximum: max,
        offset,
        length,
        inverted,
        circular: false,
        span: [0., 1.],
    })
}
fn tick(n: f64, percent: bool) -> String {
    if percent {
        format!("{:.0}%", n * 100.)
    } else if n != 0. && (n.abs() < 0.001 || n.abs() >= 1e9) {
        format!("{n:.2e}")
    } else {
        let s = format!("{n:.6}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

pub(in crate::commands::spreadsheet) fn render(
    nodes: &[Node],
    theme: Option<&str>,
    date1904: bool,
    [width, height]: [f64; 2],
    id: &str,
    work: &mut usize,
) -> Result<String, String> {
    let space = root(nodes)?;
    let chart = child(space, "chart").ok_or("Missing chart")?;
    let chart_style = walk(&space.children).filter(|e| local(e) == "style"
        && e.namespace == "http://schemas.microsoft.com/office/drawing/2007/8/2/chart")
        .filter_map(|e| attribute(e, "val").and_then(|s| s.parse::<u32>().ok()).and_then(|n| n.checked_sub(100)))
        .find(|n| (1..=48).contains(n))
        .or_else(|| walk(&space.children).filter(|e| local(e) == "style" && e.namespace == CHART)
            .filter_map(|e| attribute(e, "val").and_then(|s| s.parse::<u32>().ok()))
            .find(|n| (1..=48).contains(n))).unwrap_or(2);
    let plot = child(chart, "plotArea").ok_or("Missing chart plot area")?;
    let groups: Vec<_> = plot
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
        .collect();
    if groups.is_empty() {
        return Err("The chart has no plots".into());
    }
    let colors = palette(theme, work)?;
    let outline_theme = theme.map(|source| parse(source, work)).transpose()?.unwrap_or_default();
    let font_scheme = walk(&outline_theme).find(|e| e.namespace == MAIN && local(e) == "fontScheme");
    let text_defaults = (chart_style, child(space, "txPr"));
    let fallback_line = parse(&format!(r#"<a:ln xmlns:a="{MAIN}" w="19050"><a:miter lim="400000"/></a:ln>"#), work)?;
    let mut subtle_line = None;
    for node in walk(&outline_theme) {
        pay(work, 64)?;
        if node.namespace == MAIN && local(node) == "fmtScheme" {
            subtle_line = main_child(node, "lnStyleLst").and_then(|e| main_child(e, "ln"));
            break;
        }
    }
    let line_multiplier = if subtle_line.is_none() { 1. } else {
        match chart_style { 1..=8 => 3., 25..=32 => 7., _ => 5. }
    };
    let mut plots = Vec::new();
    let mut series_index = 0;
    for group in groups {
        let kind = match local(group) {
            "barChart" => {
                if val(group, "barDir") == Some("bar") {
                    "bar"
                } else {
                    "column"
                }
            }
            "lineChart" => "line",
            "areaChart" => "area",
            "pieChart" => "pie",
            "doughnutChart" => "doughnut",
            "scatterChart" => "scatter",
            other => return Err(format!("Chart rendering is not available for {other}")),
        };
        let mut series = Vec::new();
        for node in children(group, "ser") {
            let i = series_index;
            series_index += 1;
            // API ordinals follow plot order; authored IDs keep automatic paint
            // and fallback names stable when a series moves to another plot.
            let identity = val(node, "idx").and_then(|s| s.parse::<u32>().ok());
            let order = val(node, "order")
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(i as u32);
            let tx = child(node, "tx");
            let name = points(tx, work)?
                .into_iter()
                .flatten()
                .next()
                .or_else(|| tx.and_then(|t| child(t, "v")).map(text))
                .unwrap_or_else(|| format!("Series {}", identity.map_or(i as u64, u64::from) + 1));
            let values = numeric(points(
                child(node, if kind == "scatter" { "yVal" } else { "val" }),
                work,
            )?);
            let x = if kind == "scatter" && child(node, "xVal").is_none() {
                // OOXML permits an omitted X source; use implicit point indices.
                (1..=values.len()).map(|i| i as f64).collect()
            } else {
                numeric(points(child(node, "xVal"), work)?)
            };
            let categories = points(child(node, "cat"), work)?;
            let shape = child(node, "spPr");
            let fallback = &colors[identity.map_or(i, |id| id as usize) % colors.len()];
            let paint = if matches!(kind, "line" | "scatter") {
                let line = color(shape.and_then(|p| main_child(p, "ln")), &colors, fallback);
                // A hidden line does not hide automatic markers or their legend key.
                if line == "none" {
                    fallback.clone()
                } else {
                    line
                }
            } else {
                color(shape, &colors, fallback)
            };
            let mut placeholder = parse(&format!(r#"<a:color xmlns:a="{MAIN}"><a:srgbClr val="{}"/></a:color>"#, &fallback[1..]), work)?;
            let Node::Element(marker_color) = placeholder.pop().unwrap() else { unreachable!() };
            let line = if matches!(kind, "line" | "scatter") {
                let automatic = subtle_line.unwrap_or(root(&fallback_line)?);
                Some(shape::chart_outline([shape.and_then(|p| main_child(p, "ln")), None],
                    Some((automatic, &marker_color, line_multiplier)), fallback, &outline_theme,
                    &format!("{id}-series-{i}"), [0., 0., width, height], work)?)
            } else { None };
            let mut point_styles = BTreeMap::new();
            for point in children(node, "dPt") {
                pay(work, 64)?;
                if let Some(index) = val(point, "idx").and_then(|s| s.parse::<usize>().ok()) {
                    point_styles.entry(index).or_insert(point);
                }
            }
            series.push(Series {
                index: i,
                identity: identity.map_or(i, |id| id as usize),
                order,
                node,
                name,
                values,
                x,
                categories,
                color: paint,
                line,
                marker_color,
                marker_line: subtle_line,
                points: point_styles,
            });
        }
        if series.is_empty() {
            return Err("The chart has no series".into());
        }
        let (category_axis, value_axis) = plot_axes(group, plot, kind == "scatter")?;
        let (totals, bounds) = domain(&series, group, work)?;
        plots.push(Plot {
            node: group,
            kind,
            series,
            category_axis,
            value_axis,
            totals,
            bounds,
        });
    }
    let first = &plots[0];
    let circular = matches!(first.kind, "pie" | "doughnut");
    if plots
        .iter()
        .any(|p| matches!(p.kind, "pie" | "doughnut") != circular)
    {
        return Err("Circular and Cartesian plots cannot share a chart".into());
    }
    let kind = if plots.len() == 1 {
        first.kind
    } else {
        "combined"
    };
    let series = &first.series;
    let title = child(chart, "title").map(rich).unwrap_or_default();
    let legend = child(chart, "legend");
    let legend_position = legend
        .and_then(|l| val(l, "legendPos"))
        .unwrap_or(if legend.is_some() { "r" } else { "none" });
    let legend_overlay = legend.is_some_and(|l| matches!(val(l, "overlay"), Some("1" | "true")));
    let legend_side = legend.is_some() && !matches!(legend_position, "b" | "t");
    let title_height = if title.is_empty() { 12. } else { 36. };
    let legend_style = labels::text_style([legend.and_then(|e| child(e, "txPr"))],
        text_defaults, &colors, &outline_theme, font_scheme, work)?;
    let (legend_font_size, legend_font) = (legend_style.size, legend_style.font);
    let entries: Vec<_> = if legend.is_none() { Vec::new() } else if circular {
        series[0]
            .values
            .iter()
            .enumerate()
            .filter(|(_, value)| value.is_finite())
            .map(|(i, _)| {
                (
                    series[0]
                        .categories
                        .get(i)
                        .and_then(|v| v.as_deref())
                        .map(str::to_owned)
                        .unwrap_or_else(|| (i + 1).to_string()),
                    series[0].point_color(i, &colors, &colors[i % colors.len()]),
                    None,
                )
            })
            .collect()
    } else {
        pay(work, series_index.saturating_mul(64))?;
        let mut ordered: Vec<_> = plots.iter().flat_map(|p| p.series.iter().map(move |s| (p, s))).collect();
        ordered.sort_by_key(|(_, s)| s.order);
        ordered
            .into_iter()
            .map(|(p, s)| (s.name.clone(), s.color.clone(), Some((p, s))))
            .collect()
    };
    let line_height = f64::from(legend_font.ascent() - legend_font.descent())
        * legend_font_size / f64::from(legend_font.units_per_em());
    let ascent = f64::from(legend_font.ascent()) * legend_font_size / f64::from(legend_font.units_per_em());
    // Excel line keys have a fixed physical length, independent of legend font size.
    let (key_width, text_offset) = if entries.iter().any(|(_, _, source)|
        source.is_some_and(|(plot, _)| plot.kind == "line" || (plot.kind == "scatter" && val(plot.node, "scatterStyle") != Some("marker")))
    ) { (26., 28.) } else { (10., 16.) };
    let available = if legend_side { width / 3. } else { (width - 36.).max(1.) };
    let lines = entries.iter().map(|(name, _, _)|
        legend_lines(name, (available - text_offset - 8.).max(1.), legend_font_size, legend_font, work)
    ).collect::<Result<Vec<_>, _>>()?;
    pay(work, entries.len().saturating_mul(64))?;
    let mut positions = Vec::with_capacity(entries.len());
    let mut rows = Vec::new();
    let (mut x, mut y, mut row_height, mut row_start) = (4_f64, 4_f64, 0_f64, 0);
    let mut natural_width = 0_f64;
    for (index, text) in lines.iter().enumerate() {
        let text_width = text.iter().map(|line| shape::text::width(line, legend_font_size, legend_font)).fold(0_f64, f64::max);
        let entry_width = text_width + text_offset;
        let entry_height = (text.len() as f64 * line_height).max(10.);
        if index > row_start && (legend_side || x + entry_width + 4. > available) {
            let width = x - 4.;
            natural_width = natural_width.max(width);
            rows.push((row_start, index, width));
            row_start = index;
            x = 4.; y += row_height + 4.; row_height = 0.;
        }
        positions.push([x, y]);
        x += entry_width + 8.;
        row_height = row_height.max(entry_height);
    }
    if !entries.is_empty() {
        natural_width = natural_width.max(x - 4.);
        rows.push((row_start, entries.len(), x - 4.));
    }
    if !legend_side {
        for (start, end, width) in rows {
            for position in &mut positions[start..end] { position[0] += (natural_width - width) / 2.; }
        }
    }
    natural_width = natural_width.min(available);
    let natural_height = if entries.is_empty() { 0. } else { (y + row_height + 4.).min((height - title_height - 16.).max(1.)) };
    let legend_width = if legend_side { natural_width } else { 0. };
    let legend_height = if legend.is_some() && !legend_side { natural_height } else { 0. };
    let reserved_width = if legend_overlay { 0. } else { legend_width };
    let reserved_height = if legend_overlay { 0. } else { legend_height };
    let left = if circular { 18. } else { 56. }
        + if legend_position == "l" {
            reserved_width
        } else {
            0.
        };
    let right_axis = plots.iter().any(|p| {
        p.value_axis
            .is_some_and(|a| val(a, "axPos") == Some("r") && axis_visible(a))
    });
    let top_axis = plots.iter().any(|p| {
        p.category_axis
            .is_some_and(|a| val(a, "axPos") == Some("t") && axis_visible(a))
    });
    let top = title_height
        + if top_axis { 24. } else { 0. }
        + if legend_position == "t" {
            reserved_height
        } else {
            0.
        };
    let pw = (width
        - left
        - if right_axis { 56. } else { 18. }
        - if legend_position != "l" {
            reserved_width
        } else {
            0.
        })
    .max(1.);
    let ph = (height
        - top
        - if circular { 18. } else { 40. }
        - if legend_position != "t" {
            reserved_height
        } else {
            0.
        })
    .max(1.);
    let mut out = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" class="chart" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" data-chart="{kind}" data-legend="{}"><title>{}</title><style>svg.chart{{color-scheme:light;font:12px Arial,sans-serif;--chart-paper:#fff;--chart-ink:#333;--chart-line:#ddd}}</style><rect width="100%" height="100%" fill="{}" stroke="var(--chart-line)"/>"#,
        escape(legend_position),
        escape(if title.is_empty() { kind } else { &title }),
        color(child(space, "spPr"), &colors, "var(--chart-paper)")
    );
    if !title.is_empty() {
        label(&mut out, width / 2., 24., &title, "middle", 16, None);
    }
    let mut data_labels = labels::Layout::default();
    data_labels.collect_marks = plots.iter().any(|plot|
        children(plot.node, "dLbls").next().is_some()
        || plot.series.iter().any(|s| children(s.node, "dLbls").next().is_some()));
    if circular {
        for plot in &plots {
            let group = plot.node;
            let kind = plot.kind;
            let series = &plot.series;
            let count = if kind == "pie" { 1 } else { series.len() };
            // Keep the furthest exploded slice within the plot area.
            let separation = series.iter().take(count).flat_map(|s| {
                s.values.iter().enumerate().filter(|(_, v)| v.is_finite() && **v != 0.)
                    .map(|(index, _)| s.point_explosion(index))
            }).fold(0., f64::max);
            let radius = pw.min(ph) / (2. * (1. + separation));
            let hole = if kind == "doughnut" {
                number(group, "holeSize").unwrap_or(50.).clamp(10., 90.) / 100.
            } else {
                0.
            };
            let ring = radius * (1. - hole) / count as f64;
            for (i, series) in series.iter().take(count).enumerate() {
                write!(out, r#"<g data-series="{}">"#, series.index).unwrap();
                let labels = Labels::new(group, series, work)?;
                let separation = number(series.node, "explosion").unwrap_or(0.).clamp(0., 400.) / 100.;
                // OOXML point values replace the series value; the geometry
                // kernel takes offsets relative to that series value.
                pay(work, series.points.len().checked_mul(64).ok_or(LIMIT)?)?;
                let element_separation = series.points.keys().copied()
                    .map(|index| (index, series.point_explosion(index) - separation)).collect();
                let request = PieRequest {
                    values: &series.values,
                    negative_mode: NegativeMode::Absolute,
                    center: [left + pw / 2., top + ph / 2.],
                    radius: radius - ring * i as f64,
                    inner_radius: if hole == 0. {
                        0.
                    } else {
                        radius - ring * (i + 1) as f64
                    },
                    initial_angle: number(group, "firstSliceAng").unwrap_or(0.),
                    span: 100.,
                    separation,
                    element_separation: Some(&element_separation),
                };
                pay(work, series.values.len().checked_mul(128).ok_or(LIMIT)?)?;
                let wedges = chart::pie_wedges(&request, work)?.collect::<Result<Vec<_>, _>>()?;
                for wedge in wedges {
                    let [cx, cy] = wedge.center;
                    let r = wedge.radius;
                    let inner = wedge.inner_radius;
                    let start = wedge.start_angle;
                    let end = wedge.end_angle;
                    let mid = (start + end) / 2.;
                    let [x1, y1] = [cx + r * start.cos(), cy + r * start.sin()];
                    let [xm, ym] = [cx + r * mid.cos(), cy + r * mid.sin()];
                    let [x2, y2] = [cx + r * end.cos(), cy + r * end.sin()];
                    let mut path = format!(
                        "M{x1:.3} {y1:.3}A{r:.3} {r:.3} 0 0 1 {xm:.3} {ym:.3}A{r:.3} {r:.3} 0 0 1 {x2:.3} {y2:.3}"
                    );
                    let full_circle = (end - start - std::f64::consts::TAU).abs() <= f64::EPSILON * 16.;
                    if inner > 0. {
                        let join = if full_circle { "ZM" } else { "L" };
                        write!(path,"{join}{:.3} {:.3}A{inner:.3} {inner:.3} 0 0 0 {:.3} {:.3}A{inner:.3} {inner:.3} 0 0 0 {:.3} {:.3}Z",cx+inner*end.cos(),cy+inner*end.sin(),cx+inner*mid.cos(),cy+inner*mid.sin(),cx+inner*start.cos(),cy+inner*start.sin()).unwrap();
                    } else if full_circle {
                        path.push('Z');
                    } else {
                        write!(path, "L{cx:.3} {cy:.3}Z").unwrap();
                    }
                    let paint = series.point_color(
                        wedge.index,
                        &colors,
                        &colors[wedge.index % colors.len()],
                    );
                    let name = series
                        .categories
                        .get(wedge.index)
                        .and_then(|v| v.as_deref())
                        .unwrap_or(&series.name);
                    let line = series.points.get(&wedge.index)
                        .and_then(|p| child(p, "spPr")).and_then(|p| main_child(p, "ln"))
                        .or_else(|| child(series.node, "spPr").and_then(|p| main_child(p, "ln")));
                    let shape::ChartOutline { defs, attributes: outline, .. } = if line.is_some() {
                        shape::chart_outline([line, None], None, "none", &outline_theme,
                            &format!("{id}-pie-{}-{}", series.index, wedge.index), [0., 0., width, height], work)?
                    } else { shape::ChartOutline { attributes: r#"stroke="var(--chart-paper)""#.into(), ..Default::default() } };
                    out.push_str(&defs);
                    write!(out,r#"<path d="{path}" fill="{paint}" {outline}><title>{}: {}</title></path>"#,escape(name),series.values[wedge.index]).unwrap();
                    labels.render(
                        &mut data_labels,
                        series,
                        wedge.index,
                        Position::Pie {
                            center: [cx, cy],
                            radius: r,
                            inner,
                            angle: mid,
                        },
                        &colors,
                        &outline_theme,
                        font_scheme,
                        text_defaults,
                        &paint,
                        date1904,
                        [width, height],
                        work,
                    )?;
                }
                out.push_str("</g>");
            }
        }
    } else {
        for index in 0..plots.len() {
            let clip = if plots.len() == 1 {
                id.to_owned()
            } else {
                format!("{id}-{index}")
            };
            cartesian(
                &mut out,
                &plots,
                index,
                chart,
                chart_style,
                [left, top, pw, ph],
                &clip,
                &colors,
                &outline_theme,
                font_scheme,
                text_defaults,
                date1904,
                &mut data_labels,
                [width, height],
                work,
            )?;
        }
    }
    data_labels.render(&mut out, work)?;
    if legend.is_some() {
        let legend_x = if legend_side {
            if legend_position == "l" { if legend_overlay { left + 4. } else { 8. } }
            else { width - natural_width - 8. }
        } else { (width - natural_width) / 2. };
        let max_height = (height - title_height - 16.).max(1.);
        let legend_height = natural_height.min(max_height);
        let legend_y = if legend_position == "tr" { title_height + 4. }
            else if legend_side { title_height + (height - title_height - legend_height) / 2. }
            else if legend_position == "t" { if legend_overlay { top + 4. } else { title_height } }
            else if legend_overlay { top + ph - legend_height - 4. }
            else { height - legend_height - 8. };
        let automatic = [legend_x, legend_y, natural_width, legend_height];
        let [x, y, w, h] = automatic;
        write!(out, r#"<svg data-legend-layout="automatic" x="{x:.3}" y="{y:.3}" width="{w:.3}" height="{h:.3}" viewBox="0 0 {w:.3} {h:.3}" overflow="hidden">"#).unwrap();
        for (index, (name, paint, source)) in entries.iter().enumerate() {
            pay(work, name.len() + 64)?;
            let [x, top] = positions[index];
            let y = top + ascent;
            let line_y = top + line_height / 2.;
            if let Some((plot, series)) = (*source).filter(|(p, _)| matches!(p.kind, "line" | "scatter")) {
                if let Some(line) = &series.line {
                    if plot.kind != "scatter" || val(plot.node, "scatterStyle") != Some("marker") {
                        write!(out, r#"<path d="M{x:.3} {:.3}h{key_width:.3}" fill="none" {}/>"#, line_y, line.attributes).unwrap();
                    }
                }
                let symbol = child(series.node, "marker").and_then(|m| val(m, "symbol"))
                    .unwrap_or(if plot.kind == "scatter" { "circle" }
                        else if matches!(val(plot.node, "marker"), Some("1" | "true")) { "auto" }
                        else { "none" });
                let _ = draw_marker(&mut out, series, None, symbol, [x + key_width / 2., line_y], &colors, &outline_theme, &format!("{id}-legend-{}", series.index), work)?;
            } else {
                write!(
                    out,
                    r#"<rect x="{x:.3}" y="{:.3}" width="{key_width:.3}" height="10" fill="{paint}"/>"#,
                    line_y - 5.
                )
                .unwrap();
            }
            for (line, text) in lines[index].iter().enumerate() {
                legend_style.label(&mut out, x + text_offset, y + line as f64 * line_height, text, "start", 0., &outline_theme, id, work)?;
            }
        }
        out.push_str("</svg>");
    }
    out.push_str("</svg>");
    Ok(out)
}

struct Plot<'a> {
    node: &'a Element,
    kind: &'static str,
    series: Vec<Series<'a>>,
    category_axis: Option<&'a Element>,
    value_axis: Option<&'a Element>,
    totals: Vec<f64>,
    bounds: [f64; 2],
}
fn axis_visible(axis: &Element) -> bool {
    !matches!(val(axis, "delete"), Some("1" | "true"))
}
fn same_axis(a: Option<&Element>, b: Option<&Element>) -> bool {
    a.and_then(|a| val(a, "axId")) == b.and_then(|b| val(b, "axId"))
}
#[allow(clippy::too_many_arguments)]
fn axis_line(out: &mut String, node: Option<&Element>, position: f64, horizontal: bool,
    [left, top, width, height]: [f64; 4], style: u32, theme: &[Node], id: &str, work: &mut usize) -> Result<(), String> {
    let Some(node) = node.filter(|_| position.is_finite()) else { return Ok(()); };
    pay(work, 256)?;
    let line = child(node, "spPr").and_then(|p| main_child(p, "ln"));
    let outline = grid::line_outline(out, line, false, style, theme, id, [width, height], work)?;
    let (x, y, dx, dy) = if horizontal { (left, position, width, 0.) }
        else { (position, top, 0., height) };
    write!(out, r#"<path data-axis-line="{}" d="M{x:.3} {y:.3}l{dx:.3} {dy:.3}" fill="none" {outline}/>"#,
        escape(val(node, "axId").unwrap_or(""))).unwrap();
    Ok(())
}
fn plot_axes<'a>(
    group: &Element,
    area: &'a Element,
    scatter: bool,
) -> Result<(Option<&'a Element>, Option<&'a Element>), String> {
    let ids: Vec<_> = children(group, "axId")
        .filter_map(|e| attribute(e, "val"))
        .collect();
    if ids.is_empty() {
        return Ok((
            children(area, if scatter { "valAx" } else { "catAx" }).next(),
            children(area, "valAx").last(),
        ));
    }
    let [x, y] = ids.as_slice() else {
        return Err("Invalid chart axis references".into());
    };
    let find = |id: &str| {
        area.children.iter().find_map(|n| match n {
            Node::Element(e)
                if e.namespace == CHART
                    && matches!(local(e), "catAx" | "valAx" | "dateAx")
                    && val(e, "axId") == Some(id) =>
            {
                Some(e)
            }
            _ => None,
        })
    };
    Ok((
        Some(find(x).ok_or("Missing chart category axis")?),
        Some(find(y).ok_or("Missing chart value axis")?),
    ))
}
fn domain(
    series: &[Series<'_>],
    group: &Element,
    work: &mut usize,
) -> Result<(Vec<f64>, [f64; 2]), String> {
    let count = series
        .iter()
        .map(|s| s.values.len())
        .max()
        .unwrap_or(0)
        .max(1);
    pay(work, count.checked_mul(64).ok_or(LIMIT)?)?;
    let mut positive = vec![0.; count];
    let mut negative = vec![0.; count];
    let mut totals = vec![0.; count];
    let mut bounds = [f64::INFINITY, f64::NEG_INFINITY];
    for s in series {
        for (i, &v) in s.values.iter().enumerate() {
            pay(work, 1)?;
            if v.is_finite() {
                totals[i] += v.abs();
                if v >= 0. {
                    positive[i] += v;
                } else {
                    negative[i] += v;
                }
                bounds[0] = bounds[0].min(v);
                bounds[1] = bounds[1].max(v);
            }
        }
    }
    if !bounds[0].is_finite() { bounds = [0.; 2]; }
    if matches!(local(group), "barChart" | "bar3DChart" | "areaChart" | "area3DChart") {
        bounds = [bounds[0].min(0.), bounds[1].max(0.)];
    }
    if matches!(val(group, "grouping"), Some("stacked" | "percentStacked")) {
        bounds = [0.; 2];
        for i in 0..count {
            let scale = if val(group, "grouping") == Some("percentStacked") {
                totals[i].max(f64::MIN_POSITIVE)
            } else {
                1.
            };
            bounds[0] = bounds[0].min(negative[i] / scale);
            bounds[1] = bounds[1].max(positive[i] / scale);
        }
    }
    Ok((totals, bounds))
}

#[allow(clippy::too_many_arguments)]
fn cartesian(
    out: &mut String,
    plots: &[Plot<'_>],
    index: usize,
    chart: &Element,
    chart_style: u32,
    [left, top, pw, ph]: [f64; 4],
    id: &str,
    colors: &[String],
    theme: &[Node],
    font_scheme: Option<&Element>,
    text_defaults: (u32, Option<&Element>),
    date1904: bool,
    data_labels: &mut labels::Layout,
    canvas: [f64; 2],
    work: &mut usize,
) -> Result<(), String> {
    // Each plot consults the other groups to resolve its shared axis domains.
    pay(work, plots.len().checked_mul(16).ok_or(LIMIT)?)?;
    let active = &plots[index];
    let series = &active.series;
    let group = active.node;
    let kind = active.kind;
    let horizontal = kind == "bar";
    let scatter = kind == "scatter";
    let stacked = matches!(val(group, "grouping"), Some("stacked" | "percentStacked"));
    let percent = val(group, "grouping") == Some("percentStacked");
    let value_axis = active.value_axis;
    let category_axis = active.category_axis;
    let value_style = labels::text_style([value_axis.and_then(|e| child(e, "txPr"))],
        text_defaults, colors, theme, font_scheme, work)?;
    let category_style = labels::text_style([category_axis.and_then(|e| child(e, "txPr"))],
        text_defaults, colors, theme, font_scheme, work)?;
    let shared_value = |p: &&Plot<'_>| same_axis(p.value_axis, value_axis);
    let shared_category = |p: &&Plot<'_>| same_axis(p.category_axis, category_axis);
    let count = plots
        .iter()
        .filter(shared_category)
        .map(|p| p.totals.len())
        .max()
        .unwrap_or(1);
    let totals = &active.totals;
    let mut positive = vec![0.; totals.len()];
    let mut negative = vec![0.; totals.len()];
    let low = plots.iter().filter(shared_value).map(|p| p.bounds[0]).fold(f64::INFINITY, f64::min);
    let high = plots.iter().filter(shared_value).map(|p| p.bounds[1]).fold(f64::NEG_INFINITY, f64::max);
    let all_percent = plots.iter().filter(shared_value)
        .all(|p| val(p.node, "grouping") == Some("percentStacked"));
    let (low, high, step) = ticks([low, high], value_axis, if horizontal { pw } else { ph },
        horizontal, &value_style, all_percent, date1904, work)?;
    let draw_value = !plots[..index]
        .iter()
        .any(|p| same_axis(p.value_axis, value_axis))
        && value_axis.is_none_or(axis_visible);
    let draw_category = !plots[..index]
        .iter()
        .any(|p| same_axis(p.category_axis, category_axis))
        && category_axis.is_none_or(axis_visible);
    let value_labels = value_axis.is_none_or(|a| val(a, "tickLblPos") != Some("none"));
    let category_labels = category_axis.is_none_or(|a| val(a, "tickLblPos") != Some("none"));
    let value_format = value_axis
        .and_then(|a| child(a, "numFmt"))
        .and_then(|a| attribute(a, "formatCode"));
    let category_format = category_axis
        .and_then(|a| child(a, "numFmt"))
        .and_then(|a| attribute(a, "formatCode"));
    let scaling = value_axis.and_then(|a| child(a, "scaling"));
    let reversed = scaling.and_then(|s| val(s, "orientation")) == Some("maxMin");
    let log = scaling.and_then(|s| number(s, "logBase")).is_some();
    let value = axis(
        if log {
            AxisScale::Logarithmic
        } else {
            AxisScale::Linear
        },
        if log && low <= 0. { 0.1 } else { low },
        high,
        if horizontal { left } else { top },
        if horizontal { pw } else { ph },
        if horizontal { reversed } else { !reversed },
    );
    let category_scaling = category_axis.and_then(|a| child(a, "scaling"));
    let reverse_category = category_scaling.and_then(|a| val(a, "orientation")) == Some("maxMin");
    let numeric_category =
        category_axis.is_some_and(|a| local(a) == "valAx") || category_axis.is_none() && scatter;
    let (xmin, xmax, xstep) = if numeric_category {
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        for s in plots.iter().filter(shared_category).flat_map(|p| &p.series) {
            for x in &s.x {
                pay(work, 1)?;
                if x.is_finite() {
                    min = min.min(*x);
                    max = max.max(*x);
                }
            }
        }
        ticks([min, max], category_axis, if horizontal { ph } else { pw },
            !horizontal, &category_style, false, date1904, work)?
    } else {
        (0.5, count as f64 + 0.5, 1.)
    };
    let categories = axis(
        if numeric_category {
            AxisScale::Linear
        } else {
            AxisScale::Category
        },
        xmin,
        xmax,
        if horizontal { top } else { left },
        if horizontal { ph } else { pw },
        if horizontal {
            !reverse_category
        } else {
            reverse_category
        },
    );
    if !value.valid() || !categories.valid() {
        return Err("Invalid chart axis bounds".into());
    }
    let baseline = value.map(if log {
        value.inverse(if horizontal { left } else { top + ph })
    } else {
        0_f64.clamp(low, high)
    });
    write!(out,r#"<defs><clipPath id="{id}"><rect x="{left}" y="{top}" width="{pw}" height="{ph}"/></clipPath></defs>"#).unwrap();
    // Office stores each axis's crossing in the coordinates of the axis it
    // crosses (MS-OI29500 21.2.2.34), including for secondary axes.
    let crossing = |own: Option<&Element>, cross: Option<&Element>, map: AxisMap,
        min: f64, max: f64, default: f64, categorical: bool| {
        let Some(own) = own.filter(|a| val(a, "crossAx").is_none()
            || val(a, "crossAx") == cross.and_then(|c| val(c, "axId"))) else { return default; };
        let explicit = number(own, "crossesAt").map(|n| {
            if categorical && !numeric_category && val(own, "crossBetween") != Some("midCat") { n - 0.5 }
            else { n }
        });
        let value = explicit.or_else(|| match val(own, "crosses") {
            Some("min") => Some(min), Some("max") => Some(max),
            Some("autoZero") => Some(if categorical && !numeric_category { min } else { 0_f64.clamp(min, max) }), _ => None,
        });
        value.map_or(default, |n| map.map(n.clamp(min, max)))
    };
    let category_default = if horizontal {
        if category_axis.and_then(|a| val(a, "axPos")) == Some("r") { left + pw } else { left }
    } else if category_axis.and_then(|a| val(a, "axPos")) == Some("t") { top } else { top + ph };
    let category_position = crossing(category_axis, value_axis, value,
        if log && low <= 0. { 0.1 } else { low }, high, category_default, false);
    let value_default = if horizontal {
        if value_axis.and_then(|a| val(a, "axPos")) == Some("t") { top } else { top + ph }
    } else if value_axis.and_then(|a| val(a, "axPos")) == Some("r") { left + pw } else { left };
    let value_position = crossing(value_axis, category_axis, categories, xmin, xmax, value_default, true);
    if draw_category {
        axis_line(out, category_axis, category_position, !horizontal, [left, top, pw, ph], chart_style, theme,
            &format!("{id}-category"), work)?;
    }
    if draw_value {
        axis_line(out, value_axis, value_position, horizontal, [left, top, pw, ph], chart_style, theme,
            &format!("{id}-value"), work)?;
    }
    let tick_high = |node: Option<&Element>, position: f64, horizontal: bool| {
        let (low, high) = if horizontal { (top + ph, top) } else { (left, left + pw) };
        if (position - high).abs() < 0.000001 { true }
        else if (position - low).abs() < 0.000001 { false }
        else { node.and_then(|a| val(a, "axPos")) == Some(if horizontal { "t" } else { "r" }) }
    };
    let value_high = tick_high(value_axis, value_position, horizontal);
    let category_high = tick_high(category_axis, category_position, !horizontal);
    let label_position = |node: Option<&Element>, position: f64, horizontal: bool| {
        match node.and_then(|a| val(a, "tickLblPos")) {
            Some("low") => if horizontal { top + ph } else { left },
            Some("high") => if horizontal { top } else { left + pw },
            _ => position,
        }
    };
    let label_high = |node: Option<&Element>, default: bool| {
        match node.and_then(|a| val(a, "tickLblPos")) {
            Some("low") => false, Some("high") => true,
            _ => default,
        }
    };
    let value_label_position = label_position(value_axis, value_position, horizontal);
    let category_label_position = label_position(category_axis, category_position, !horizontal);
    let increment = value_axis
        .and_then(|a| number(a, "majorUnit"))
        .filter(|n| *n > 0.)
        .unwrap_or(step);
    if !plots[..index].iter().any(|p| same_axis(p.value_axis, value_axis))
        && let Some(outline) = grid::outline(out, value_axis, true, chart_style, theme, &format!("{id}-value-minor-grid"), [pw, ph], work)? {
        for v in grid::minor_values(value_axis.unwrap(), [if log && low <= 0. { 0.1 } else { low }, high, low, increment],
            log.then(|| scaling.and_then(|s| number(s, "logBase")).unwrap_or(10.)), work)? {
            grid::line(out, &outline, value.map(v), horizontal, [left, top, pw, ph], work)?;
        }
    }
    // Excel keeps the grid at a deleted or noFill crossing axis, but omits
    // a major gridline coinciding with a visible axis (including its arrows).
    let painted_axis = |axis: Option<&Element>| axis.is_some_and(|a| axis_visible(a)
        && child(a, "spPr").and_then(|p| main_child(p, "ln"))
            .is_none_or(|line| main_child(line, "noFill").is_none()));
    let value_grid = !plots[..index].iter().any(|p| same_axis(p.value_axis, value_axis))
        && value_axis.map_or(index == 0, |a| child(a, "majorGridlines").is_some());
    if draw_value || value_grid {
        let grid_outline = if value_grid {
            grid::outline(out, value_axis, false, chart_style, theme,
                &format!("{id}-major-grid"), [pw, ph], work)?
                .unwrap_or_else(|| r#"stroke="var(--chart-line)""#.into())
        } else { String::new() };
        let count = ((if log { high.log10().floor() - low.max(0.1).log10().ceil() }
            else { (high - low) / increment + 0.00001 }).floor().max(-1.) + 1.) as usize;
        pay(work, count.checked_mul(grid_outline.len().saturating_add(32)).ok_or(LIMIT)?)?;
        for i in 0..count {
            let v = if log {
                10_f64.powf((low.max(0.1).log10()).ceil() + i as f64)
            } else {
                low + i as f64 * increment
            };
            if v > high + increment * 0.00001 {
                break;
            }
            let p = value.map(v);
            if !p.is_finite() {
                continue;
            }
            let text = if let Some(format) = value_format {
                labels::formatted(v, format, date1904, work)?
            } else {
                tick(v, percent)
            };
            let grid = value_grid && (!painted_axis(category_axis)
                || (p - category_position).abs() > 0.000001);
            if horizontal {
                if grid {
                    write!(
                        out,
                        r#"<path d="M{p:.3} {top:.3}v{ph:.3}" fill="none" {grid_outline}/>"#
                    )
                    .unwrap();
                }
                if draw_value && value_labels { axis_label(
                    out,
                    p,
                    if label_high(value_axis, value_high) {
                        value_label_position - 8.
                    } else {
                        value_label_position + 19.
                    },
                    &text,
                    "middle",
                    value_axis, &value_style, theme, id, work)?; }
            } else {
                if grid {
                    write!(
                        out,
                        r#"<path d="M{left:.3} {p:.3}h{pw:.3}" fill="none" {grid_outline}/>"#
                    )
                    .unwrap();
                }
                let right = label_high(value_axis, value_high);
                if draw_value && value_labels { axis_label(
                    out,
                    if right { value_label_position + 8. } else { value_label_position - 8. },
                    p + 4.,
                    &text,
                    if right { "start" } else { "end" },
                    value_axis, &value_style, theme, id, work)?; }
            }
        }
    }
    let max_labels = ((if horizontal { ph / 20. } else { pw / 55. }).floor() as usize).max(1);
    if !plots[..index].iter().any(|p| same_axis(p.category_axis, category_axis)) {
        for minor in [false, true] {
            let Some(outline) = grid::outline(out, category_axis, minor, chart_style, theme,
                &format!("{id}-category-{}-grid", if minor { "minor" } else { "major" }), [pw, ph], work)? else { continue; };
            let positions = if numeric_category {
                let first = xmin;
                if minor { grid::minor_values(category_axis.unwrap(), [xmin, xmax, first, xstep], None, work)? }
                else {
                    let n = (((xmax - first) / xstep + 0.00001).floor().max(-1.) + 1.) as usize;
                    pay(work, n.checked_mul(32).ok_or(LIMIT)?)?;
                    (0..n).map(|i| first + i as f64 * xstep).collect()
                }
            } else {
                // Gridlines use every category boundary; tick/label skipping is independent.
                let between = value_axis.and_then(|a| val(a, "crossBetween")) != Some("midCat");
                let n = count + usize::from(between) - usize::from(minor);
                let offset = if between { 0.5 } else { 1. } + if minor { 0.5 } else { 0. };
                pay(work, n.checked_mul(32).ok_or(LIMIT)?)?;
                (0..n).map(|i| i as f64 + offset).collect()
            };
            for p in positions {
                let p = categories.map(p);
                if minor || !painted_axis(value_axis) || (p - value_position).abs() > 0.000001 {
                    grid::line(out, &outline, p, !horizontal, [left, top, pw, ph], work)?;
                }
            }
        }
    }
    let category_top = label_high(category_axis, category_high);
    let category_right = label_high(category_axis, category_high);
    if draw_category && category_labels {
        if numeric_category {
            let stride = if category_axis.and_then(|a| number(a, "majorUnit")).is_some_and(|n| n > 0.) {
                (((xmax - xmin) / xstep / max_labels as f64).ceil()).max(1.)
            } else { 1. };
            let first = xmin;
            let count = (((xmax - first) / (xstep * stride) + 0.00001).floor().max(-1.) + 1.) as usize;
            pay(work, count.checked_mul(32).ok_or(LIMIT)?)?;
            for i in 0..count {
                let v = first + i as f64 * xstep * stride;
                if v > xmax + xstep * 0.00001 {
                    break;
                }
                let text = if let Some(format) = category_format {
                    labels::formatted(v, format, date1904, work)?
                } else {
                    tick(v, false)
                };
                axis_label(
                    out,
                    categories.map(v),
                    if category_top {
                        category_label_position - 8.
                    } else {
                        category_label_position + 19.
                    },
                    &text,
                    "middle",
                    category_axis, &category_style, theme, id, work)?;
            }
        } else {
            pay(work, count.checked_mul(128).ok_or(LIMIT)?)?;
            let mut entries = Vec::with_capacity(count);
            for i in 0..count {
                let fallback = (i + 1).to_string();
                let name = plots
                    .iter()
                    .filter(shared_category)
                    .flat_map(|p| &p.series)
                    .find_map(|s| s.categories.get(i).and_then(|s| s.as_deref()))
                    .unwrap_or(&fallback);
                let p = categories.map(i as f64 + 1.);
                let name = name.chars().take(20).collect::<String>();
                pay(work, name.len().saturating_mul(16))?;
                let (size, font) = (&category_style.size, category_style.font);
                let extent = if horizontal {
                    f64::from(font.ascent() - font.descent()) * size / f64::from(font.units_per_em())
                } else { shape::text::width(&name, *size, font) };
                entries.push((p, name, extent));
            }
            let skip = if let Some(skip) = category_axis.and_then(|a| val(a, "tickLblSkip"))
                .and_then(|n| n.parse::<usize>().ok()).filter(|&n| n > 0) {
                skip
            } else {
                // Increase the interval only when the rendered label boxes overlap.
                let mut chosen = entries.len().max(1);
                for skip in 1..entries.len() {
                    let mut previous: Option<(f64, f64)> = None;
                    let mut overlaps = false;
                    for (p, _, extent) in entries.iter().step_by(skip) {
                        pay(work, 16)?;
                        if previous.is_some_and(|(last, width)| (p - last).abs() < (width + extent) / 2. + 4.) {
                            overlaps = true;
                            break;
                        }
                        previous = Some((*p, *extent));
                    }
                    if !overlaps { chosen = skip; break; }
                }
                chosen
            };
            for (p, name, _) in entries.into_iter().step_by(skip) {
                if horizontal {
                    axis_label(
                        out,
                        if category_right {
                            category_label_position + 8.
                        } else {
                            category_label_position - 8.
                        },
                        p + 4.,
                        &name,
                        if category_right { "start" } else { "end" },
                        category_axis, &category_style, theme, id, work)?;
                } else {
                    axis_label(
                        out,
                        p,
                        if category_top {
                            category_label_position - 8.
                        } else {
                            category_label_position + 19.
                        },
                        &name,
                        "middle",
                        category_axis, &category_style, theme, id, work)?;
                }
            }
        }
    }
    for (si, s) in series.iter().enumerate() {
        let labels = Labels::new(group, s, work)?;
        write!(
            out,
            r#"<g data-series="{}" clip-path="url(#{id})">"#,
            s.index
        )
        .unwrap();
        let mut ys = Vec::with_capacity(s.values.len());
        let mut bases = Vec::with_capacity(s.values.len());
        for (i, &n) in s.values.iter().enumerate() {
            let n = if n.is_nan() && val(chart, "dispBlanksAs") == Some("zero") {
                0.
            } else {
                n
            };
            let n = if percent {
                n / totals[i].max(f64::MIN_POSITIVE)
            } else {
                n
            };
            let accumulator = if n >= 0. {
                &mut positive[i]
            } else {
                &mut negative[i]
            };
            bases.push(if stacked { *accumulator } else { 0. });
            ys.push(if stacked { n + *accumulator } else { n });
            if n.is_finite() {
                *accumulator += n;
            }
        }
        if matches!(kind, "bar" | "column") {
            let spacing = if horizontal { ph } else { pw } / count as f64;
            let gap = number(group, "gapWidth").unwrap_or(150.).clamp(0., 500.) / 100.;
            let overlap = number(group, "overlap")
                .unwrap_or(if stacked { 100. } else { 0. })
                .clamp(-100., 100.)
                / 100.;
            let slots = series.len() as f64 - (series.len() - 1) as f64 * overlap;
            let bar = spacing / (slots + gap);
            for (i, &n) in ys.iter().enumerate() {
                pay(work, 64)?;
                if !n.is_finite() {
                    continue;
                }
                let p = value.map(n);
                let zero = if stacked {
                    value.map(bases[i])
                } else {
                    baseline
                };
                if !p.is_finite() || p.abs() == f64::MAX || !zero.is_finite() {
                    continue;
                }
                let cat = categories.map(i as f64 + 1.) - slots * bar / 2.
                    + si as f64 * bar * (1. - overlap);
                let (x, y, w, h) = if horizontal {
                    (p.min(zero), cat, (p - zero).abs(), bar)
                } else {
                    (cat, p.min(zero), bar, (p - zero).abs())
                };
                let paint = s.point_color(i, colors, &s.color);
                write!(out,r#"<rect x="{x:.3}" y="{y:.3}" width="{w:.3}" height="{h:.3}" fill="{}"><title>{}: {}</title></rect>"#,paint,escape(&s.name),s.values[i]).unwrap();
                labels.render(
                    data_labels,
                    s,
                    i,
                    Position::Bar {
                        horizontal,
                        category: cat + bar / 2.,
                        end: p,
                        base: zero,
                        stacked,
                    },
                    colors,
                    theme,
                    font_scheme,
                    text_defaults,
                    &paint,
                    date1904,
                    canvas,
                    work,
                )?;
            }
        } else {
            let request = SeriesRequest {
                count: s.values.len(),
                x: if scatter { Some(&s.x) } else { None },
                y: Some(&ys),
                x_map: categories,
                y_map: value,
                interpolation: Interpolation::Linear,
                skip_invalid: val(chart, "dispBlanksAs") == Some("span"),
            };
            let glow = child(s.node, "spPr").and_then(|p| main_child(p, "effectLst"))
                .and_then(|e| main_child(e, "glow"));
            if glow.is_some() && kind != "area" { pay(work, request.count.checked_mul(64).ok_or(LIMIT)?)?; }
            let mut glow_path = document_ast_rust::vector::Path::default();
            let mut path = String::new();
            let mut lower: Vec<[f64; 2]> = Vec::new();
            let close = |path: &mut String, lower: &mut Vec<[f64; 2]>| {
                if kind == "area" && !lower.is_empty() {
                    for [x, y] in lower.drain(..).rev() {
                        write!(path, "L{x:.3} {y:.3}").unwrap();
                    }
                    path.push('Z');
                }
            };
            let line_width = s.line.as_ref().filter(|line| data_labels.collect_marks && line.paint != "none" && line.paint != "rgba(0,0,0,0)"
                && (kind != "scatter" || val(group, "scatterStyle") != Some("marker")))
                .map_or(0., |line| line.geometry.width * 4. / 3.);
            let mut previous = None;
            if line_width > 0. { pay(work, request.count.checked_mul(64).ok_or(LIMIT)?)?; }
            let mut segments = Vec::new();
            for command in chart::cartesian_series_path(&request, work) {
                let (command, [x, y]) = match command? {
                    PathCommand::Move(point) => {
                        close(&mut path, &mut lower);
                        ('M', point)
                    }
                    PathCommand::Line(point) => ('L', point),
                };
                if command == 'L' && line_width > 0. && let Some(before) = previous {
                    segments.push((before, [x,y]));
                }
                previous = Some([x,y]);
                write!(path, "{command}{x:.3} {y:.3}").unwrap();
                if glow.is_some() && kind != "area" {
                    use document_ast_rust::vector::PathSegment;
                    glow_path.segments.push(if command == 'M' { PathSegment::MoveTo([x * 0.75, y * 0.75]) }
                        else { PathSegment::LineTo([x * 0.75, y * 0.75]) });
                }
                if kind == "area" {
                    let index = (categories.inverse(x).round() as usize).saturating_sub(1);
                    let y = if stacked {
                        value.map(bases.get(index).copied().unwrap_or(0.).max(if log {
                            low.max(0.1)
                        } else {
                            f64::NEG_INFINITY
                        }))
                    } else {
                        baseline
                    };
                    lower.push([x, y]);
                }
            }
            close(&mut path, &mut lower);
            for (a,b) in segments { data_labels.line(a,b,line_width,[left,top,pw,ph],work)?; }
            if let Some(line) = &s.line {
                if kind != "scatter" || val(group, "scatterStyle") != Some("marker") {
                    out.push_str(&line.defs);
                    if let Some(glow) = glow {
                        let outline = office_package_rust::geometry::stroke_outline(&glow_path, &line.geometry, work)?;
                        out.push_str(&shape::chart_glow(glow, &[(&outline, &line.paint)], theme,
                            &format!("{id}-series-{}-glow", s.index), work)?);
                    }
                    write!(out, r#"<path d="{path}" fill="none" {}/>"#, line.attributes).unwrap();
                }
            } else {
                let line = child(s.node, "spPr").and_then(|p| main_child(p, "ln"));
                let stroke = color(line, colors, &s.color);
                let stroke_width = line
                    .and_then(|p| attribute(p, "w"))
                    .and_then(|v| v.parse::<f64>().ok())
                    .filter(|n| n.is_finite() && *n >= 0.)
                    .map(|n| n / 9525.)
                    .unwrap_or(2.);
                write!(out, r#"<path d="{path}" fill="{}" stroke="{stroke}" stroke-width="{stroke_width:.3}"/>"#, s.color).unwrap();
            }
            let marker = child(s.node, "marker");
            let symbol = marker.and_then(|m| val(m, "symbol")).unwrap_or(if scatter {
                "circle"
            } else if matches!(val(group, "marker"), Some("1" | "true")) {
                "auto"
            } else {
                "none"
            });
            if symbol != "none" || !s.points.is_empty() {
                for (i, n) in ys.iter().enumerate() {
                    let x = categories.map(if scatter {
                        s.x.get(i).copied().unwrap_or(f64::NAN)
                    } else {
                        i as f64 + 1.
                    });
                    let y = value.map(*n);
                    if !x.is_finite()
                        || !y.is_finite()
                        || x.abs() == f64::MAX
                        || y.abs() == f64::MAX
                    {
                        continue;
                    }
                    let mark = draw_marker(out, s, Some(i), symbol, [x, y], colors, theme,
                        &format!("{id}-series-{}-marker-{i}-glow", s.index), work)?;
                    if data_labels.collect_marks && let Some(mark) = mark {
                        pay(work, 128)?;
                        data_labels.marks.push(mark);
                    }
                }
            }
            for (i, n) in ys.iter().enumerate() {
                let x = categories.map(if scatter {
                    s.x.get(i).copied().unwrap_or(f64::NAN)
                } else {
                    i as f64 + 1.
                });
                let y = value.map(*n);
                if x.is_finite() && y.is_finite() && x.abs() != f64::MAX && y.abs() != f64::MAX {
                    labels.render(
                        data_labels,
                        s,
                        i,
                        Position::Point {
                            x,
                            y,
                            plot: [left, top, pw, ph],
                            area_base: (kind == "area").then(|| {
                                if stacked {
                                    value.map(bases[i])
                                } else {
                                    baseline
                                }
                            }),
                        },
                        colors,
                        theme,
                        font_scheme,
                        text_defaults,
                        &s.color,
                        date1904,
                        canvas,
                        work,
                    )?;
                }
            }
            // Values are also exposed when a line has no visible markers.
            write!(
                out,
                "<title>{}: {}</title>",
                escape(&s.name),
                escape(
                    &s.values
                        .iter()
                        .filter(|v| v.is_finite())
                        .map(|v| tick(*v, false))
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            )
            .unwrap();
        }
        out.push_str("</g>");
    }
    Ok(())
}
