//! Independent antialiased SVG/TrueType rasterization for terminal captures.
use crate::{
    blend::Blend,
    font::{Font, Outline, Point},
    xml::{self, Element, Node},
};
use std::collections::HashMap;
#[path = "gradient.rs"]
pub(crate) mod gradient;

pub struct Options<'a> {
    pub scale: f64,
    pub max_pixels: usize,
    pub max_operations: usize,
    pub fonts: &'a [Font<'a>],
}
impl Default for Options<'_> {
    fn default() -> Self {
        Self {
            scale: 1.0,
            max_pixels: 32 * 1024 * 1024,
            max_operations: 1_000_000_000,
            fonts: &[],
        }
    }
}
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// A glyph's ink rectangle, relative to its pen position on the baseline.
/// RGB is white; alpha contains antialiased coverage for caller-selected paint.
pub struct GlyphBitmap {
    pub image: Image,
    pub left: i32,
    pub top: i32,
}

pub fn rasterize_glyph(
    font: &Font<'_>,
    glyph: u16,
    size: f64,
) -> Result<GlyphBitmap, &'static str> {
    if !size.is_finite() || size <= 0.0 {
        return Err("glyph size must be positive and finite");
    }
    let scale = size / f64::from(font.units_per_em());
    let mut edges = glyph_edges(
        &font.outline(glyph)?,
        Matrix {
            a: scale,
            d: -scale,
            ..Matrix::identity()
        },
    );
    if edges.is_empty() {
        return Ok(GlyphBitmap {
            image: Image {
                width: 0,
                height: 0,
                rgba: Vec::new(),
            },
            left: 0,
            top: 0,
        });
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for &(a, b) in &edges {
        for (x, y) in [a, b] {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
    }
    let left = bounds[0].floor();
    let top = bounds[1].floor();
    let width = bounds[2].ceil() - left;
    let height = bounds[3].ceil() - top;
    if bounds
        .iter()
        .any(|v| !v.is_finite() || v.abs() > f64::from(i32::MAX))
        || width * height > 32.0 * 1024.0 * 1024.0
    {
        return Err("glyph dimensions exceed pixel budget");
    }
    for (a, b) in &mut edges {
        a.0 -= left;
        a.1 -= top;
        b.0 -= left;
        b.1 -= top;
    }
    let mut canvas = Canvas {
        fonts: &[],
        work: 1_000_000_000,
        definitions: HashMap::new(),
        clips: Vec::new(),
        pattern_depth: 0,
        pdf: None,
        image: Image {
            width: width as u32,
            height: height as u32,
            rgba: vec![0; width as usize * height as usize * 4],
        },
        glyphs: HashMap::new(),
        characters: 0,
        layer_pixels: 0,
        image_limit: 128 * 1024 * 1024,
    };
    canvas.fill(
        &edges,
        &Paint {
            fill: Some([255; 4]),
            ..Paint::default()
        },
    )?;
    Ok(GlyphBitmap {
        image: canvas.image,
        left: left as i32,
        top: top as i32,
    })
}
#[derive(Clone, Copy)]
pub(crate) struct Matrix {
    pub(crate) a: f64,
    pub(crate) b: f64,
    pub(crate) c: f64,
    pub(crate) d: f64,
    pub(crate) e: f64,
    pub(crate) f: f64,
}
impl Matrix {
    pub(crate) fn inverse(self) -> Result<Self, &'static str> {
        let det = self.a * self.d - self.b * self.c;
        if !det.is_finite() || det.abs() < f64::MIN_POSITIVE {
            return Err("singular SVG transform");
        }
        Ok(Self {
            a: self.d / det,
            b: -self.b / det,
            c: -self.c / det,
            d: self.a / det,
            e: (self.c * self.f - self.d * self.e) / det,
            f: (self.b * self.e - self.a * self.f) / det,
        })
    }
    fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }
    fn point(self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }
    fn then(self, n: Self) -> Self {
        Self {
            a: self.a * n.a + self.c * n.b,
            b: self.b * n.a + self.d * n.b,
            c: self.a * n.c + self.c * n.d,
            d: self.b * n.c + self.d * n.d,
            e: self.a * n.e + self.c * n.f + self.e,
            f: self.b * n.e + self.d * n.f + self.f,
        }
    }
}
#[derive(Clone)]
pub(crate) struct Paint {
    pub(crate) fill: Option<[u8; 4]>,
    fill_gradient: Option<String>,
    stroke: Option<[u8; 4]>,
    stroke_gradient: Option<String>,
    stroke_width: f64,
    non_scaling_stroke: bool,
    export_scale: f64,
    stroke_opacity: f64,
    dash: Vec<f64>,
    dash_offset: f64,
    linecap: String,
    linejoin: String,
    miterlimit: f64,
    clip: Option<String>,
    anchor: String,
    baseline: String,
    pub(crate) opacity: f64,
    pub(crate) blend: Blend,
    pub(crate) fill_opacity: f64,
    font_size: f64,
    font_family: String,
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    displayed: bool,
    visible: bool,
    color: [u8; 4],
    fill_current: bool,
    stroke_current: bool,
    viewport: [f64; 2],
    viewport_clips: Vec<[(f64, f64); 4]>,
    object_bounds: Option<[f64; 4]>,
    pub(crate) even_odd: bool,
    matrix: Matrix,
}
impl Default for Paint {
    fn default() -> Self {
        Self {
            fill: Some([0, 0, 0, 255]),
            fill_gradient: None,
            stroke: None,
            stroke_gradient: None,
            stroke_width: 1.0,
            non_scaling_stroke: false,
            export_scale: 1.0,
            stroke_opacity: 1.0,
            dash: Vec::new(),
            dash_offset: 0.0,
            linecap: "butt".into(),
            linejoin: "miter".into(),
            miterlimit: 4.0,
            clip: None,
            anchor: "start".into(),
            baseline: "alphabetic".into(),
            opacity: 1.0,
            blend: Blend::Normal,
            fill_opacity: 1.0,
            font_size: 16.0,
            font_family: String::new(),
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            displayed: true,
            visible: true,
            color: [0, 0, 0, 255],
            fill_current: false,
            stroke_current: false,
            viewport: [0.; 2],
            viewport_clips: Vec::new(),
            object_bounds: None,
            even_odd: false,
            matrix: Matrix {
                a: 4.0,
                d: 4.0,
                ..Matrix::identity()
            },
        }
    }
}
fn number(value: &str) -> Option<f64> {
    value
        .trim()
        .strip_suffix("px")
        .unwrap_or(value.trim())
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}
fn attribute(e: &Element, key: &str, default: f64) -> f64 {
    e.attribute(key).and_then(number).unwrap_or(default)
}
fn numbers(value: &str) -> Result<Vec<f64>, &'static str> {
    let mut values = vec![];
    let mut start = 0;
    let mut in_number = false;
    let bytes = value.as_bytes();
    for (i, b) in bytes.iter().copied().enumerate() {
        if b.is_ascii_whitespace() || b == b',' {
            if in_number {
                values.push(number(&value[start..i]).ok_or("invalid SVG number list")?);
                in_number = false;
            }
            continue;
        }
        if (b == b'-' || b == b'+')
            && in_number
            && i > 0
            && bytes[i - 1] != b'e'
            && bytes[i - 1] != b'E'
        {
            values.push(number(&value[start..i]).ok_or("invalid SVG number list")?);
            start = i;
        } else if !in_number {
            start = i;
            in_number = true;
        }
    }
    if in_number {
        values.push(number(&value[start..]).ok_or("invalid SVG number list")?);
    }
    Ok(values)
}
fn color(value: &str) -> Option<[u8; 4]> {
    if value.trim() == "none" {
        None
    } else {
        crate::color::parse_color(value).ok()
    }
}

