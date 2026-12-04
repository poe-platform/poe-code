//! DrawingML paths and text regions, in points. Presets and guide semantics are
//! ported from Apache POI (Apache-2.0); see LICENSE.ApachePOI and NOTICE.ApachePOI.
use crate::xml::{self, Element, Node};
use document_ast_rust::vector::{FillRule, Path, PathSegment};
use std::collections::BTreeMap;
use std::sync::OnceLock;

#[path = "geometry_ends.rs"]
mod ends;
pub use ends::line_ends;

#[path = "geometry_compound.rs"]
mod compound;
pub use compound::{compound_line, stroke_outline};

const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fill {
    None,
    Normal,
    Lighten,
    LightenLess,
    Darken,
    DarkenLess,
}

#[derive(Clone, Debug)]
pub struct PaintedPath {
    pub path: Path,
    pub fill: Fill,
    pub stroke: bool,
}

#[derive(Clone, Debug)]
pub struct Geometry {
    pub paths: Vec<PaintedPath>,
    /// Left, top, right, bottom of the shape's text region, before body insets.
    pub text_bounds: [f64; 4],
    /// Conservative left/top/right/bottom including curves and text outside the anchor.
    pub bounds: [f64; 4],
}

fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    let Some(next) = work.checked_sub(amount) else {
        *work = 0;
        return Err("Drawing geometry exceeds its work limit".into());
    };
    *work = next;
    Ok(())
}
fn local(node: &Element) -> &str {
    node.tag.rsplit(':').next().unwrap_or("")
}
fn attr<'a>(node: &'a Element, key: &str) -> Option<&'a str> {
    node.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn required<'a>(node: &'a Element, key: &str) -> Result<&'a str, String> {
    attr(node, key).ok_or_else(|| format!("Missing drawing geometry attribute: {key}"))
}
fn children(node: &Element) -> impl Iterator<Item = &Element> {
    node.children.iter().filter_map(|n| match n {
        Node::Element(e) if e.namespace == MAIN => Some(e),
        _ => None,
    })
}
fn child<'a>(node: &'a Element, name: &str) -> Option<&'a Element> {
    children(node).find(|e| local(e) == name)
}
fn finite(value: f64) -> Result<f64, String> {
    if value.is_finite() {
        Ok(value)
    } else {
        Err("Drawing geometry exceeds numeric limits".into())
    }
}

fn coordinate(value: f64) -> Result<f64, String> {
    if finite(value)?.abs() <= 1e6 {
        Ok(value)
    } else {
        Err("Drawing geometry coordinate limit exceeded".into())
    }
}

