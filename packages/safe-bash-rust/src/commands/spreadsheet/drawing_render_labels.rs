//! DrawingML label inheritance and presentation. Original compatibility cases:
//! XlsxWriter chart_data_labels01–54 (see the fixture README and retained license).
use super::*;
use crate::commands::spreadsheet::number_format;
use crate::commands::spreadsheet::drawing_package::render::shape::text::{family, fallback};

#[path = "drawing_render_label_layout.rs"]
mod layout;
pub(super) use layout::Layout;

type Properties<'a> = BTreeMap<&'a str, &'a Element>;

pub(super) struct TextStyle<'a> {
    pub size: f64,
    pub attributes: String,
    pub font: &'static terminal_png_rust::font::Font<'static>,
    mask: String,
    underline: &'static str,
    strike: u8,
    paint: String,
    opacity: f64,
    effects: Option<&'a Element>,
}

impl TextStyle<'_> {
    pub(super) fn label(&self, out: &mut String, x: f64, y: f64, value: &str,
        anchor: &str, rotation: f64, theme: &[Node], id: &str, work: &mut usize,
    ) -> Result<(), String> {
        let start = out.len();
        label(out, x, y, value, anchor, 11, Some(&self.attributes));
        if value.is_empty() || self.effects.is_none() && matches!(self.underline, "none" | "sng") && self.strike != 2 { return Ok(()); }
        let width = shape::text::width(value, self.size, self.font);
        let left = x - match anchor { "end" => width, "middle" => width / 2., _ => 0. };
        self.decorations(out, value, [left, y, width], work)?;
        if self.effects.is_none() { return Ok(()); }
        let ascent = f64::from(self.font.ascent()) * self.size / f64::from(self.font.units_per_em());
        let descent = f64::from(self.font.descent()) * self.size / f64::from(self.font.units_per_em());
        self.decorate(out, start, [left, y-ascent, width, ascent-descent], rotation, theme, id, work)
    }

    fn decorations(&self, out: &mut String, value: &str, bounds: [f64; 3], work: &mut usize) -> Result<(), String> {
        shape::text::Decoration { underline: self.underline, strike: self.strike, size: self.size,
            font: self.font, paint: &self.paint, opacity: self.opacity }
            .draw(shape::text::advances(value, self.size, self.font).map(|(c, width)| (c.is_whitespace(), width)),
                bounds, out, work)
    }

    fn decorate(&self, out: &mut String, start: usize, bounds: [f64; 4], rotation: f64,
        theme: &[Node], id: &str, work: &mut usize,
    ) -> Result<(), String> {
        let Some(effects) = self.effects.filter(|_| self.opacity > 0.) else { return Ok(()); };
        let mut layers = String::new();
        for kind in ["outerShdw", "glow"] {
            let Some(effect) = main_child(effects, kind) else { continue };
            let number = |key, default| -> Result<f64, String> {
                let n = attribute(effect, key).map_or(Ok(default), |s| s.parse::<f64>())
                    .map_err(|_| "Invalid chart text effect number")?;
                if !n.is_finite() { return Err("Invalid chart text effect number".into()); }
                Ok(n)
            };
            // Excel text effects grow nonlinearly with font size. Controlled
            // 9/18/36/72pt PDF shadow offsets match this scale to bitmap
            // precision; authored EMU lengths still scale independently.
            let scale = (self.size / 100.).powf(0.7);
            let radius = number(if kind == "glow" { "rad" } else { "blurRad" }, 0.)? / 9525. * scale;
            if radius < 0. { return Err("Invalid chart text effect radius".into()); }
            if kind == "glow" && radius == 0. { continue; }
            let (color, alpha) = shape::color(effect, theme, None)?;
            if alpha == 0. { continue; }
            let mut matrix = [1., 0., 0., 1., 0., 0.];
            if kind == "outerShdw" {
                let distance = number("dist", 0.)? / 9525. * scale;
                if distance < 0. { return Err("Invalid chart text shadow distance".into()); }
                let angle = (number("dir", 0.)? / 60000.).to_radians();
                let (sx, sy) = (number("sx", 100000.)? / 100000., number("sy", 100000.)? / 100000.);
                let (kx, ky) = (number("kx", 0.)? / 60000., number("ky", 0.)? / 60000.);
                if kx.abs() >= 90. || ky.abs() >= 90. { return Err("Invalid chart text shadow skew".into()); }
                let (mut a, mut b, mut c, mut d) = (sx, ky.to_radians().tan()*sx, kx.to_radians().tan()*sy, sy);
                let (mut dx, mut dy) = (distance*angle.cos(), distance*angle.sin());
                if matches!(attribute(effect, "rotWithShape"), Some("0" | "false")) {
                    // Keep the effect's direction and transform in page coordinates.
                    let (s, r) = rotation.to_radians().sin_cos();
                    (a, b, c, d) = (r*r*a+r*s*(b+c)+s*s*d,
                        r*r*b+r*s*(d-a)-s*s*c, r*r*c+r*s*(d-a)-s*s*b,
                        s*s*a-r*s*(b+c)+r*r*d);
                    (dx, dy) = (r*dx+s*dy, -s*dx+r*dy);
                }
                let (ax, ay) = match attribute(effect, "algn").unwrap_or("b") {
                    "tl" => (0.,0.), "t" => (0.5,0.), "tr" => (1.,0.),
                    "l" => (0.,0.5), "ctr" => (0.5,0.5), "r" => (1.,0.5),
                    "bl" => (0.,1.), "b" => (0.5,1.), "br" => (1.,1.),
                    _ => return Err("Invalid chart text shadow alignment".into()),
                };
                let (x,y) = (bounds[0]+ax*bounds[2], bounds[1]+ay*bounds[3]);
                matrix = [a,b,c,d,x-a*x-c*y+dx,y-b*x-d*y+dy];
            }
            let [a,b,c,d,e,f] = matrix;
            let mut extent = [f64::INFINITY,f64::INFINITY,f64::NEG_INFINITY,f64::NEG_INFINITY];
            for x in [bounds[0], bounds[0]+bounds[2]] {
                for y in [bounds[1], bounds[1]+bounds[3]] {
                    let (x,y) = (a*x+c*y+e,b*x+d*y+f);
                    extent[0]=extent[0].min(x);extent[1]=extent[1].min(y);
                    extent[2]=extent[2].max(x);extent[3]=extent[3].max(y);
                }
            }
            // Include blur tails and font overhang beyond the measured advance.
            let pad = radius*2. + self.size;
            let (x,y,width,height) = (extent[0]-pad,extent[1]-pad,
                extent[2]-extent[0]+2.*pad,extent[3]-extent[1]+2.*pad);
            let pixels = width*height*4.;
            if !pixels.is_finite() || pixels > 16_000_000. || width <= 0. || height <= 0. {
                return Err("Chart text effect surface exceeds its limit".into());
            }
            pay(work, pixels.ceil() as usize)?;
            pay(work, (out.len()-start).saturating_mul(3).saturating_add(id.len()*2+2048))?;
            // These attributes are generated above, so replacement affects only
            // this label's paint. Opacity applies once to the combined contour.
            let mask = out[start..].replace(&self.attributes, &self.mask)
                .replace(&format!(r#"stroke="{}" stroke-opacity="{:.6}""#, self.paint, self.opacity),
                    r#"stroke="black" stroke-opacity="1""#);
            let sigma = if kind == "glow" { radius/6. } else { radius/3. };
            let stroke = if kind == "glow" { format!(r#" stroke="black" stroke-width="{radius:.6}" stroke-linejoin="round" stroke-linecap="round""#) } else { String::new() };
            let filter = format!("{id}-text-{kind}-{start}");
            write!(layers,r#"<defs><filter id="{filter}" filterUnits="userSpaceOnUse" x="{x:.6}" y="{y:.6}" width="{width:.6}" height="{height:.6}" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="{sigma:.6}" result="blur"/><feFlood flood-color="{color}" flood-opacity="{alpha:.6}"/><feComposite in2="blur" operator="in"/></filter></defs><g data-text-effect="{kind}" aria-hidden="true" filter="url(#{filter})"><g transform="matrix({a:.9} {b:.9} {c:.9} {d:.9} {e:.9} {f:.9})" opacity="{:.6}"{stroke}>{mask}</g></g>"#,self.opacity).unwrap();
        }
        if !layers.is_empty() {
            let original = out.split_off(start);
            out.push_str(&layers);out.push_str(&original);
        }
        Ok(())
    }
}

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
                    | "layout"
                    | "extLst"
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

// DrawingML text properties inherit independently, including explicit false bold/italic.
pub(super) fn text_style<'a>(
    sources: impl IntoIterator<Item = Option<&'a Element>>,
    (chart_style, global): (u32, Option<&'a Element>),
    colors: &[String],
    theme: &[Node],
    font_scheme: Option<&Element>,
    work: &mut usize,
) -> Result<TextStyle<'a>, String> {
    let mut fonts = Vec::new();
    for source in sources.into_iter().chain([global]).flatten() {
        for e in walk(&source.children) {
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
        .unwrap_or(1000. / 75.)
        .clamp(1., 400.);
    let name = fonts.iter()
        .find_map(|e| main_child(e, "latin").and_then(|e| attribute(e, "typeface")))
        .unwrap_or("+mn-lt");
    let font = family(name, font_scheme);
    let bold = matches!(font_attr("b"), Some("1" | "true"));
    let italic = matches!(font_attr("i"), Some("1" | "true"));
    let metrics = shape::text::font(font.unwrap_or("Arial"), bold, italic);
    let font = if let Some(font) = font {
        pay(work, font.len().saturating_mul(8).saturating_add(64))?;
        // A workbook typeface is one literal CSS family, including commas.
        let mut css = String::from("\"");
        for c in font.chars() {
            match c {
                '\\' | '"' => { css.push('\\'); css.push(c); }
                c if c.is_control() => { write!(css, "\\{:x} ", c as u32).unwrap(); }
                c => css.push(c),
            }
        }
        write!(css, "\",{}", fallback(font)).unwrap();
        css
    } else {
        fallback("").into()
    };
    let (ink, ink_opacity) = fonts
        .iter()
        .find(|e| main_child(e, "solidFill").is_some() || main_child(e, "noFill").is_some())
        .map(|e| {
            if main_child(e, "noFill").is_some() { return ("none".into(), 1.); }
            shape::color(main_child(e, "solidFill").unwrap(), theme, None)
                // Retain the chart palette fallback for missing theme entries.
                .unwrap_or_else(|_| (color(Some(e), colors, "var(--chart-ink)"), 1.))
        })
        .unwrap_or_else(|| {
            let light = chart_style >= 41;
            walk(theme).find(|e| e.namespace == MAIN && local(e) == "clrScheme")
                .and_then(|e| main_child(e, if light { "lt1" } else { "dk1" }))
                .and_then(|e| shape::color(e, theme, None).ok())
                .unwrap_or_else(|| (if light { "#FFFFFF" } else { "#000000" }.into(), 1.))
        });
    let underline = shape::text::underline(font_attr("u").unwrap_or("none"));
    let strike = match font_attr("strike") { Some("dblStrike") => 2, Some("sngStrike") => 1, _ => 0 };
    let decoration = match (underline == "sng", strike == 1) {
        (true, true) => "underline line-through", (true, false) => "underline", (false, true) => "line-through", _ => "none",
    };
    let decoration = if decoration == "none" { String::new() } else { format!(r#" text-decoration="{decoration}""#) };
    let opacity = if ink == "none" { 0. } else { ink_opacity };
    let ink_opacity = if ink_opacity < 1. {
        format!(r#" fill-opacity="{ink_opacity:.6}""#)
    } else { String::new() };
    let font = format!(r#"font-family="{}" font-size="{size:.3}" font-weight="{}" font-style="{}"{decoration}"#,
        escape(&font), if bold { "bold" } else { "normal" }, if italic { "italic" } else { "normal" });
    Ok(TextStyle {
        size, font: metrics, attributes: format!(r#"{font} fill="{ink}"{ink_opacity}"#),
        mask: format!(r#"{font} fill="black""#), opacity,
        underline, strike, paint: ink,
        effects: fonts.iter().find_map(|e| main_child(e, "effectLst")),
    })
}

struct RichLine {
    runs: Vec<(String, usize, f64)>,
    width: f64,
    ascent: f64,
    descent: f64,
}

struct RichText<'a> {
    styles: Vec<TextStyle<'a>>,
    lines: Vec<RichLine>,
}

fn wrap_rich(rich: &mut RichText<'_>, available: f64, work: &mut usize) -> Result<(), String> {
    let mut wrapped = Vec::new();
    for line in std::mem::take(&mut rich.lines) {
        if line.width <= available {
            wrapped.push(line);
            continue;
        }
        let length = line.runs.iter().map(|(value, _, _)| value.len()).sum::<usize>();
        pay(work, length.saturating_mul(32).saturating_add(line.runs.len().saturating_mul(32)))?;
        let mut value = String::with_capacity(length);
        let mut spans = Vec::new();
        for (text, style, _) in &line.runs {
            let start = value.len();
            value.push_str(text);
            spans.push((start, value.len(), *style));
        }
        let measure = |start: usize, end: usize, work: &mut usize| -> Result<f64, String> {
            let mut width = 0.;
            for &(left, right, style) in &spans {
                pay(work, 1)?;
                let (left, right) = (left.max(start), right.min(end));
                if left < right {
                    pay(work, right - left)?;
                    let style = &rich.styles[style];
                    width += shape::text::width(&value[left..right], style.size, style.font);
                }
            }
            Ok(width)
        };
        let mut ranges = Vec::new();
        let (mut start, mut boundary) = (0, None);
        for (i, c) in value.char_indices() {
            let end = i + c.len_utf8();
            while i > start && measure(start, end, work)? > available {
                let cut = boundary.filter(|&b| b > start).unwrap_or(i);
                ranges.push((start, cut));
                start = cut;
                boundary = None;
            }
            if !ranges.is_empty() && start == i && c.is_whitespace() { start = end; continue; }
            if c.is_whitespace() || c == '-' { boundary = Some(end); }
        }
        ranges.push((start, value.len()));
        for (start, end) in ranges {
            let end = start + value[start..end].trim_end().len();
            pay(work, 128)?;
            let mut output = RichLine { runs: Vec::new(), width: 0., ascent: 0., descent: 0. };
            for &(left, right, index) in &spans {
                pay(work, 1)?;
                let (left, right) = (left.max(start), right.min(end));
                if left >= right { continue; }
                let style = &rich.styles[index];
                pay(work, (right - left).saturating_mul(2).saturating_add(128))?;
                let text = &value[left..right];
                let width = shape::text::width(text, style.size, style.font);
                output.width += width;
                output.ascent = output.ascent.max(f64::from(style.font.ascent()) * style.size / f64::from(style.font.units_per_em()));
                output.descent = output.descent.max(-f64::from(style.font.descent()) * style.size / f64::from(style.font.units_per_em()));
                output.runs.push((text.to_owned(), index, width));
            }
            if output.runs.is_empty() { output.ascent = line.ascent; output.descent = line.descent; }
            wrapped.push(output);
        }
    }
    rich.lines = wrapped;
    Ok(())
}

fn rich_text<'a>(
    rich: &'a Element,
    inherited: [Option<&'a Element>; 2],
    defaults: (u32, Option<&'a Element>),
    colors: &[String],
    theme: &[Node],
    font_scheme: Option<&Element>,
    work: &mut usize,
) -> Result<RichText<'a>, String> {
    let mut result = RichText { styles: Vec::new(), lines: Vec::new() };
    let list = main_child(rich, "lstStyle");
    for node in &rich.children {
        pay(work, 1)?;
        let Node::Element(p) = node else { continue };
        if p.namespace != MAIN || local(p) != "p" { continue; }
        let properties = main_child(p, "pPr");
        let level = properties.and_then(|e| attribute(e, "lvl")).unwrap_or("0")
            .parse::<usize>().ok().filter(|n| *n <= 8).ok_or("Invalid chart text level")?;
        let level_name = format!("lvl{}pPr", level + 1);
        let sources = [properties, list.and_then(|e| main_child(e, &level_name)),
            list.and_then(|e| main_child(e, "defPPr")), inherited[0], inherited[1]];
        let style = text_style(sources, defaults, colors, theme, font_scheme, work)?;
        let (size, font) = (style.size, style.font);
        let ascent = f64::from(font.ascent()) * size / f64::from(font.units_per_em());
        let descent = -f64::from(font.descent()) * size / f64::from(font.units_per_em());
        let new_line = || RichLine { runs: Vec::new(), width: 0., ascent, descent };
        pay(work, 128)?;
        result.lines.push(new_line());
        for node in &p.children {
            pay(work, 1)?;
            let Node::Element(run) = node else { continue };
            if run.namespace != MAIN { continue; }
            if local(run) == "br" {
                pay(work, 128)?;
                result.lines.push(new_line());
                continue;
            }
            if !matches!(local(run), "r" | "fld") { continue; }
            let style = text_style([Some(run)].into_iter().chain(sources), defaults,
                colors, theme, font_scheme, work)?;
            let run_ascent = f64::from(style.font.ascent()) * style.size / f64::from(style.font.units_per_em());
            let run_descent = -f64::from(style.font.descent()) * style.size / f64::from(style.font.units_per_em());
            pay(work, 128)?;
            let index = result.styles.len();
            result.styles.push(style);
            for node in &run.children {
                pay(work, 1)?;
                let Node::Element(t) = node else { continue };
                if t.namespace != MAIN || local(t) != "t" { continue; }
                // XML has already decoded entities; charge before copying text.
                for node in &t.children {
                    let value = match node { Node::Text(s, _) | Node::Cdata(s) => s, _ => continue };
                    pay(work, value.len().saturating_mul(24))?;
                    for (i, value) in value.split('\n').enumerate() {
                        if i > 0 {
                            pay(work, 128)?;
                            result.lines.push(new_line());
                        }
                        let line = result.lines.last_mut().unwrap();
                        if value.is_empty() { continue; }
                        // Paragraph defaults determine empty-line height only.
                        if line.runs.is_empty() {
                            line.ascent = run_ascent;
                            line.descent = run_descent;
                        } else {
                            line.ascent = line.ascent.max(run_ascent);
                            line.descent = line.descent.max(run_descent);
                        }
                        pay(work, 128)?;
                        let width = shape::text::width(value, result.styles[index].size, result.styles[index].font);
                        line.width += width;
                        line.runs.push((value.to_owned(), index, width));
                    }
                }
            }
        }
    }
    Ok(result)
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
        layout: &mut Layout,
        series: &Series<'_>,
        index: usize,
        position: Position,
        colors: &[String],
        theme: &[Node],
        font_scheme: Option<&Element>,
        text_defaults: (u32, Option<&Element>),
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

        let mut rich = tx.and_then(|e| children(e, "rich").next()).map(|e| rich_text(e,
            [point.and_then(|p| p.get("txPr")).copied(), self.base.get("txPr").copied()],
            text_defaults, colors, theme, font_scheme, work)).transpose()?;
        let style = text_style([
            tx,
            point.and_then(|p| p.get("txPr")).copied(),
            self.base.get("txPr").copied(),
        ], text_defaults, colors, theme, font_scheme, work)?;
        let size = style.size;
        let text_style = &style.attributes;
        let body = property("txPr").and_then(|e| main_child(e, "bodyPr"));
        let rotation = body
            .and_then(|e| attribute(e, "rot"))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite())
            .map(|n| n / 60000.)
            .unwrap_or(0.)
            .clamp(-360., 360.);
        let manual = point.and_then(|p| p.get("layout")).and_then(|e| children(e, "manualLayout").next());
        // Office 2013 stores label dimensions separately from its position.
        // LibreOffice PieChart::createDataLabel uses this chart-relative width
        // as the maximum text frame width (tdf#146756).
        let dimensions = point.and_then(|p| p.get("extLst")).and_then(|ext| {
            children(ext, "ext").flat_map(|e| &e.children).find_map(|node| {
                let Node::Element(e) = node else { return None };
                (e.namespace == "http://schemas.microsoft.com/office/drawing/2012/chart" && local(e) == "layout")
                    .then(|| children(e, "manualLayout").next()).flatten()
            })
        });
        let width_limit = dimensions.into_iter().chain(manual).find_map(|layout| {
            if !matches!(val(layout, "wMode"), None | Some("factor")) { return None; }
            number(layout, "w").map(|width| width * canvas[0])
                .filter(|width| width.is_finite() && *width > 0.)
        });
        let wrapping = tx.and_then(|e| children(e, "rich").next()).and_then(|e| main_child(e, "bodyPr"))
            .and_then(|e| attribute(e, "wrap")).or_else(|| body.and_then(|e| attribute(e, "wrap"))) != Some("none");
        let lines = if let Some(width) = width_limit.filter(|_| wrapping) {
            let available = (width - 8.).max(0.);
            if let Some(rich) = &mut rich {
                wrap_rich(rich, available, work)?;
                text_value.split('\n').collect()
            } else { legend_lines(&text_value, available, size, style.font, work)? }
        } else { text_value.split('\n').collect() };
        let key_width = if key { size + 4. } else { 0. };
        let width = lines.iter().map(|s| shape::text::width(s, size, style.font)).fold(0., f64::max)
            + key_width
            + 8.;
        let height = lines.len() as f64 * size * 1.2 + 4.;
        let (width, height) = rich.as_ref().map_or((width, height), |rich| (
            rich.lines.iter().map(|line| line.width).fold(0., f64::max) + key_width + 8.,
            rich.lines.iter().map(|line| line.ascent + line.descent).sum::<f64>() + 4.,
        ));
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
                if matches!(requested, None | Some("bestFit"))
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
                    .unwrap_or_else(|| {
                        if w <= width && h <= height {
                            (left + (desired.0 - left).clamp(w / 2., width - w / 2.),
                             top + (desired.1 - top).clamp(h / 2., height - h / 2.), None)
                        } else { desired }
                    })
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
        // LibreOffice VDataSeries::getLabelPosition applies chart-relative
        // offsets after automatic placement/rotation. ISO 29500 xMode/yMode
        // "edge" instead positions the label's outer bounding edge directly.
        let coordinate = |axis, mode, extent, edge, automatic| {
            manual.and_then(|layout| {
                let offset = children(layout, axis).next().and_then(|e| attribute(e, "val"))
                    .and_then(|s| s.parse::<f64>().ok()).filter(|n| n.is_finite())? * extent;
                let coordinate: f64 = match children(layout, mode).next().and_then(|e| attribute(e, "val")) {
                    Some("edge") => offset - edge,
                    Some("factor") | None => automatic + offset,
                    _ => return None,
                };
                coordinate.is_finite().then_some(coordinate)
            })
        };
        let placed_x = coordinate("x", "xMode", canvas[0], bounds.x, x);
        let placed_y = coordinate("y", "yMode", canvas[1], bounds.y, y);
        let authored = placed_x.is_some() || placed_y.is_some();
        let (placed_x, placed_y) = (placed_x.unwrap_or(x), placed_y.unwrap_or(y));
        let (sin, cos) = rotation.to_radians().sin_cos();
        let closest = |sx: f64, sy: f64| {
            let (dx, dy) = (sx - placed_x, sy - placed_y);
            let lx = (dx * cos + dy * sin).clamp(-width / 2., width / 2.);
            let ly = (dy * cos - dx * sin).clamp(-height / 2., height / 2.);
            (placed_x + lx * cos - ly * sin, placed_y + lx * sin + ly * cos)
        };
        let mut leader = leader;
        if (placed_x != x || placed_y != y)
            && let Position::Pie { center: [cx, cy], radius, angle, .. } = position
        {
            let (near_x, near_y) = closest(cx, cy);
            leader = (enabled(property("showLeaderLines"))
                && (near_x - cx).hypot(near_y - cy) > radius)
                .then_some([cx + radius * angle.cos(), cy + radius * angle.sin()]);
        }
        let limits = match position {
            Position::Point { plot, .. } => plot,
            _ => [2., 2., (canvas[0] - 4.).max(0.), (canvas[1] - 4.).max(0.)],
        };
        let pie = if enabled(property("showLeaderLines"))
            && let Position::Pie { center: [cx, cy], radius, angle, .. } = position {
                Some(([cx, cy], radius, [cx + radius * angle.cos(), cy + radius * angle.sin()]))
            } else { None };
        layout.labels.push(layout::Placement {
            index, start: layout.svg.len(), origin: [placed_x, placed_y],
            rect: chart::OrientedRectangle { center: [0., 0.], width, height, angle: rotation.to_radians() },
            text_bounds: [-width / 2., -height / 2., width, height], rotation, limits,
            fixed: requested.is_some_and(|position| position != "bestFit") || authored,
            leader, pie,
        });
        let out = &mut layout.svg;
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
        if let Some(rich) = rich {
            let mut top = -height / 2. + 2.;
            for line in rich.lines {
                let mut x = key_width / 2. - line.width / 2.;
                let y = top + line.ascent;
                for (value, style, width) in line.runs {
                    let style = &rich.styles[style];
                    let attributes = &style.attributes;
                    let text_start = out.len();
                    write!(out, r#"<text {attributes} text-anchor="start" xml:space="preserve"><tspan x="{x:.3}" y="{y:.3}" textLength="{width:.3}" lengthAdjust="spacingAndGlyphs">{}</tspan></text>"#, escape(&value)).unwrap();
                    style.decorations(out, &value, [x, y, width], work)?;
                    let ascent = f64::from(style.font.ascent()) * style.size / f64::from(style.font.units_per_em());
                    let descent = f64::from(style.font.descent()) * style.size / f64::from(style.font.units_per_em());
                    style.decorate(out, text_start, [x, y-ascent, width, ascent-descent], rotation,
                        theme, &format!("label-{index}-{text_start}"), work)?;
                    x += width;
                }
                top += line.ascent + line.descent;
            }
            return Ok(());
        }
        let text_start = out.len();
        write!(out,r#"<text {text_style} text-anchor="middle" xml:space="preserve">"#).unwrap();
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
        out.push_str("</text>");
        for (i, line) in lines.iter().enumerate() {
            let width = shape::text::width(line, size, style.font);
            let y = (i as f64 - (lines.len() - 1) as f64 / 2.) * size * 1.2 + size * 0.35;
            style.decorations(out, line, [key_width / 2. - width / 2., y, width], work)?;
        }
        style.decorate(out, text_start, [key_width/2.-width/2., -height/2., width, height], rotation,
            theme, &format!("label-{index}-{text_start}"), work)?;
        Ok(())
    }
}