fn transform(value: &str) -> Result<Matrix, &'static str> {
    let mut rest = value.trim();
    let mut matrix = Matrix::identity();
    while !rest.is_empty() {
        let open = rest.find('(').ok_or("invalid SVG transform")?;
        let close = rest.find(')').ok_or("invalid SVG transform")?;
        let name = rest[..open].trim();
        let v = numbers(&rest[open + 1..close])?;
        let n = match (name, v.as_slice()) {
            ("matrix", [a, b, c, d, e, f]) => Matrix {
                a: *a,
                b: *b,
                c: *c,
                d: *d,
                e: *e,
                f: *f,
            },
            ("translate", [x]) => Matrix {
                e: *x,
                ..Matrix::identity()
            },
            ("translate", [x, y]) => Matrix {
                e: *x,
                f: *y,
                ..Matrix::identity()
            },
            ("scale", [x]) => Matrix {
                a: *x,
                d: *x,
                ..Matrix::identity()
            },
            ("scale", [x, y]) => Matrix {
                a: *x,
                d: *y,
                ..Matrix::identity()
            },
            ("rotate", [angle]) => {
                let r = angle.to_radians();
                Matrix {
                    a: r.cos(),
                    b: r.sin(),
                    c: -r.sin(),
                    d: r.cos(),
                    e: 0.0,
                    f: 0.0,
                }
            }
            ("rotate", [angle, x, y]) => {
                let r = angle.to_radians();
                Matrix {
                    e: *x,
                    f: *y,
                    ..Matrix::identity()
                }
                .then(Matrix {
                    a: r.cos(),
                    b: r.sin(),
                    c: -r.sin(),
                    d: r.cos(),
                    e: 0.0,
                    f: 0.0,
                })
                .then(Matrix {
                    e: -x,
                    f: -y,
                    ..Matrix::identity()
                })
            }
            ("skewX", [angle]) => Matrix {
                c: angle.to_radians().tan(),
                ..Matrix::identity()
            },
            ("skewY", [angle]) => Matrix {
                b: angle.to_radians().tan(),
                ..Matrix::identity()
            },
            _ => return Err("unsupported SVG transform"),
        };
        matrix = matrix.then(n);
        rest = rest[close + 1..].trim_start_matches(|c: char| c.is_ascii_whitespace() || c == ',');
    }
    Ok(matrix)
}
impl Paint {
    fn view_box(&mut self, e: &Element, width: f64, height: f64) -> Result<(), &'static str> {
        self.viewport = [width, height];
        if let Some(view) = e.attribute("viewBox") {
            let v = numbers(view)?;
            if v.len() != 4 || v[2] <= 0.0 || v[3] <= 0.0 {
                return Err("invalid SVG viewBox");
            }
            let sx = width / v[2];
            let sy = height / v[3];
            let aspect = e
                .attribute("preserveAspectRatio")
                .unwrap_or("xMidYMid meet");
            let mut parts = aspect.split_whitespace();
            let align = parts.next().unwrap_or("xMidYMid");
            let mode = parts.next().unwrap_or("meet");
            if parts.next().is_some() || !matches!(mode, "meet" | "slice") {
                return Err("unsupported SVG preserveAspectRatio");
            }
            let matrix = if align == "none" {
                Matrix {
                    a: sx,
                    d: sy,
                    e: -v[0] * sx,
                    f: -v[1] * sy,
                    ..Matrix::identity()
                }
            } else {
                let (ax, ay) = match align {
                    "xMinYMin" => (0., 0.),
                    "xMidYMin" => (0.5, 0.),
                    "xMaxYMin" => (1., 0.),
                    "xMinYMid" => (0., 0.5),
                    "xMidYMid" => (0.5, 0.5),
                    "xMaxYMid" => (1., 0.5),
                    "xMinYMax" => (0., 1.),
                    "xMidYMax" => (0.5, 1.),
                    "xMaxYMax" => (1., 1.),
                    _ => return Err("unsupported SVG preserveAspectRatio"),
                };
                let scale = if mode == "slice" {
                    sx.max(sy)
                } else {
                    sx.min(sy)
                };
                Matrix {
                    a: scale,
                    d: scale,
                    e: (width - v[2] * scale) * ax - v[0] * scale,
                    f: (height - v[3] * scale) * ay - v[1] * scale,
                    ..Matrix::identity()
                }
            };
            self.matrix = self.matrix.then(matrix);
            self.viewport = [v[2], v[3]];
        }
        Ok(())
    }

    fn nested_viewport(&mut self, e: &Element) -> Result<bool, &'static str> {
        let mut geometry = [0.0, 0.0, self.viewport[0], self.viewport[1]];
        for (i, key) in ["x", "y", "width", "height"].iter().enumerate() {
            if let Some(value) = e.attribute(key) {
                geometry[i] = if let Some(percent) = value.trim().strip_suffix('%') {
                    number(percent).map(|n| n / 100.0 * self.viewport[i % 2])
                } else {
                    number(value)
                }
                .filter(|v| v.is_finite())
                .ok_or("invalid nested SVG viewport")?;
            }
        }
        let [x, y, width, height] = geometry;
        if width < 0.0 || height < 0.0 {
            return Err("invalid nested SVG viewport");
        }
        if width == 0.0 || height == 0.0 {
            return Ok(false);
        }
        self.matrix = self.matrix.then(Matrix {
            e: x,
            f: y,
            ..Matrix::identity()
        });
        let mut overflow = e.attribute("overflow").unwrap_or("hidden");
        for declaration in e.attribute("style").unwrap_or("").split(';') {
            if let Some((key, value)) = declaration.split_once(':')
                && key.trim() == "overflow"
            {
                overflow = value.trim();
            }
        }
        match overflow {
            "visible" => {}
            "hidden" | "auto" | "scroll" => {
                let clip = [(0.0, 0.0), (width, 0.0), (width, height), (0.0, height)]
                    .map(|(x, y)| self.matrix.point(x, y));
                if clip.iter().any(|(x, y)| !x.is_finite() || !y.is_finite()) {
                    return Err("invalid nested SVG viewport");
                }
                self.viewport_clips.push(clip);
            }
            _ => return Err("unsupported SVG overflow"),
        }
        self.view_box(e, width, height)?;
        Ok(true)
    }

    fn apply(&self, e: &Element) -> Result<Self, &'static str> {
        let mut out = self.clone();
        out.opacity = 1.0;
        out.blend = Blend::Normal;
        out.displayed = true;
        out.clip = None;
        out.object_bounds = None;
        out.non_scaling_stroke = false;
        let mut attrs = e
            .attributes
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect::<Vec<_>>();
        if let Some(style) = e.attribute("style") {
            for pair in style.split(';') {
                if let Some((key, value)) = pair.split_once(':') {
                    attrs.push((key.trim(), value.trim()));
                }
            }
        }
        for (key, value) in attrs {
            match key {
                "mix-blend-mode" => out.blend = Blend::parse(value)?,
                "color" => {
                    out.color = if value.trim().eq_ignore_ascii_case("currentColor") {
                        self.color
                    } else {
                        color(value).unwrap_or(out.color)
                    };
                }
                "fill" => {
                    out.fill_current = value.trim().eq_ignore_ascii_case("currentColor");
                    out.fill = color(value);
                    out.fill_gradient = value
                        .strip_prefix("url(#")
                        .and_then(|s| s.strip_suffix(')'))
                        .map(str::to_owned);
                }
                "stroke" => {
                    out.stroke_current = value.trim().eq_ignore_ascii_case("currentColor");
                    out.stroke = color(value);
                    out.stroke_gradient = value
                        .strip_prefix("url(#")
                        .and_then(|s| s.strip_suffix(')'))
                        .map(str::to_owned);
                }
                "stroke-width" => {
                    out.stroke_width = number(value)
                        .filter(|v| *v >= 0.0)
                        .ok_or("invalid SVG stroke width")?
                }
                "stroke-opacity" => {
                    out.stroke_opacity = number(value).unwrap_or(1.0).clamp(0.0, 1.0)
                }
                "stroke-dasharray" => {
                    out.dash = if value == "none" {
                        Vec::new()
                    } else {
                        numbers(value)?
                    };
                    if out.dash.iter().any(|v| *v < 0.) {
                        return Err("negative SVG dash length");
                    }
                    if !out.dash.len().is_multiple_of(2) {
                        out.dash.extend_from_within(..);
                    }
                    if out.dash.iter().sum::<f64>() == 0. {
                        out.dash.clear();
                    }
                }
                "stroke-dashoffset" => {
                    out.dash_offset = number(value).ok_or("invalid SVG dash offset")?
                }
                "stroke-linecap" => out.linecap = value.to_owned(),
                "stroke-linejoin" => out.linejoin = value.to_owned(),
                "vector-effect" => {
                    out.non_scaling_stroke = value == "non-scaling-stroke"
                        || (value == "inherit" && self.non_scaling_stroke);
                }
                "stroke-miterlimit" => {
                    out.miterlimit = number(value)
                        .filter(|v| *v >= 1.0)
                        .ok_or("invalid SVG miter limit")?
                }
                "opacity" => out.opacity = number(value).unwrap_or(1.0).clamp(0.0, 1.0),
                "fill-opacity" => out.fill_opacity = number(value).unwrap_or(1.0).clamp(0.0, 1.0),
                "font-size" => out.font_size = number(value).unwrap_or(out.font_size),
                "font-family" => out.font_family = value.to_owned(),
                "text-anchor" => out.anchor = value.to_owned(),
                "dominant-baseline" => out.baseline = value.to_owned(),
                "font-weight" => {
                    out.bold = value == "bold" || number(value).is_some_and(|v| v >= 600.0)
                }
                "font-style" => out.italic = value == "italic" || value == "oblique",
                "text-decoration" => {
                    out.underline = value.split_whitespace().any(|v| v == "underline");
                    out.strike = value.split_whitespace().any(|v| v == "line-through");
                }
                "display" => out.displayed = value != "none",
                "visibility" => out.visible = value != "hidden" && value != "collapse",
                "fill-rule" => out.even_odd = value == "evenodd",
                "transform" => out.matrix = out.matrix.then(transform(value)?),
                "clip-path" if value != "none" => out.clip = Some(value.to_owned()),
                "mask" | "filter" => {
                    return Err("SVG clipping, masks and filters are not implemented");
                }
                _ => {}
            }
        }
        if out.fill_current {
            out.fill = Some(out.color);
        }
        if out.stroke_current {
            out.stroke = Some(out.color);
        }
        Ok(out)
    }
}
pub(crate) type Edge = ((f64, f64), (f64, f64));
fn edge(edges: &mut Vec<Edge>, a: (f64, f64), b: (f64, f64)) {
    if a != b {
        edges.push((a, b));
    }
}
fn quadratic(edges: &mut Vec<Edge>, a: (f64, f64), b: (f64, f64), c: (f64, f64), depth: usize) {
    let dx = a.0 - 2.0 * b.0 + c.0;
    let dy = a.1 - 2.0 * b.1 + c.1;
    if depth >= 10 || dx * dx + dy * dy < 0.02 {
        edge(edges, a, c);
        return;
    }
    let ab = ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    let bc = ((b.0 + c.0) / 2.0, (b.1 + c.1) / 2.0);
    let mid = ((ab.0 + bc.0) / 2.0, (ab.1 + bc.1) / 2.0);
    quadratic(edges, a, ab, mid, depth + 1);
    quadratic(edges, mid, bc, c, depth + 1);
}
fn glyph_edges(outline: &[Vec<Point>], matrix: Matrix) -> Vec<Edge> {
    let mut edges = vec![];
    for contour in outline {
        if contour.is_empty() {
            continue;
        }
        let mut points = vec![];
        for (i, p) in contour.iter().enumerate() {
            points.push(*p);
            let next = contour[(i + 1) % contour.len()];
            if !p.on && !next.on {
                points.push(Point {
                    x: (p.x + next.x) / 2.0,
                    y: (p.y + next.y) / 2.0,
                    on: true,
                });
            }
        }
        let start = points.iter().position(|p| p.on).unwrap();
        points.rotate_left(start);
        let n = points.len();
        let mut current = matrix.point(points[0].x, points[0].y);
        let mut i = 1;
        while i <= n {
            let p = points[i % n];
            let next = matrix.point(p.x, p.y);
            if p.on {
                edge(&mut edges, current, next);
                current = next;
                i += 1;
            } else {
                let end = points[(i + 1) % n];
                let end = matrix.point(end.x, end.y);
                quadratic(&mut edges, current, next, end, 0);
                current = end;
                i += 2;
            }
        }
    }
    edges
}
#[derive(Clone)]
pub(crate) struct Clip {
    pub(crate) edges: Vec<Edge>,
    pub(crate) even_odd: bool,
}
impl Clip {
    fn contains(&self, px: f64, py: f64) -> bool {
        let mut winding = 0;
        for &(a, b) in &self.edges {
            if a.1 != b.1
                && py >= a.1.min(b.1)
                && py < a.1.max(b.1)
                && a.0 + (py - a.1) * (b.0 - a.0) / (b.1 - a.1) > px
            {
                winding += if b.1 > a.1 { 1 } else { -1 };
            }
        }
        if self.even_odd {
            winding % 2 != 0
        } else {
            winding != 0
        }
    }
}
struct Canvas<'a> {
    fonts: &'a [Font<'a>],
    work: usize,
    definitions: HashMap<String, &'a Element>,
    clips: Vec<Clip>,
    pattern_depth: usize,
    pdf: Option<crate::pdf::Document>,
    image: Image,
    glyphs: HashMap<(usize, u16), Outline>,
    characters: usize,
    layer_pixels: usize,
    image_limit: usize,
}
impl Canvas<'_> {
    fn charge(&mut self, count: usize) -> Result<(), &'static str> {
        self.work = self
            .work
            .checked_sub(count)
            .ok_or("SVG operation limit exceeded")?;
        Ok(())
    }
    fn text_space(
        &mut self,
        e: &Element,
        mut preserve: bool,
        displayed: bool,
    ) -> Result<(bool, bool), &'static str> {
        self.charge(1 + e.name.len() + e.attributes.len())?;
        let mut display = true;
        let mut style = None;
        for (key, value) in &e.attributes {
            self.charge(key.len() + value.len())?;
            match key.as_str() {
                "xml:space" => match value.as_str() {
                    "preserve" => preserve = true,
                    "default" => preserve = false,
                    _ => {}
                },
                "display" => display = value != "none",
                "style" if style.is_none() => style = Some(value.as_str()),
                _ => {}
            }
        }
        if let Some(style) = style {
            self.charge(style.len())?;
            for declaration in style.split(';') {
                if let Some((key, value)) = declaration.split_once(':') {
                    match (key.trim(), value.trim()) {
                        ("white-space", "normal" | "nowrap") => preserve = false,
                        ("white-space", "pre") => preserve = true,
                        ("display", value) => display = value != "none",
                        _ => {}
                    }
                }
            }
        }
        Ok((preserve, displayed && display))
    }

    fn normalize_text(
        &mut self,
        e: &mut Element,
        preserve: bool,
        displayed: bool,
    ) -> Result<(), &'static str> {
        let (preserve, displayed) = self.text_space(e, preserve, displayed)?;
        if matches!(e.name.rsplit(':').next(), Some("text" | "tspan")) {
            let mut state = (false, None);
            self.normalize_text_content(e, preserve, displayed, &mut state)?;
            if let Some(text) = state.1 {
                self.charge(1)?;
                text.pop();
            }
        } else {
            for node in &mut e.children {
                match node {
                    Node::Element(child) => self.normalize_text(child, preserve, displayed)?,
                    Node::Text(_) => self.charge(1)?,
                }
            }
        }
        Ok(())
    }

    fn normalize_text_content<'t>(
        &mut self,
        e: &'t mut Element,
        preserve: bool,
        displayed: bool,
        state: &mut (bool, Option<&'t mut String>),
    ) -> Result<(), &'static str> {
        for node in &mut e.children {
            match node {
                Node::Element(child) => {
                    let (preserve, displayed) = self.text_space(child, preserve, displayed)?;
                    self.normalize_text_content(child, preserve, displayed, state)?;
                }
                Node::Text(text) => {
                    // Charge the scan and replacement capacity before suppressing any text.
                    self.charge(1 + text.len() * if displayed { 2 } else { 1 })?;
                    if !displayed {
                        text.clear();
                        continue;
                    }
                    let mut normalized = String::with_capacity(text.len());
                    let mut space = state.1.is_some();
                    let mut trailing_here = false;
                    for ch in text.chars() {
                        let whitespace = matches!(ch, ' ' | '\t' | '\n' | '\r');
                        if !preserve && whitespace {
                            if state.0 && !space {
                                normalized.push(' ');
                                space = true;
                                trailing_here = true;
                            }
                        } else {
                            normalized.push(if whitespace { ' ' } else { ch });
                            state.0 = true;
                            state.1 = None;
                            space = false;
                            trailing_here = false;
                        }
                    }
                    *text = normalized;
                    if trailing_here {
                        // Keep the original span's positioning for the surviving space.
                        state.1 = Some(text);
                    }
                }
            }
        }
        Ok(())
    }
    fn layer(
        &mut self,
        opacity: f64,
        blend: Blend,
        isolate: bool,
        draw: impl FnOnce(&mut Self) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        if !isolate && opacity == 1.0 && blend == Blend::Normal {
            return draw(self);
        }
        if let Some(pdf) = &mut self.pdf {
            pdf.begin_group();
        }
        if self.pdf.is_some() {
            draw(self)?;
            return self.pdf.as_mut().unwrap().end_group(opacity, blend);
        }
        // Cumulative pixels bound both live layer memory and compositing work,
        // including sequential siblings as well as nested groups.
        let pixels = self.image.rgba.len() / 4;
        self.charge(pixels)?;
        self.layer_pixels += pixels;
        if self.layer_pixels > 64 * 1024 * 1024 {
            return Err("SVG opacity layers exceed pixel budget");
        }
        let background = std::mem::replace(&mut self.image.rgba, vec![0; pixels * 4]);
        let result = draw(self);
        let foreground = std::mem::replace(&mut self.image.rgba, background);
        result?;
        let width = self.image.width as usize;
        for (i, color) in foreground.as_chunks::<4>().0.iter().enumerate() {
            self.blend(i % width, i / width, *color, 1.0, opacity, blend);
        }
        Ok(())
    }

    fn blend(
        &mut self,
        x: usize,
        y: usize,
        color: [u8; 4],
        coverage: f64,
        opacity: f64,
        blend: Blend,
    ) {
        let alpha = coverage * opacity * f64::from(color[3]) / 255.0;
        if alpha <= 0.0 {
            return;
        }
        let at = (y * self.image.width as usize + x) * 4;
        let target = &mut self.image.rgba[at..at + 4];
        if alpha >= 1.0 && blend == Blend::Normal {
            target.copy_from_slice(&color);
            return;
        }
        let dest = f64::from(target[3]) / 255.0;
        let combined = alpha + dest * (1.0 - alpha);
        let source: [f64; 3] = if blend == Blend::Normal {
            std::array::from_fn(|i| f64::from(color[i]))
        } else {
            let source = std::array::from_fn(|i| f64::from(color[i]) / 255.);
            let back = std::array::from_fn(|i| f64::from(target[i]) / 255.);
            let mixed = blend.color(back, source);
            std::array::from_fn(|i| 255. * ((1. - dest) * source[i] + dest * mixed[i]))
        };
        for i in 0..3 {
            target[i] = ((source[i] * alpha + f64::from(target[i]) * dest * (1.0 - alpha))
                / combined)
                .round()
                .clamp(0.0, 255.0) as u8;
        }
        target[3] = (combined * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    fn pattern(
        &mut self,
        edges: &[Edge],
        paint: &Paint,
        definition: &Element,
    ) -> Result<(), &'static str> {
        if self.pattern_depth >= 32 {
            return Err("SVG pattern recursion limit exceeded");
        }
        if definition.attribute("href").is_some() || definition.attribute("xlink:href").is_some() {
            return Err("SVG pattern inheritance is not supported");
        }
        let inverse = paint.matrix.inverse()?;
        let bounds = paint.object_bounds.unwrap_or_else(|| {
            let mut bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            for &(a, b) in edges {
                for (x, y) in [a, b].map(|(x, y)| inverse.point(x, y)) {
                    bounds[0] = bounds[0].min(x);
                    bounds[1] = bounds[1].min(y);
                    bounds[2] = bounds[2].max(x);
                    bounds[3] = bounds[3].max(y);
                }
            }
            bounds
        });
        self.charge(edges.len())?;
        let [bx, by, bw, bh] = [
            bounds[0],
            bounds[1],
            bounds[2] - bounds[0],
            bounds[3] - bounds[1],
        ];
        let units = definition
            .attribute("patternUnits")
            .unwrap_or("objectBoundingBox");
        if !matches!(units, "objectBoundingBox" | "userSpaceOnUse") {
            return Err("unsupported SVG pattern units");
        }
        if units == "objectBoundingBox" && (bw <= 0. || bh <= 0.) {
            return Ok(());
        }
        let mut geometry = [0.; 4];
        for (i, key) in ["x", "y", "width", "height"].into_iter().enumerate() {
            let raw = definition.attribute(key).unwrap_or("0").trim();
            let fraction = raw.strip_suffix('%');
            let value = number(fraction.unwrap_or(raw)).ok_or("invalid SVG pattern geometry")?;
            geometry[i] = if units == "objectBoundingBox" {
                (if i < 2 { [bx, by][i] } else { 0. })
                    + value * (if fraction.is_some() { 0.01 } else { 1. }) * [bw, bh][i % 2]
            } else if fraction.is_some() {
                value * 0.01 * paint.viewport[i % 2]
            } else {
                value
            };
        }
        let [x, y, width, height] = geometry;
        if !geometry.into_iter().all(f64::is_finite) || width < 0. || height < 0. {
            return Err("invalid SVG pattern geometry");
        }
        if width == 0. || height == 0. {
            return Ok(());
        }
        let matrix = paint.matrix.then(
            definition
                .attribute("patternTransform")
                .map(transform)
                .transpose()?
                .unwrap_or_else(Matrix::identity),
        );
        let inverse = matrix.inverse()?;
        let mut coverage = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for &(a, b) in edges {
            for (x, y) in [a, b] {
                coverage[0] = coverage[0].min(x);
                coverage[1] = coverage[1].min(y);
                coverage[2] = coverage[2].max(x);
                coverage[3] = coverage[3].max(y);
            }
        }
        coverage[0] = coverage[0].max(0.);
        coverage[1] = coverage[1].max(0.);
        coverage[2] = coverage[2].min(self.image.width as f64);
        coverage[3] = coverage[3].min(self.image.height as f64);
        if coverage[2] <= coverage[0] || coverage[3] <= coverage[1] {
            return Ok(());
        }
        let points = [
            (coverage[0], coverage[1]),
            (coverage[2], coverage[1]),
            (coverage[2], coverage[3]),
            (coverage[0], coverage[3]),
        ]
        .map(|(x, y)| inverse.point(x, y));
        let left = ((points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min) - x) / width).floor();
        let top = ((points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min) - y) / height).floor();
        let right =
            ((points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max) - x) / width).ceil();
        let bottom =
            ((points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max) - y) / height).ceil();
        let count = (right - left) * (bottom - top);
        if ![left, top, right, bottom, count]
            .into_iter()
            .all(f64::is_finite)
            || count < 0.
            || count > self.work as f64
            || [left, top, right, bottom]
                .into_iter()
                .any(|v| v.abs() > 4_503_599_627_370_496.)
        {
            return Err("SVG pattern tile budget exceeded");
        }
        self.charge(count as usize)?;
        let mut base = Paint {
            matrix: Matrix::identity(),
            export_scale: paint.export_scale,
            viewport: paint.viewport,
            ..Paint::default()
        }
        .apply(definition)?;
        let has_view_box = definition.attribute("viewBox").is_some();
        if has_view_box {
            base.view_box(definition, width, height)?;
        } else {
            match definition
                .attribute("patternContentUnits")
                .unwrap_or("userSpaceOnUse")
            {
                "userSpaceOnUse" => {}
                "objectBoundingBox" => {
                    base.matrix = base.matrix.then(Matrix {
                        a: bw,
                        d: bh,
                        ..Matrix::identity()
                    });
                    base.viewport = [1., 1.];
                }
                _ => return Err("unsupported SVG pattern content units"),
            }
        }
        self.clips.push(Clip {
            edges: edges.to_vec(),
            even_odd: paint.even_odd,
        });
        self.pattern_depth += 1;
        let result = self.layer(
            paint.opacity * paint.fill_opacity,
            paint.blend,
            true,
            |canvas| {
                // Keep the existing device-coordinate buffer layout, but allocate
                // one scratch surface for all siblings instead of one per tile.
                let mut scratch = if canvas.pdf.is_none() {
                    let pixels = canvas.image.rgba.len() / 4;
                    canvas.charge(pixels)?;
                    canvas.layer_pixels += pixels;
                    if canvas.layer_pixels > 64 * 1024 * 1024 {
                        return Err("SVG pattern layers exceed pixel budget");
                    }
                    vec![0; pixels * 4]
                } else {
                    Vec::new()
                };
                for row in top as i64..bottom as i64 {
                    for column in left as i64..right as i64 {
                        canvas.charge(1 + definition.children.len())?;
                        let (tx, ty) = (x + column as f64 * width, y + row as f64 * height);
                        let mut tile = base.clone();
                        tile.matrix = matrix
                            .then(Matrix {
                                e: tx,
                                f: ty,
                                ..Matrix::identity()
                            })
                            .then(base.matrix);
                        tile.viewport_clips = paint.viewport_clips.clone();
                        let corners = [
                            (tx, ty),
                            (tx + width, ty),
                            (tx + width, ty + height),
                            (tx, ty + height),
                        ]
                        .map(|(x, y)| matrix.point(x, y));
                        tile.viewport_clips.push(corners);
                        // Tiles partition the source plane. Composite their fractional
                        // edge coverage additively; source-over creates transparent seams.
                        let region = if canvas.pdf.is_none() {
                            let left = corners
                                .iter()
                                .map(|p| p.0)
                                .fold(f64::INFINITY, f64::min)
                                .clamp(coverage[0], coverage[2])
                                .floor() as usize;
                            let top = corners
                                .iter()
                                .map(|p| p.1)
                                .fold(f64::INFINITY, f64::min)
                                .clamp(coverage[1], coverage[3])
                                .floor() as usize;
                            let right = corners
                                .iter()
                                .map(|p| p.0)
                                .fold(f64::NEG_INFINITY, f64::max)
                                .clamp(coverage[0], coverage[2])
                                .ceil() as usize;
                            let bottom = corners
                                .iter()
                                .map(|p| p.1)
                                .fold(f64::NEG_INFINITY, f64::max)
                                .clamp(coverage[1], coverage[3])
                                .ceil() as usize;
                            if left >= right || top >= bottom {
                                continue;
                            }
                            let pixels = (right - left) * (bottom - top);
                            canvas.charge(pixels)?;
                            canvas.layer_pixels += pixels;
                            if canvas.layer_pixels > 64 * 1024 * 1024 {
                                return Err("SVG pattern layers exceed pixel budget");
                            }
                            std::mem::swap(&mut canvas.image.rgba, &mut scratch);
                            Some([left, top, right, bottom])
                        } else {
                            None
                        };
                        let result = (|| {
                            for child in &definition.children {
                                if let Node::Element(child) = child {
                                    canvas.element(child, &tile, false)?;
                                }
                            }
                            Ok(())
                        })();
                        if let Some([left, top, right, bottom]) = region {
                            std::mem::swap(&mut canvas.image.rgba, &mut scratch);
                            // Tile viewport clips bound every write, including images
                            // and nested layers. Clear the same region before reuse.
                            for y in top..bottom {
                                let start = (y * canvas.image.width as usize + left) * 4;
                                let end = (y * canvas.image.width as usize + right) * 4;
                                for (source, target) in scratch[start..end]
                                    .as_chunks_mut::<4>()
                                    .0
                                    .iter_mut()
                                    .zip(canvas.image.rgba[start..end].as_chunks_mut::<4>().0)
                                {
                                    let a = u32::from(source[3]);
                                    let b = u32::from(target[3]);
                                    let alpha = a + b;
                                    for i in 0..3 {
                                        target[i] = (u32::from(source[i]) * a
                                            + u32::from(target[i]) * b
                                            + alpha / 2)
                                            .checked_div(alpha)
                                            .unwrap_or(0)
                                            as u8;
                                    }
                                    target[3] = alpha.min(255) as u8;
                                    *source = [0; 4];
                                }
                            }
                        }
                        result?;
                    }
                }
                Ok(())
            },
        );
        self.pattern_depth -= 1;
        self.clips.pop();
        result
    }
    fn fill(&mut self, edges: &[Edge], paint: &Paint) -> Result<(), &'static str> {
        if paint.fill.is_none() && paint.fill_gradient.is_none() {
            return Ok(());
        }
        if edges.is_empty() || !paint.visible {
            return Ok(());
        }
        if edges.len() > 200000
            || edges.iter().any(|(a, b)| {
                !a.0.is_finite() || !a.1.is_finite() || !b.0.is_finite() || !b.1.is_finite()
            })
        {
            return Err("shape exceeds raster complexity budget");
        }
        if let Some(id) = &paint.fill_gradient {
            let definition = *self
                .definitions
                .get(id)
                .ok_or("SVG paint reference missing")?;
            if definition.name.rsplit(':').next() == Some("pattern") {
                return self.pattern(edges, paint, definition);
            }
        }
        if self.pdf.is_some() {
            self.charge(edges.len())?;
            let gradient = paint
                .fill_gradient
                .as_ref()
                .map(|id| {
                    let definition = self
                        .definitions
                        .get(id)
                        .ok_or("SVG gradient reference missing")?;
                    gradient::Gradient::parse(definition, edges, paint.matrix)
                })
                .transpose()?;
            let mut clips = self.clips.clone();
            for clip in &paint.viewport_clips {
                let mut edges = Vec::new();
                append_polygon(&mut edges, clip, Matrix::identity(), true);
                clips.push(Clip {
                    edges,
                    even_odd: false,
                });
            }
            return self
                .pdf
                .as_mut()
                .unwrap()
                .paint(edges, paint, gradient.as_ref(), &clips);
        }
        let height = self.image.height as usize;
        let width = self.image.width as usize;
        let min_y = edges
            .iter()
            .flat_map(|v| [v.0.1, v.1.1])
            .fold(f64::INFINITY, f64::min)
            .floor()
            .max(0.0) as usize;
        let max_y = edges
            .iter()
            .flat_map(|v| [v.0.1, v.1.1])
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil()
            .max(0.0)
            .min(height as f64) as usize;
        let min_x = edges
            .iter()
            .flat_map(|v| [v.0.0, v.1.0])
            .fold(f64::INFINITY, f64::min)
            .floor()
            .clamp(0.0, width as f64) as usize;
        let max_x = edges
            .iter()
            .flat_map(|v| [v.0.0, v.1.0])
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil()
            .clamp(0.0, width as f64) as usize;
        if min_x >= max_x {
            return Ok(());
        }
        let gradient = paint
            .fill_gradient
            .as_ref()
            .map(|id| {
                let definition = self
                    .definitions
                    .get(id)
                    .ok_or("SVG gradient reference missing")?;
                gradient::Gradient::parse(definition, edges, paint.matrix)
            })
            .transpose()?;
        self.charge(edges.len())?;
        let mut ordered = edges
            .iter()
            .filter(|(a, b)| {
                a.1 != b.1 && a.1.max(b.1) > min_y as f64 && a.1.min(b.1) < max_y as f64
            })
            .collect::<Vec<_>>();
        self.charge(
            ordered
                .len()
                .saturating_mul((ordered.len() + 1).ilog2() as usize + 1),
        )?;
        ordered.sort_unstable_by(|(a, b), (c, d)| a.1.min(b.1).total_cmp(&c.1.min(d.1)));
        let mut next = 0;
        let mut active: Vec<&Edge> = Vec::new();
        let mut intersections = Vec::new();
        let mut coverage = vec![0.0; max_x - min_x];
        let mut clip_sweeps = Vec::new();
        for clip in &self.clips {
            self.work = self
                .work
                .checked_sub(
                    clip.edges
                        .len()
                        .saturating_mul((clip.edges.len() + 1).ilog2() as usize + 2),
                )
                .ok_or("SVG operation limit exceeded")?;
            let mut ordered = clip
                .edges
                .iter()
                .copied()
                .filter(|(a, b)| {
                    a.1 != b.1 && a.1.max(b.1) > min_y as f64 && a.1.min(b.1) < max_y as f64
                })
                .collect::<Vec<_>>();
            ordered.sort_unstable_by(|(a, b), (c, d)| a.1.min(b.1).total_cmp(&c.1.min(d.1)));
            clip_sweeps.push((clip.even_odd, ordered, 0, Vec::<Edge>::new()));
        }
        for y in min_y.min(height)..max_y {
            self.charge(max_x - min_x)?;
            coverage.fill(0.0);
            for sub in 0..8 {
                let scan = y as f64 + (sub as f64 + 0.5) / 8.0;
                // Each transformed viewport is convex, so its scanline is one
                // interval. XML depth bounds the clip stack; no image-sized
                // masks or extra opacity layers are allocated for viewports.
                let mut clip_left = min_x as f64;
                let mut clip_right = max_x as f64;
                for clip in &paint.viewport_clips {
                    let mut left = f64::INFINITY;
                    let mut right = f64::NEG_INFINITY;
                    for i in 0..4 {
                        let (a, b) = (clip[i], clip[(i + 1) % 4]);
                        if scan >= a.1.min(b.1) && scan < a.1.max(b.1) {
                            let x = a.0 + (scan - a.1) / (b.1 - a.1) * (b.0 - a.0);
                            left = left.min(x);
                            right = right.max(x);
                        }
                    }
                    clip_left = clip_left.max(left);
                    clip_right = clip_right.min(right);
                }
                if clip_left >= clip_right {
                    continue;
                }
                let mut clip_spans = vec![(clip_left, clip_right)];
                for (even_odd, ordered, next, active) in &mut clip_sweeps {
                    while *next < ordered.len()
                        && ordered[*next].0.1.min(ordered[*next].1.1) <= scan
                    {
                        active.push(ordered[*next]);
                        *next += 1;
                    }
                    self.charge(active.len())?;
                    active.retain(|(a, b)| scan < a.1.max(b.1));
                    self.charge(
                        active
                            .len()
                            .saturating_mul((active.len() + 1).ilog2() as usize + 2),
                    )?;
                    let mut hits = active
                        .iter()
                        .map(|&(a, b)| {
                            (
                                a.0 + (scan - a.1) * (b.0 - a.0) / (b.1 - a.1),
                                if b.1 > a.1 { 1 } else { -1 },
                            )
                        })
                        .collect::<Vec<_>>();
                    hits.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
                    let mut spans = Vec::new();
                    let mut winding = 0;
                    let mut from = 0.;
                    let mut clip_at = 0;
                    for (x, direction) in hits {
                        if if *even_odd {
                            winding % 2 != 0
                        } else {
                            winding != 0
                        } {
                            while clip_at < clip_spans.len() && clip_spans[clip_at].1 <= from {
                                self.charge(1)?;
                                clip_at += 1;
                            }
                            for &(left, right) in &clip_spans[clip_at..] {
                                self.charge(1)?;
                                if left >= x {
                                    break;
                                }
                                let left = left.max(from);
                                let right = right.min(x);
                                if right > left {
                                    spans.push((left, right));
                                }
                            }
                        }
                        winding += direction;
                        from = x;
                    }
                    clip_spans = spans;
                    if clip_spans.is_empty() {
                        break;
                    }
                }
                while next < ordered.len() && ordered[next].0.1.min(ordered[next].1.1) <= scan {
                    active.push(ordered[next]);
                    next += 1;
                }
                self.charge(active.len())?;
                active.retain(|(a, b)| scan < a.1.max(b.1));
                self.charge(
                    active
                        .len()
                        .saturating_mul((active.len() + 1).ilog2() as usize + 2),
                )?;
                intersections.clear();
                for &(a, b) in &active {
                    let x = a.0 + (scan - a.1) * (b.0 - a.0) / (b.1 - a.1);
                    intersections.push((x, if b.1 > a.1 { 1 } else { -1 }));
                }
                intersections.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
                let mut winding = 0;
                let mut from: f64 = 0.0;
                let mut clip_at = 0;
                for &(x, direction) in &intersections {
                    let inside = if paint.even_odd {
                        winding % 2 != 0
                    } else {
                        winding != 0
                    };
                    if inside {
                        while clip_at < clip_spans.len() && clip_spans[clip_at].1 <= from {
                            self.charge(1)?;
                            clip_at += 1;
                        }
                        for &(clip_left, clip_right) in &clip_spans[clip_at..] {
                            self.charge(1)?;
                            if clip_left >= x {
                                break;
                            }
                            let left = from.max(clip_left);
                            let right = x.min(clip_right);
                            if right > left {
                                for (at, cov) in coverage
                                    .iter_mut()
                                    .enumerate()
                                    .take(right.ceil() as usize - min_x)
                                    .skip(left.floor() as usize - min_x)
                                {
                                    let x = (at + min_x) as f64;
                                    *cov += (right.min(x + 1.) - left.max(x)).max(0.) / 8.;
                                }
                            }
                        }
                    }
                    winding += direction;
                    from = x;
                }
            }
            for (x, cov) in coverage.iter().copied().enumerate() {
                if cov > 0.0 {
                    self.blend(
                        x + min_x,
                        y,
                        gradient
                            .as_ref()
                            .map_or(paint.fill.unwrap_or([0; 4]), |gradient| {
                                gradient.color(x as f64 + min_x as f64 + 0.5, y as f64 + 0.5)
                            }),
                        cov.min(1.0),
                        paint.opacity * paint.fill_opacity,
                        paint.blend,
                    );
                }
            }
        }
        Ok(())
    }
    fn paths(&mut self, paths: &[crate::path::Subpath], paint: &Paint) -> Result<(), &'static str> {
        let mut fill = Vec::new();
        let mut stroke = Vec::new();
        let mut geometry_paint = paint.clone();
        if paint.non_scaling_stroke {
            geometry_paint.matrix = Matrix {
                a: paint.export_scale,
                d: paint.export_scale,
                ..Matrix::identity()
            };
        }
        for path in paths {
            self.charge(path.points.len())?;
            if path.points.len() > 2 {
                append_polygon(&mut fill, &path.points, paint.matrix, false);
            }
            if (paint.stroke.is_some() || paint.stroke_gradient.is_some())
                && paint.stroke_width > 0.0
            {
                let transformed;
                let path = if paint.non_scaling_stroke {
                    self.charge(path.points.len().saturating_add(2))?;
                    let matrix = paint.matrix;
                    let scale = paint.export_scale;
                    transformed = crate::path::Subpath {
                        points: path
                            .points
                            .iter()
                            .map(|&(x, y)| {
                                let (x, y) = matrix.point(x, y);
                                (x / scale, y / scale)
                            })
                            .collect(),
                        tangents: path.tangents.map(|(x, y)| {
                            (
                                (matrix.a * x + matrix.c * y) / scale,
                                (matrix.b * x + matrix.d * y) / scale,
                            )
                        }),
                        closed: path.closed,
                    };
                    &transformed
                } else {
                    path
                };
                if paint.dash.is_empty() {
                    stroke_path(&mut stroke, path, &geometry_paint);
                } else {
                    for segment in dashed(path, &paint.dash, paint.dash_offset, &mut self.work)? {
                        stroke_path(&mut stroke, &segment, &geometry_paint);
                    }
                }
            }
        }
        let mut fill_paint = paint.clone();
        fill_paint.opacity = 1.0;
        let mut stroke_paint = fill_paint.clone();
        stroke_paint.fill = paint.stroke;
        stroke_paint.fill_gradient = paint.stroke_gradient.clone();
        stroke_paint.fill_opacity = paint.stroke_opacity;
        stroke_paint.even_odd = false;
        let filled = (paint.fill.is_some() || paint.fill_gradient.is_some())
            && paint.fill_opacity > 0.
            && !fill.is_empty();
        let stroked = (paint.stroke.is_some() || paint.stroke_gradient.is_some())
            && paint.stroke_opacity > 0.
            && !stroke.is_empty();
        if !stroked {
            return self.fill(&fill, paint);
        }
        if !filled {
            stroke_paint.opacity = paint.opacity;
            return self.fill(&stroke, &stroke_paint);
        }
        fill_paint.blend = Blend::Normal;
        stroke_paint.blend = Blend::Normal;
        self.layer(paint.opacity, paint.blend, false, |canvas| {
            canvas.fill(&fill, &fill_paint)?;
            canvas.fill(&stroke, &stroke_paint)
        })
    }
    fn polygon(&mut self, points: &[(f64, f64)], paint: &Paint) -> Result<(), &'static str> {
        if points.len() < 3 {
            return Ok(());
        }
        let mut edges = vec![];
        for i in 0..points.len() {
            edge(
                &mut edges,
                paint.matrix.point(points[i].0, points[i].1),
                paint.matrix.point(
                    points[(i + 1) % points.len()].0,
                    points[(i + 1) % points.len()].1,
                ),
            );
        }
        self.fill(&edges, paint)
    }
    fn rect(
        &mut self,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        paint: &Paint,
    ) -> Result<(), &'static str> {
        if width <= 0.0 || height <= 0.0 {
            return Ok(());
        }
        self.polygon(
            &[
                (x, y),
                (x + width, y),
                (x + width, y + height),
                (x, y + height),
            ],
            paint,
        )
    }
    fn text(
        &mut self,
        e: &Element,
        parent: &Paint,
        cursor: &mut (f64, f64),
        measure: Option<&mut (Matrix, [f64; 4])>,
    ) -> Result<bool, &'static str> {
        let mut paint = parent.apply(e)?;
        if !paint.displayed {
            return Ok(false);
        }
        paint.object_bounds = parent.object_bounds;
        if let Some(measure) = measure {
            return self.text_content(e, &paint, cursor, Some(measure));
        }
        if e.name.rsplit(':').next() == Some("text")
            && (paint.fill_gradient.is_some() || paint.stroke_gradient.is_some())
        {
            let mut bounds = (
                paint.matrix.inverse()?,
                [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ],
            );
            self.text_content(e, &paint, &mut cursor.clone(), Some(&mut bounds))?;
            paint.object_bounds = Some(bounds.1);
        }
        let opacity = paint.opacity;
        paint.opacity = 1.0;
        let blend = paint.blend;
        paint.blend = Blend::Normal;
        let mut characters = false;
        self.layer(opacity, blend, false, |canvas| {
            characters = canvas.text_content(e, &paint, cursor, None)?;
            Ok(())
        })?;
        Ok(characters)
    }
    fn text_content(
        &mut self,
        e: &Element,
        paint: &Paint,
        cursor: &mut (f64, f64),
        mut measure: Option<&mut (Matrix, [f64; 4])>,
    ) -> Result<bool, &'static str> {
        self.charge(1)?;
        let start = *cursor;
        let mut characters = false;
        let x = e
            .attribute("x")
            .map(numbers)
            .transpose()?
            .unwrap_or_default();
        let y = e
            .attribute("y")
            .map(numbers)
            .transpose()?
            .unwrap_or_default();
        if let Some(x) = x.first() {
            cursor.0 = *x;
        }
        if let Some(y) = y.first() {
            cursor.1 = *y;
        }
        cursor.0 += attribute(e, "dx", 0.0);
        cursor.1 += attribute(e, "dy", 0.0);
        let baseline_shift = if !self.fonts.is_empty() {
            let face = crate::font::select_face(
                self.fonts,
                &paint.font_family,
                paint.bold,
                paint.italic,
                0,
            );
            let font = &self.fonts[face];
            let scale = paint.font_size / f64::from(font.units_per_em());
            if (e.name.rsplit(':').next() == Some("text") || !x.is_empty())
                && paint.anchor != "start"
            {
                let text = e.text();
                self.charge(text.len())?;
                let mut width = 0.;
                let mut previous = None;
                for ch in text.chars() {
                    let face = crate::font::select_face(
                        self.fonts,
                        &paint.font_family,
                        paint.bold,
                        paint.italic,
                        ch as u32,
                    );
                    let font = &self.fonts[face];
                    let glyph = font.glyph_index(ch as u32);
                    let scale = paint.font_size / f64::from(font.units_per_em());
                    if let Some((old_face, old_glyph)) = previous
                        && old_face == face
                        && !ch.is_whitespace()
                    {
                        width += f64::from(font.kerning(old_glyph, glyph).unwrap_or(0)) * scale;
                    }
                    width += f64::from(font.advance(glyph)?) * scale;
                    previous = if ch.is_whitespace() {
                        None
                    } else {
                        Some((face, glyph))
                    };
                }
                cursor.0 -= if paint.anchor == "middle" {
                    width / 2.
                } else {
                    width
                };
            }
            match paint.baseline.as_str() {
                "text-before-edge" | "before-edge" => f64::from(font.ascent()) * scale,
                "central" | "middle" => {
                    (f64::from(font.ascent()) + f64::from(font.descent())) * scale / 2.
                }
                "text-after-edge" | "after-edge" => f64::from(font.descent()) * scale,
                "hanging" => f64::from(font.ascent()) * scale * 0.8,
                _ => 0.,
            }
        } else {
            0.
        };
        let mut index = 0;
        let mut previous = None;
        for child in &e.children {
            match child {
                Node::Element(span) => {
                    characters |= self.text(span, paint, cursor, measure.as_deref_mut())?;
                    previous = None;
                }
                Node::Text(text) => {
                    for ch in text.chars() {
                        characters = true;
                        if measure.is_none() {
                            self.characters += 1;
                        }
                        if self.characters > 100000 {
                            return Err("SVG text exceeds glyph budget");
                        }
                        if index > 0 {
                            if let Some(x) = x.get(index) {
                                cursor.0 = *x;
                                previous = None;
                            }
                            if let Some(y) = y.get(index) {
                                cursor.1 = *y;
                                previous = None;
                            }
                        }
                        if self.fonts.is_empty() {
                            return Err("SVG text requires a supplied font");
                        }
                        let face = crate::font::select_face(
                            self.fonts,
                            &paint.font_family,
                            paint.bold,
                            paint.italic,
                            ch as u32,
                        );
                        let font = &self.fonts[face];
                        let glyph = font.glyph_index(ch as u32);
                        let scale = paint.font_size / f64::from(font.units_per_em());
                        if let Some((old_face, old_glyph)) = previous
                            && old_face == face
                            && !ch.is_whitespace()
                        {
                            cursor.0 +=
                                f64::from(font.kerning(old_glyph, glyph).unwrap_or(0)) * scale;
                        }
                        previous = if ch.is_whitespace() {
                            None
                        } else {
                            Some((face, glyph))
                        };
                        let advance = f64::from(font.advance(glyph)?) * scale;
                        self.charge(1)?;
                        if let Some((inverse, bounds)) = measure.as_deref_mut() {
                            let matrix = inverse.then(paint.matrix);
                            let top = cursor.1 + baseline_shift
                                - (f64::from(font.ascent()) * scale).round();
                            let bottom = cursor.1 + baseline_shift
                                - (f64::from(font.descent()) * scale).round();
                            for (x, y) in [
                                (cursor.0, top),
                                (cursor.0 + advance, top),
                                (cursor.0 + advance, bottom),
                                (cursor.0, bottom),
                            ]
                            .map(|(x, y)| matrix.point(x, y))
                            {
                                bounds[0] = bounds[0].min(x);
                                bounds[1] = bounds[1].min(y);
                                bounds[2] = bounds[2].max(x);
                                bounds[3] = bounds[3].max(y);
                            }
                            cursor.0 += advance;
                            index += 1;
                            continue;
                        }
                        let outline = match self.glyphs.entry((face, glyph)) {
                            std::collections::hash_map::Entry::Occupied(v) => v.into_mut(),
                            std::collections::hash_map::Entry::Vacant(v) => {
                                v.insert(font.outline(glyph)?)
                            }
                        };
                        let glyph_matrix = Matrix {
                            a: scale,
                            d: -scale,
                            e: cursor.0,
                            f: cursor.1 + baseline_shift,
                            ..Matrix::identity()
                        };
                        if (paint.stroke.is_some() || paint.stroke_gradient.is_some())
                            && paint.stroke_width > 0.
                        {
                            let paths = outline
                                .iter()
                                .map(|contour| {
                                    let edges =
                                        glyph_edges(std::slice::from_ref(contour), glyph_matrix);
                                    crate::path::Subpath {
                                        points: edges.into_iter().map(|edge| edge.0).collect(),
                                        closed: true,
                                        ..crate::path::Subpath::default()
                                    }
                                })
                                .collect::<Vec<_>>();
                            self.paths(&paths, paint)?;
                        } else {
                            let edges = glyph_edges(outline, paint.matrix.then(glyph_matrix));
                            self.fill(&edges, paint)?;
                        }
                        if paint.underline {
                            self.rect(
                                cursor.0,
                                cursor.1 + baseline_shift + paint.font_size * 0.1,
                                advance,
                                paint.font_size * 0.06,
                                paint,
                            )?;
                        }
                        if paint.strike {
                            self.rect(
                                cursor.0,
                                cursor.1 + baseline_shift - paint.font_size * 0.3,
                                advance,
                                paint.font_size * 0.06,
                                paint,
                            )?;
                        }
                        cursor.0 += advance;
                        index += 1;
                    }
                }
            }
        }
        if !characters {
            *cursor = start;
        }
        Ok(characters)
    }
    fn embedded_image(&mut self, e: &Element, paint: &Paint) -> Result<(), &'static str> {
        let (x, y, width, height) = (
            attribute(e, "x", 0.),
            attribute(e, "y", 0.),
            attribute(e, "width", 0.),
            attribute(e, "height", 0.),
        );
        if width <= 0. || height <= 0. {
            return Ok(());
        }
        let href = e
            .attribute("href")
            .or_else(|| e.attribute("xlink:href"))
            .ok_or("SVG image href missing")?;
        if href.is_empty() {
            return Ok(());
        }
        let image = crate::images::decode(href, &mut self.work, self.image_limit)?;
        let (mut sx, mut sy) = (width / image.width as f64, height / image.height as f64);
        let (mut dx, mut dy) = (x, y);
        let aspect = e
            .attribute("preserveAspectRatio")
            .unwrap_or("xMidYMid meet")
            .trim();
        let mut clips = self.clips.clone();
        for clip in &paint.viewport_clips {
            let mut edges = Vec::new();
            append_polygon(&mut edges, clip, Matrix::identity(), true);
            clips.push(Clip {
                edges,
                even_odd: false,
            });
        }
        if aspect != "none" {
            let mut parts = aspect.split_whitespace();
            let align = parts.next().unwrap_or("xMidYMid");
            let mode = parts.next().unwrap_or("meet");
            if parts.next().is_some() || !matches!(mode, "meet" | "slice") {
                return Err("unsupported SVG image aspect ratio");
            }
            let scale = if mode == "slice" {
                sx.max(sy)
            } else {
                sx.min(sy)
            };
            sx = scale;
            sy = scale;
            let (ax, ay) = match align {
                "xMinYMin" => (0., 0.),
                "xMidYMin" => (0.5, 0.),
                "xMaxYMin" => (1., 0.),
                "xMinYMid" => (0., 0.5),
                "xMidYMid" => (0.5, 0.5),
                "xMaxYMid" => (1., 0.5),
                "xMinYMax" => (0., 1.),
                "xMidYMax" => (0.5, 1.),
                "xMaxYMax" => (1., 1.),
                _ => return Err("unsupported SVG image aspect ratio"),
            };
            dx += (width - image.width as f64 * scale) * ax;
            dy += (height - image.height as f64 * scale) * ay;
            if mode == "slice" {
                let mut edges = Vec::new();
                append_polygon(
                    &mut edges,
                    &[
                        (x, y),
                        (x + width, y),
                        (x + width, y + height),
                        (x, y + height),
                    ],
                    paint.matrix,
                    true,
                );
                clips.push(Clip {
                    edges,
                    even_odd: false,
                });
            }
        }
        let matrix = paint.matrix.then(Matrix {
            a: sx,
            d: sy,
            e: dx,
            f: dy,
            ..Matrix::identity()
        });
        if let Some(pdf) = &mut self.pdf {
            return pdf.image(&image, matrix, paint.opacity, paint.blend, &clips);
        }
        let Ok(inverse) = matrix.inverse() else {
            return Ok(());
        };
        let corners = [
            (0., 0.),
            (image.width as f64, 0.),
            (image.width as f64, image.height as f64),
            (0., image.height as f64),
        ]
        .map(|(x, y)| matrix.point(x, y));
        let left = corners
            .iter()
            .map(|p| p.0)
            .fold(f64::INFINITY, f64::min)
            .floor()
            .clamp(0., self.image.width as f64) as usize;
        let right = corners
            .iter()
            .map(|p| p.0)
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil()
            .clamp(0., self.image.width as f64) as usize;
        let top = corners
            .iter()
            .map(|p| p.1)
            .fold(f64::INFINITY, f64::min)
            .floor()
            .clamp(0., self.image.height as f64) as usize;
        let bottom = corners
            .iter()
            .map(|p| p.1)
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil()
            .clamp(0., self.image.height as f64) as usize;
        self.charge(
            (right - left)
                .saturating_mul(bottom - top)
                .saturating_mul(4 + clips.iter().map(|clip| clip.edges.len()).sum::<usize>()),
        )?;
        let original = std::mem::replace(&mut self.clips, clips);
        for y in top..bottom {
            for x in left..right {
                let (px, py) = inverse.point(x as f64 + 0.5, y as f64 + 0.5);
                if px >= 0. && py >= 0. && px < image.width as f64 && py < image.height as f64 {
                    let (px, py) = (
                        (px - 0.5).clamp(0., (image.width - 1) as f64),
                        (py - 0.5).clamp(0., (image.height - 1) as f64),
                    );
                    let (ix, iy) = (px as usize, py as usize);
                    let (fx, fy) = (px - ix as f64, py - iy as f64);
                    let mut color = [0.; 4];
                    for (dx, dy, weight) in [
                        (0, 0, (1. - fx) * (1. - fy)),
                        (1, 0, fx * (1. - fy)),
                        (0, 1, (1. - fx) * fy),
                        (1, 1, fx * fy),
                    ] {
                        let p = image.pixels[(iy + dy).min(image.height - 1) * image.width
                            + (ix + dx).min(image.width - 1)];
                        let alpha = f64::from(p[3]) * weight;
                        for c in 0..3 {
                            color[c] += f64::from(p[c]) * alpha;
                        }
                        color[3] += alpha;
                    }
                    let rgba = if color[3] > 0. {
                        [
                            (color[0] / color[3]).round() as u8,
                            (color[1] / color[3]).round() as u8,
                            (color[2] / color[3]).round() as u8,
                            color[3].round() as u8,
                        ]
                    } else {
                        [0; 4]
                    };
                    if self
                        .clips
                        .iter()
                        .all(|clip| clip.contains(x as f64 + 0.5, y as f64 + 0.5))
                    {
                        self.blend(x, y, rgba, 1., paint.opacity, paint.blend);
                    }
                }
            }
        }
        self.clips = original;
        Ok(())
    }
    fn clip_shapes(
        &mut self,
        element: &Element,
        paint: &Paint,
        edges: &mut Vec<Edge>,
    ) -> Result<(), &'static str> {
        for child in &element.children {
            if let Node::Element(child) = child {
                self.charge(1)?;
                let child_paint = paint.apply(child)?;
                if !child_paint.visible {
                    continue;
                }
                if child.name.rsplit(':').next() == Some("g") {
                    self.clip_shapes(child, &child_paint, edges)?;
                } else {
                    for path in shape(child, &mut self.work)? {
                        append_polygon(edges, &path.points, child_paint.matrix, true);
                    }
                }
            }
        }
        Ok(())
    }
    fn element(&mut self, e: &Element, parent: &Paint, root: bool) -> Result<(), &'static str> {
        self.charge(1)?;
        let name = e.name.rsplit(':').next().unwrap_or(&e.name);
        if matches!(name, "defs" | "style" | "title" | "desc" | "metadata") {
            return Ok(());
        }
        let mut paint = parent.apply(e)?;
        if !paint.displayed
            || paint.opacity == 0.
            || (!paint.visible && !matches!(name, "svg" | "g" | "a" | "text" | "tspan"))
        {
            return Ok(());
        }
        if name == "svg" && !root && !paint.nested_viewport(e)? {
            return Ok(());
        }
        let clipped = paint.clip.is_some();
        if let Some(value) = &paint.clip {
            let id = value
                .strip_prefix("url(#")
                .and_then(|v| v.strip_suffix(')'))
                .ok_or("unsupported SVG clip reference")?;
            let definition = *self
                .definitions
                .get(id)
                .ok_or("SVG clip reference missing")?;
            if definition
                .attribute("clipPathUnits")
                .is_some_and(|v| v != "userSpaceOnUse")
            {
                return Err("unsupported SVG clip units");
            }
            let clip_paint = paint.apply(definition)?;
            let mut edges = Vec::new();
            self.clip_shapes(definition, &clip_paint, &mut edges)?;
            self.clips.push(Clip {
                edges,
                even_odd: false,
            });
        }
        let result = match name {
            "svg" | "g" | "a" => self.layer(paint.opacity, paint.blend, false, |canvas| {
                for node in &e.children {
                    if let Node::Element(child) = node {
                        canvas.element(child, &paint, false)?;
                    }
                }
                Ok(())
            }),
            "text" | "tspan" => self.text(e, parent, &mut (0.0, 0.0), None).map(|_| ()),
            "image" => self.embedded_image(e, &paint),
            _ => {
                let paths = shape(e, &mut self.work)?;
                if paint.fill_gradient.is_some() || paint.stroke_gradient.is_some() {
                    paint.object_bounds = Some(if name == "path" {
                        crate::path_bounds_transformed(
                            e.attribute("d").unwrap_or(""),
                            [1., 0., 0., 1., 0., 0.],
                            &mut self.work,
                        )?
                    } else {
                        let mut bounds = [
                            f64::INFINITY,
                            f64::INFINITY,
                            f64::NEG_INFINITY,
                            f64::NEG_INFINITY,
                        ];
                        for path in &paths {
                            for &(x, y) in &path.points {
                                self.charge(1)?;
                                bounds[0] = bounds[0].min(x);
                                bounds[1] = bounds[1].min(y);
                                bounds[2] = bounds[2].max(x);
                                bounds[3] = bounds[3].max(y);
                            }
                        }
                        bounds
                    });
                }
                self.paths(&paths, &paint)
            }
        };
        if clipped {
            self.clips.pop();
        }
        result
    }
}