fn presets() -> Result<&'static BTreeMap<String, Element>, String> {
    static PRESETS: OnceLock<Result<BTreeMap<String, Element>, String>> = OnceLock::new();
    PRESETS
        .get_or_init(|| {
            // Fixed, trusted program data; parse once, and retain only the 187 definitions.
            let doc = xml::parse(include_str!("presetShapeDefinitions.xml"), None, None)?;
            let mut root = doc
                .nodes
                .into_iter()
                .find_map(|n| match n {
                    Node::Element(e) => Some(e),
                    _ => None,
                })
                .ok_or("Missing preset definitions")?;
            Ok(std::mem::take(&mut root.children)
                .into_iter()
                .filter_map(|n| match n {
                    Node::Element(e) => Some((e.tag.clone(), e)),
                    _ => None,
                })
                .collect())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Names of the bundled DrawingML preset geometries, in stable order.
pub fn preset_names() -> Result<impl Iterator<Item = &'static str>, String> {
    Ok(presets()?.keys().map(String::as_str))
}

struct Guides {
    values: BTreeMap<String, f64>,
    width: f64,
    height: f64,
}
impl Guides {
    fn value(&self, token: &str) -> Result<f64, String> {
        let token = token.trim();
        if let Some(value) = self.values.get(token) {
            return Ok(*value);
        }
        if let Ok(value) = token.parse::<f64>() {
            return finite(value);
        }
        let value = match token {
            "l" | "t" => 0.,
            "w" | "r" => self.width,
            "h" | "b" => self.height,
            "hc" => self.width / 2.,
            "vc" => self.height / 2.,
            "ss" => self.width.min(self.height),
            "ls" => self.width.max(self.height),
            "cd2" => 10800000.,
            "cd4" => 5400000.,
            "cd8" => 2700000.,
            "3cd4" => 16200000.,
            "3cd8" => 8100000.,
            "5cd8" => 13500000.,
            "7cd8" => 18900000.,
            _ => {
                for (prefix, size) in [
                    ("wd", self.width),
                    ("hd", self.height),
                    ("ssd", self.width.min(self.height)),
                ] {
                    if let Some(divisor) = token
                        .strip_prefix(prefix)
                        .and_then(|s| s.parse::<u32>().ok())
                        .filter(|n| *n > 0)
                    {
                        return Ok(size / divisor as f64);
                    }
                }
                return Err("Unknown drawing geometry guide".into());
            }
        };
        Ok(value)
    }
    fn formula(&self, formula: &str, work: &mut usize) -> Result<f64, String> {
        pay(work, formula.len().saturating_add(128))?;
        let mut tokens = formula.split_ascii_whitespace();
        let op = tokens.next().ok_or("Empty drawing geometry formula")?;
        let mut args = [0.; 3];
        let mut count = 0;
        for token in tokens {
            if count == args.len() {
                return Err("Too many drawing geometry operands".into());
            }
            args[count] = self.value(token)?;
            count += 1;
        }
        let radians = |angle: f64| (angle / 60000.).to_radians();
        finite(match (op, &args[..count]) {
            ("val", [x]) => *x,
            ("+-", [x, y, z]) => x + y - z,
            ("*/", [x, y, z]) => {
                if *z == 0. {
                    0.
                } else {
                    x * y / z
                }
            }
            ("+/", [x, y, z]) => {
                if *z == 0. {
                    0.
                } else {
                    (x + y) / z
                }
            }
            ("?:", [x, y, z]) => {
                if *x > 0. {
                    *y
                } else {
                    *z
                }
            }
            ("abs", [x]) => x.abs(),
            ("min", [x, y]) => x.min(*y),
            ("max", [x, y]) => x.max(*y),
            ("pin", [x, y, z]) => x.max(y.min(*z)),
            ("sqrt", [x]) => x.sqrt(),
            ("mod", [x, y, z]) => x.hypot(*y).hypot(*z),
            ("at2", [x, y]) => y.atan2(*x).to_degrees() * 60000.,
            ("sin", [x, y]) => x * radians(*y).sin(),
            ("cos", [x, y]) => x * radians(*y).cos(),
            ("tan", [x, y]) => x * radians(*y).tan(),
            ("cat2", [x, y, z]) => x * z.atan2(*y).cos(),
            ("sat2", [x, y, z]) => x * z.atan2(*y).sin(),
            _ => return Err("Unsupported drawing geometry formula".into()),
        })
    }
    fn read(
        &mut self,
        list: Option<&Element>,
        overrides: Option<&Element>,
        work: &mut usize,
    ) -> Result<(), String> {
        let mut authored = BTreeMap::new();
        if let Some(list) = overrides {
            for guide in children(list).filter(|e| local(e) == "gd") {
                let name = required(guide, "name")?;
                let formula = required(guide, "fmla")?;
                pay(
                    work,
                    name.len().saturating_add(formula.len()).saturating_add(128),
                )?;
                authored.insert(name, formula);
            }
        }
        if let Some(list) = list {
            for guide in children(list).filter(|e| local(e) == "gd") {
                let name = required(guide, "name")?;
                pay(work, name.len().saturating_add(128))?;
                let formula = authored
                    .get(name)
                    .copied()
                    .unwrap_or(required(guide, "fmla")?);
                let value = self.formula(formula, work)?;
                self.values.insert(name.into(), value);
            }
        }
        Ok(())
    }
}

/// Evaluate a preset or custom DrawingML geometry. Dimensions and output are in
/// points. XML stays immutable; callers own theme paint, outlines and transforms.
pub fn read(
    source: &Element,
    width: f64,
    height: f64,
    work: &mut usize,
) -> Result<Geometry, String> {
    pay(work, 512)?;
    if coordinate(width)? < 0. || coordinate(height)? < 0. {
        return Err("Invalid drawing geometry size".into());
    }
    if source.namespace != MAIN {
        return Err("Invalid drawing geometry namespace".into());
    }
    let (geometry, overrides) = match local(source) {
        "custGeom" => (source, None),
        "prstGeom" => {
            let name = required(source, "prst")?;
            pay(work, name.len())?;
            (
                presets()?
                    .get(name)
                    .ok_or("Unknown drawing preset geometry")?,
                child(source, "avLst"),
            )
        }
        _ => return Err("Unsupported drawing geometry".into()),
    };
    let mut guides = Guides {
        values: BTreeMap::new(),
        width: finite(width * 12700.)?,
        height: finite(height * 12700.)?,
    };
    guides.read(child(geometry, "avLst"), overrides, work)?;
    guides.read(child(geometry, "gdLst"), None, work)?;
    let text_bounds = if let Some(rect) = child(geometry, "rect") {
        let mut values = [0.; 4];
        for (i, key) in ["l", "t", "r", "b"].into_iter().enumerate() {
            let token = required(rect, key)?;
            pay(work, token.len().saturating_add(64))?;
            values[i] = coordinate(guides.value(token)? / 12700.)?;
        }
        values
    } else {
        [0., 0., width, height]
    };
    let list = child(geometry, "pathLst").ok_or("Drawing geometry has no paths")?;
    let mut paths = Vec::new();
    for source in children(list).filter(|e| local(e) == "path") {
        pay(work, 256)?;
        let scale = |key, dimension| -> Result<f64, String> {
            let Some(value) = attr(source, key) else {
                // Without a path coordinate space, DrawingML uses EMUs directly,
                // including when the shape has a zero-height or zero-width axis.
                return Ok(1. / 12700.);
            };
            let size = finite(
                value
                    .parse::<f64>()
                    .map_err(|_| "Invalid path coordinate size")?,
            )?;
            if size <= 0. {
                return Err("Path coordinate size must be positive".into());
            }
            Ok(dimension / size)
        };
        let scales = [scale("w", width)?, scale("h", height)?];
        let fill = match attr(source, "fill").unwrap_or("norm") {
            "norm" => Fill::Normal,
            "none" => Fill::None,
            "lighten" => Fill::Lighten,
            "lightenLess" => Fill::LightenLess,
            "darken" => Fill::Darken,
            "darkenLess" => Fill::DarkenLess,
            _ => return Err("Invalid drawing path fill".into()),
        };
        let stroke = match attr(source, "stroke").unwrap_or("1") {
            "0" | "false" => false,
            "1" | "true" => true,
            _ => return Err("Invalid drawing path stroke".into()),
        };
        let mut path = Path {
            rule: FillRule::EvenOdd,
            ..Path::default()
        };
        let mut pen = [0.; 2];
        let mut start = pen;
        let mut begun = false;
        for command in children(source) {
            pay(work, 256)?;
            let kind = local(command);
            if !begun && kind != "moveTo" {
                return Err("Drawing path must start with moveTo".into());
            }
            let mut points = Vec::new();
            for point in children(command).filter(|e| local(e) == "pt") {
                pay(work, 128)?;
                if points.len() == 3 {
                    return Err("Too many drawing path points".into());
                }
                let [x, y] = [required(point, "x")?, required(point, "y")?];
                pay(work, x.len().saturating_add(y.len()))?;
                points.push([guides.value(x)?, guides.value(y)?]);
            }
            match (kind, points.as_slice()) {
                ("moveTo", [p]) => {
                    pen = *p;
                    start = *p;
                    begun = true;
                    path.segments.push(PathSegment::MoveTo(*p));
                }
                ("lnTo", [p]) => {
                    pen = *p;
                    path.segments.push(PathSegment::LineTo(*p));
                }
                ("cubicBezTo", [a, b, p]) => {
                    pen = *p;
                    path.segments
                        .push(PathSegment::CurveTo([a[0], a[1], b[0], b[1], p[0], p[1]]));
                }
                ("quadBezTo", [a, p]) => {
                    path.segments.push(PathSegment::CurveTo([
                        pen[0] + 2. / 3. * (a[0] - pen[0]),
                        pen[1] + 2. / 3. * (a[1] - pen[1]),
                        p[0] + 2. / 3. * (a[0] - p[0]),
                        p[1] + 2. / 3. * (a[1] - p[1]),
                        p[0],
                        p[1],
                    ]));
                    pen = *p;
                }
                ("arcTo", []) => {
                    let mut values = [0.; 4];
                    for (i, key) in ["wR", "hR", "stAng", "swAng"].into_iter().enumerate() {
                        let token = required(command, key)?;
                        pay(work, token.len().saturating_add(64))?;
                        values[i] = guides.value(token)?;
                    }
                    arc(
                        &mut path,
                        &mut pen,
                        values[0],
                        values[1],
                        values[2] / 60000.,
                        values[3] / 60000.,
                        work,
                    )?;
                }
                ("close", []) => {
                    path.segments.push(PathSegment::Close);
                    pen = start;
                }
                _ => return Err("Unsupported or malformed drawing path command".into()),
            }
        }
        if !begun {
            return Err("Drawing path has no commands".into());
        }
        for segment in &mut path.segments {
            let values: &mut [f64] = match segment {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                PathSegment::Close => continue,
            };
            for (i, value) in values.iter_mut().enumerate() {
                *value = coordinate(*value * scales[i % 2])?;
            }
        }
        paths.push(PaintedPath { path, fill, stroke });
    }
    if paths.is_empty() {
        return Err("Drawing geometry has no paths".into());
    }
    let mut bounds = [
        0f64.min(text_bounds[0]),
        0f64.min(text_bounds[1]),
        width.max(text_bounds[2]),
        height.max(text_bounds[3]),
    ];
    for path in &paths {
        for segment in &path.path.segments {
            pay(work, 64)?;
            let points: &[f64] = match segment {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                PathSegment::Close => continue,
            };
            for point in points.chunks_exact(2) {
                for axis in 0..2 {
                    bounds[axis] = bounds[axis].min(point[axis]);
                    bounds[axis + 2] = bounds[axis + 2].max(point[axis]);
                }
            }
        }
    }
    Ok(Geometry {
        paths,
        text_bounds,
        bounds,
    })
}

fn arc(
    path: &mut Path,
    pen: &mut [f64; 2],
    rx: f64,
    ry: f64,
    angle: f64,
    sweep: f64,
    work: &mut usize,
) -> Result<(), String> {
    if rx < 0. || ry < 0. || sweep.abs() > 360. {
        return Err("Invalid drawing arc radii or sweep".into());
    }
    if rx == 0. || ry == 0. || sweep == 0. {
        return Ok(());
    }
    // DrawingML radial angles differ from ellipse parameter angles. This is
    // POI's inverse-angle construction, expressed as bounded cubic segments.
    let param = |angle: f64| {
        let (s, c) = angle.to_radians().sin_cos();
        (rx * s).atan2(ry * c)
    };
    let from = param(angle);
    let raw = param(angle + sweep) - from;
    let tau = std::f64::consts::TAU;
    let delta = if sweep.abs() == 360. {
        sweep.signum() * tau
    } else if sweep > 0. {
        raw.rem_euclid(tau)
    } else {
        -(-raw).rem_euclid(tau)
    };
    let center = [pen[0] - rx * from.cos(), pen[1] - ry * from.sin()];
    let count = (delta.abs() / std::f64::consts::FRAC_PI_2).ceil().max(1.) as usize;
    for i in 0..count {
        pay(work, 256)?;
        let a = from + delta * i as f64 / count as f64;
        let b = from + delta * (i + 1) as f64 / count as f64;
        let k = 4. / 3. * ((b - a) / 4.).tan();
        let end = [center[0] + rx * b.cos(), center[1] + ry * b.sin()];
        path.segments.push(PathSegment::CurveTo([
            center[0] + rx * (a.cos() - k * a.sin()),
            center[1] + ry * (a.sin() + k * a.cos()),
            center[0] + rx * (b.cos() + k * b.sin()),
            center[1] + ry * (b.sin() - k * b.cos()),
            end[0],
            end[1],
        ]));
        *pen = end;
    }
    Ok(())
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;