pub fn render(svg: &str, options: Options<'_>) -> Result<Image, &'static str> {
    Ok(render_to(svg, options, None)?.0)
}
/// Render into the caller's aggregate work budget. A failed render consumes the
/// remaining allowance, so callers cannot recover work by retrying failed sprites.
pub fn render_budgeted(
    svg: &str,
    mut options: Options<'_>,
    remaining: &mut usize,
) -> Result<Image, &'static str> {
    options.max_operations = options.max_operations.min(*remaining);
    let allowance = options.max_operations;
    match render_to(svg, options, None) {
        Ok((image, _, work)) => {
            *remaining -= allowance - work;
            Ok(image)
        }
        Err(error) => {
            *remaining = 0;
            Err(error)
        }
    }
}
pub(crate) fn render_to(
    svg: &str,
    options: Options<'_>,
    pdf: Option<crate::pdf::Document>,
) -> Result<(Image, Option<crate::pdf::Document>, usize), &'static str> {
    if !options.scale.is_finite() || options.scale <= 0.0 {
        return Err("SVG scale must be positive and finite");
    }
    let mut remaining = options.max_operations;
    let mut root = xml::parse_with_budget(svg, &mut remaining)?;
    if root.name.rsplit(':').next() != Some("svg") {
        return Err("expected SVG root");
    }
    let width = root
        .attribute("width")
        .and_then(number)
        .ok_or("SVG width missing or invalid")?;
    let height = root
        .attribute("height")
        .and_then(number)
        .ok_or("SVG height missing or invalid")?;
    let viewport_width = width * options.scale;
    let viewport_height = height * options.scale;
    let width = viewport_width.round();
    let height = viewport_height.round();
    if width <= 0.0
        || height <= 0.0
        || width > 65535.0
        || height > 65535.0
        || width * height > options.max_pixels.min(32 * 1024 * 1024) as f64
    {
        return Err("SVG dimensions exceed pixel budget");
    }
    let image = Image {
        width: width as u32,
        height: height as u32,
        rgba: if pdf.is_some() {
            Vec::new()
        } else {
            vec![0; width as usize * height as usize * 4]
        },
    };
    let mut canvas = Canvas {
        fonts: &[],
        work: 1_000_000_000,
        definitions: HashMap::new(),
        clips: Vec::new(),
        pattern_depth: 0,
        pdf: None,
        image,
        glyphs: HashMap::new(),
        characters: 0,
        layer_pixels: 0,
        image_limit: 128 * 1024 * 1024,
    };
    canvas.pdf = pdf;
    if let Some(pdf) = &mut canvas.pdf {
        pdf.width = viewport_width;
        pdf.height = viewport_height;
    }
    canvas.fonts = options.fonts;
    canvas.image_limit = options.max_pixels.min(32 * 1024 * 1024).saturating_mul(4);
    canvas.work = remaining;
    fn collect<'a>(element: &'a Element, output: &mut HashMap<String, &'a Element>) {
        if let Some(id) = element.attribute("id") {
            output.insert(id.to_owned(), element);
        }
        for child in &element.children {
            if let Node::Element(child) = child {
                collect(child, output);
            }
        }
    }
    canvas.normalize_text(&mut root, false, true)?;
    collect(&root, &mut canvas.definitions);
    let mut paint = Paint::default();
    paint.matrix.a = options.scale;
    paint.matrix.d = options.scale;
    paint.export_scale = options.scale;
    paint.view_box(
        &root,
        viewport_width / options.scale,
        viewport_height / options.scale,
    )?;
    canvas.element(&root, &paint, true)?;
    Ok((canvas.image, canvas.pdf, canvas.work))
}

fn shape(e: &Element, work: &mut usize) -> Result<Vec<crate::path::Subpath>, &'static str> {
    use crate::path::Subpath;
    let n = |name, default| attribute(e, name, default);
    let name = e.name.rsplit(':').next().unwrap_or(&e.name);
    let (points, closed) = match name {
        "path" => return crate::path::parse(e.attribute("d").unwrap_or(""), 0.02, work, true),
        "rect" => {
            let (x, y, w, h) = (n("x", 0.), n("y", 0.), n("width", 0.), n("height", 0.));
            if w <= 0. || h <= 0. {
                return Ok(Vec::new());
            }
            let rx = n("rx", n("ry", 0.)).clamp(0., w / 2.);
            let ry = n("ry", n("rx", 0.)).clamp(0., h / 2.);
            if rx > 0. && ry > 0. {
                let (right, bottom) = (x + w, y + h);
                let d = format!(
                    "M{} {y}H{}A{rx} {ry} 0 0 1 {right} {}V{}A{rx} {ry} 0 0 1 {} {bottom}H{}A{rx} {ry} 0 0 1 {x} {}V{}A{rx} {ry} 0 0 1 {} {y}Z",
                    x + rx,
                    right - rx,
                    y + ry,
                    bottom - ry,
                    right - rx,
                    x + rx,
                    bottom - ry,
                    y + ry,
                    x + rx
                );
                return crate::path::parse(&d, 0.02, work, false);
            }
            (vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)], true)
        }
        "line" => (
            vec![(n("x1", 0.), n("y1", 0.)), (n("x2", 0.), n("y2", 0.))],
            false,
        ),
        "polyline" | "polygon" => {
            let values = numbers(e.attribute("points").unwrap_or(""))?;
            if values.len() % 2 != 0 {
                return Err("invalid SVG polygon");
            }
            (
                values
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|p| (p[0], p[1]))
                    .collect(),
                name == "polygon",
            )
        }
        "circle" | "ellipse" => {
            let (cx, cy) = (n("cx", 0.), n("cy", 0.));
            let (rx, ry) = if name == "circle" {
                let r = n("r", 0.);
                (r, r)
            } else {
                (n("rx", 0.), n("ry", 0.))
            };
            if rx <= 0. || ry <= 0. {
                return Ok(Vec::new());
            }
            (
                (0..128)
                    .map(|i| {
                        let (s, c) = (i as f64 * std::f64::consts::TAU / 128.).sin_cos();
                        (cx + rx * c, cy + ry * s)
                    })
                    .collect(),
                true,
            )
        }
        _ => return Err("unsupported SVG drawing element"),
    };
    *work = work
        .checked_sub(points.len())
        .ok_or("SVG operation limit exceeded")?;
    Ok(vec![Subpath {
        points,
        closed,
        ..Subpath::default()
    }])
}

fn append_polygon(edges: &mut Vec<Edge>, points: &[(f64, f64)], matrix: Matrix, positive: bool) {
    if points.len() < 3 {
        return;
    }
    let area: f64 = (0..points.len())
        .map(|i| {
            let a = points[i];
            let b = points[(i + 1) % points.len()];
            a.0 * b.1 - b.0 * a.1
        })
        .sum();
    for i in 0..points.len() {
        let i = if positive && area < 0. {
            points.len() - 1 - i
        } else {
            i
        };
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        let (a, b) = (matrix.point(a.0, a.1), matrix.point(b.0, b.1));
        if positive && area < 0. {
            edge(edges, b, a);
        } else {
            edge(edges, a, b);
        }
    }
}

fn stroke_path(edges: &mut Vec<Edge>, path: &crate::path::Subpath, paint: &Paint) {
    let points = &path.points;
    if points.len() < 2 {
        return;
    }
    let half = paint.stroke_width / 2.;
    let mut segments = Vec::new();
    let first = points.windows(2).position(|p| p[0] != p[1]);
    let last = points.windows(2).rposition(|p| p[0] != p[1]);
    for i in 0..points.len() - usize::from(!path.closed) {
        let (a, b) = (points[i], points[(i + 1) % points.len()]);
        let length = (b.0 - a.0).hypot(b.1 - a.1);
        if length == 0. {
            continue;
        }
        let t = ((b.0 - a.0) / length, (b.1 - a.1) / length);
        let n = (-t.1 * half, t.0 * half);
        let direction = |endpoint: usize, applies: bool| {
            let (x, y) = path.tangents[endpoint];
            let length = x.hypot(y);
            if !path.closed && applies && length > 0. {
                (x / length, y / length)
            } else {
                t
            }
        };
        let start_t = direction(0, Some(i) == first);
        let end_t = direction(1, Some(i) == last);
        let start_n = (-start_t.1 * half, start_t.0 * half);
        let end_n = (-end_t.1 * half, end_t.0 * half);
        append_polygon(
            edges,
            &[
                (a.0 + start_n.0, a.1 + start_n.1),
                (a.0 - start_n.0, a.1 - start_n.1),
                (b.0 - end_n.0, b.1 - end_n.1),
                (b.0 + end_n.0, b.1 + end_n.1),
            ],
            paint.matrix,
            true,
        );
        if !path.closed && paint.linecap == "square" {
            // Extend the exact endpoint cross-section, not the slanted edge
            // connecting it to the next flattened curve sample.
            for (center, tangent, normal, endpoint, sign) in [
                (a, start_t, start_n, first, -1.),
                (b, end_t, end_n, last, 1.),
            ] {
                if Some(i) == endpoint {
                    let tip = (
                        center.0 + sign * tangent.0 * half,
                        center.1 + sign * tangent.1 * half,
                    );
                    append_polygon(
                        edges,
                        &[
                            (center.0 + normal.0, center.1 + normal.1),
                            (center.0 - normal.0, center.1 - normal.1),
                            (tip.0 - normal.0, tip.1 - normal.1),
                            (tip.0 + normal.0, tip.1 + normal.1),
                        ],
                        paint.matrix,
                        true,
                    );
                }
            }
        }
        segments.push((a, b, t, n));
    }
    let disk = |edges: &mut Vec<Edge>, center: (f64, f64)| {
        let points: Vec<_> = (0..32)
            .map(|i| {
                let (s, c) = (i as f64 * std::f64::consts::TAU / 32.).sin_cos();
                (center.0 + half * c, center.1 + half * s)
            })
            .collect();
        append_polygon(edges, &points, paint.matrix, true);
    };
    if !path.closed && paint.linecap == "round" {
        disk(edges, points[0]);
        disk(edges, *points.last().unwrap());
    }
    if segments.is_empty() {
        return;
    }
    for i in 0..segments.len() - usize::from(!path.closed) {
        let (_, center, t, n) = segments[i];
        let (_, _, u, m) = segments[(i + 1) % segments.len()];
        let cross = t.0 * u.1 - t.1 * u.0;
        let dot = t.0 * u.0 + t.1 * u.1;
        if paint.linejoin == "round" && dot < 0. && cross.abs() < 1e-12 {
            disk(edges, center);
            continue;
        }
        if cross.abs() < 1e-12 {
            continue;
        }
        let sign = if cross > 0. { -1. } else { 1. };
        let a = (center.0 + sign * n.0, center.1 + sign * n.1);
        let b = (center.0 + sign * m.0, center.1 + sign * m.1);
        if paint.linejoin == "round" {
            // Only the outside sector is a join. A full disk at each flattened
            // curve sample would extend beyond the curve's endpoint cap plane.
            let sweep = cross.atan2(dot);
            let start = (sign * n.1).atan2(sign * n.0);
            let steps = (sweep.abs() * 32. / std::f64::consts::TAU).ceil() as usize;
            let mut sector = Vec::with_capacity(steps + 2);
            sector.push(center);
            for step in 0..=steps {
                let (s, c) = (start + sweep * step as f64 / steps as f64).sin_cos();
                sector.push((center.0 + half * c, center.1 + half * s));
            }
            append_polygon(edges, &sector, paint.matrix, true);
            continue;
        }
        let offset = ((b.0 - a.0) * u.1 - (b.1 - a.1) * u.0) / cross;
        let intersection = (a.0 + offset * t.0, a.1 + offset * t.1);
        if paint.linejoin == "miter"
            && (intersection.0 - center.0).hypot(intersection.1 - center.1)
                <= paint.miterlimit * half
        {
            append_polygon(edges, &[a, intersection, b, center], paint.matrix, true);
        } else {
            append_polygon(edges, &[a, b, center], paint.matrix, true);
        }
    }
}

fn dashed(
    path: &crate::path::Subpath,
    pattern: &[f64],
    offset: f64,
    work: &mut usize,
) -> Result<Vec<crate::path::Subpath>, &'static str> {
    use crate::path::Subpath;
    if path.points.len() < 2 {
        return Ok(Vec::new());
    }
    let total = pattern.iter().sum::<f64>();
    if !total.is_finite() {
        return Err("SVG dash pattern exceeds numeric range");
    }
    let mut offset = offset.rem_euclid(total);
    let mut index = 0;
    while offset >= pattern[index] {
        offset -= pattern[index];
        index = (index + 1) % pattern.len();
    }
    let mut remaining = pattern[index] - offset;
    let mut result = Vec::new();
    let mut points = Vec::new();
    let mut tangents = [(0., 0.); 2];
    let first = path.points.windows(2).position(|p| p[0] != p[1]);
    let last = path.points.windows(2).rposition(|p| p[0] != p[1]);
    for i in 0..path.points.len() - usize::from(!path.closed) {
        let (a, b) = (path.points[i], path.points[(i + 1) % path.points.len()]);
        let length = (b.0 - a.0).hypot(b.1 - a.1);
        let mut position = 0.;
        while position < length {
            *work = work
                .checked_sub(1)
                .ok_or("SVG dash operation limit exceeded")?;
            let step = remaining.min(length - position);
            let start = (
                a.0 + (b.0 - a.0) * position / length,
                a.1 + (b.1 - a.1) * position / length,
            );
            let end = (
                a.0 + (b.0 - a.0) * (position + step) / length,
                a.1 + (b.1 - a.1) * (position + step) / length,
            );
            if index % 2 == 0 && step > 0. {
                if points.is_empty() {
                    points.push(start);
                    tangents[0] = if !path.closed && Some(i) == first && position == 0. {
                        path.tangents[0]
                    } else {
                        (0., 0.)
                    };
                }
                points.push(end);
                tangents[1] = if !path.closed && Some(i) == last && step == length - position {
                    path.tangents[1]
                } else {
                    (0., 0.)
                };
            }
            position += step;
            remaining -= step;
            if remaining <= f64::EPSILON {
                if !points.is_empty() {
                    result.push(Subpath {
                        points: std::mem::take(&mut points),
                        closed: false,
                        tangents,
                    });
                }
                index = (index + 1) % pattern.len();
                remaining = pattern[index];
            }
        }
    }
    if !points.is_empty() {
        result.push(Subpath {
            points,
            closed: false,
            tangents,
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stroke_polygons_keep_connected_contours_when_reversing_winding() {
        for points in [
            [(0., 0.), (10., 0.), (10., 10.), (0., 10.)],
            [(0., 0.), (0., 10.), (10., 10.), (10., 0.)],
        ] {
            let mut edges = Vec::new();
            append_polygon(&mut edges, &points, Matrix::identity(), true);
            assert_eq!(edges.len(), 4);
            // Raster winding can use unordered edges, but the vector PDF
            // path writer requires each polygon to remain one closed contour.
            for i in 0..edges.len() {
                assert_eq!(edges[i].1, edges[(i + 1) % edges.len()].0);
            }
            let area: f64 = edges.iter().map(|&(a, b)| a.0 * b.1 - b.0 * a.1).sum();
            assert!(area > 0.);
        }
    }

    #[test]
    fn opacity_layers_bound_nested_memory_and_sibling_work() {
        let mut canvas = Canvas {
            fonts: &[],
            work: 1_000_000_000,
            definitions: HashMap::new(),
            clips: Vec::new(),
            pattern_depth: 0,
            pdf: None,
            image: Image {
                width: 1,
                height: 1,
                rgba: vec![0; 4],
            },
            glyphs: HashMap::new(),
            characters: 0,
            layer_pixels: 64 * 1024 * 1024 - 1,
            image_limit: 128 * 1024 * 1024,
        };
        let error = "SVG opacity layers exceed pixel budget";
        assert_eq!(
            canvas.layer(0.5, Blend::Normal, false, |c| c.layer(
                0.5,
                Blend::Normal,
                false,
                |_| Ok(())
            )),
            Err(error)
        );
        assert_eq!(canvas.image.rgba, vec![0; 4]);
        canvas.layer_pixels = 64 * 1024 * 1024 - 1;
        assert!(canvas.layer(0.5, Blend::Normal, false, |_| Ok(())).is_ok());
        assert_eq!(
            canvas.layer(0.5, Blend::Normal, false, |_| Ok(())),
            Err(error)
        );
        assert!(canvas.layer(1.0, Blend::Normal, false, |_| Ok(())).is_ok());
        assert_eq!(
            canvas.layer(1.0, Blend::Multiply, false, |_| Ok(())),
            Err(error)
        );
    }
}
