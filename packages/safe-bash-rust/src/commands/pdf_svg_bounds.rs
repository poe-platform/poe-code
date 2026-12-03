//! Object geometry for SVG mask units and filter regions (stroke is excluded).
use super::*;
type Matrix = [f64; 6];
fn point(m: Matrix, [x, y]: [f64; 2]) -> [f64; 2] {
    [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}
pub(super) fn matrix(ops: &[String], mut m: Matrix) -> Result<Matrix, String> {
    for op in ops {
        let Some(values) = op.strip_suffix(" cm") else {
            continue;
        };
        let n = svg_numbers(values)?;
        m = [
            m[0] * n[0] + m[2] * n[1],
            m[1] * n[0] + m[3] * n[1],
            m[0] * n[2] + m[2] * n[3],
            m[1] * n[2] + m[3] * n[3],
            m[0] * n[4] + m[2] * n[5] + m[4],
            m[1] * n[4] + m[3] * n[5] + m[5],
        ];
    }
    if m.iter().all(|v| v.is_finite()) {
        Ok(m)
    } else {
        Err("SVG bounds exceed numeric range".into())
    }
}
pub(super) fn union(out: &mut Option<[f64; 4]>, value: [f64; 4]) {
    *out = Some(out.map_or(value, |b| {
        [
            b[0].min(value[0]),
            b[1].min(value[1]),
            b[2].max(value[2]),
            b[3].max(value[3]),
        ]
    }));
}
fn add(out: &mut Option<[f64; 4]>, p: [f64; 2]) {
    union(out, [p[0], p[1], p[0], p[1]]);
}
fn rectangle(out: &mut Option<[f64; 4]>, b: [f64; 4], m: Matrix) {
    for p in [[b[0], b[1]], [b[0], b[3]], [b[2], b[1]], [b[2], b[3]]] {
        add(out, point(m, p));
    }
}
pub(super) fn path(ops: &[String], m: Matrix) -> Result<Option<[f64; 4]>, String> {
    let mut out = None;
    let mut current = [0., 0.];
    let mut start = current;
    for op in ops {
        if op == "h" {
            add(&mut out, start);
            current = start;
            continue;
        }
        let (values, command) = op.rsplit_once(' ').ok_or("Invalid SVG bounds path")?;
        let v = svg_numbers(values)?;
        match command {
            "m" | "l" => {
                current = point(m, [v[0], v[1]]);
                if command == "m" {
                    start = current;
                }
                add(&mut out, current);
            }
            "re" => {
                rectangle(&mut out, [v[0], v[1], v[0] + v[2], v[1] + v[3]], m);
            }
            "c" => {
                let p = [
                    current,
                    point(m, [v[0], v[1]]),
                    point(m, [v[2], v[3]]),
                    point(m, [v[4], v[5]]),
                ];
                add(&mut out, p[0]);
                add(&mut out, p[3]);
                for axis in 0..2 {
                    let [a, b, c, d] = p.map(|p| p[axis]);
                    let qa = -a + 3. * b - 3. * c + d;
                    let qb = 2. * (a - 2. * b + c);
                    let qc = b - a;
                    let mut roots = Vec::new();
                    if qa.abs() < 1e-12 {
                        if qb.abs() > 1e-12 {
                            roots.push(-qc / qb);
                        }
                    } else {
                        let disc = qb * qb - 4. * qa * qc;
                        if disc >= 0. {
                            roots.push((-qb + disc.sqrt()) / (2. * qa));
                            roots.push((-qb - disc.sqrt()) / (2. * qa));
                        }
                    }
                    for t in roots.into_iter().filter(|t| *t > 0. && *t < 1.) {
                        let u = 1. - t;
                        add(
                            &mut out,
                            [0, 1].map(|i| {
                                u * u * u * p[0][i]
                                    + 3. * u * u * t * p[1][i]
                                    + 3. * u * t * t * p[2][i]
                                    + t * t * t * p[3][i]
                            }),
                        );
                    }
                }
                current = p[3];
            }
            _ => return Err("Unsupported SVG bounds path".into()),
        }
    }
    Ok(out)
}
pub(super) fn node(
    node: &SvgEl,
    viewport: [f64; 2],
    definitions: &BTreeMap<String, &SvgEl>,
    fonts: &mut text::Fonts,
    work: &mut usize,
) -> Result<Option<[f64; 4]>, String> {
    fn visit(
        node: &SvgEl,
        mut viewport: [f64; 2],
        definitions: &BTreeMap<String, &SvgEl>,
        fonts: &mut text::Fonts,
        work: &mut usize,
        mut m: Matrix,
        preserve: bool,
        depth: usize,
        active: &mut Vec<*const SvgEl>,
    ) -> Result<Option<[f64; 4]>, String> {
        *work = work.checked_sub(256).ok_or("SVG geometry exceeds limit")?;
        if depth > 128 {
            return Err("SVG geometry reference nesting exceeds limit".into());
        }
        let a = attributes(node);
        let name = node.name.rsplit(':').next().unwrap_or(&node.name);
        if a.get("display").is_some_and(|v| v == "none")
            || matches!(
                name,
                "defs"
                    | "mask"
                    | "filter"
                    | "title"
                    | "desc"
                    | "metadata"
                    | "clipPath"
                    | "linearGradient"
                    | "radialGradient"
                    | "stop"
            )
        {
            return Ok(None);
        }
        let preserve = match a.get("space").map(String::as_str) {
            Some("preserve") => true,
            Some("default") => false,
            _ => preserve,
        };
        let mut ops = Vec::new();
        if let Some(tf) = a.get("transform") {
            transforms(tf, &mut ops)?;
        }
        if name == "svg" {
            let x = length(a.get("x"), 0., viewport[0])?;
            let y = length(a.get("y"), 0., viewport[1])?;
            let w = length(a.get("width"), viewport[0], viewport[0])?;
            let h = length(a.get("height"), viewport[1], viewport[1])?;
            ops.push(op(&[1., 0., 0., 1., x, y], "cm"));
            let vb = a.get("viewBox").map(|v| svg_numbers(v)).transpose()?;
            viewport = view_box_transform(vb.as_deref(), &a, [w, h], &mut ops)?;
        }
        m = matrix(&ops, m)?;
        let mut result = None;
        if let Some(ops) = shape_path(name, &a, viewport, work)? {
            result = path(&ops, m)?;
        } else if name == "text" {
            if let Some(b) = text::paint_tree(
                node,
                fonts,
                preserve,
                viewport,
                &mut Vec::new(),
                &mut Vec::new(),
                work,
            )? {
                rectangle(&mut result, b, m);
            }
        } else if name == "image" {
            let x = length(a.get("x"), 0., viewport[0])?;
            let y = length(a.get("y"), 0., viewport[1])?;
            let dimension = |key, axis| {
                a.get(key)
                    .filter(|v| v.trim() != "auto")
                    .map(|v| length(Some(v), 0., viewport[axis]))
                    .transpose()
            };
            let (w, h) = (dimension("width", 0)?, dimension("height", 1)?);
            let (w, h) = if let (Some(w), Some(h)) = (w, h) {
                (w, h)
            } else {
                let size =
                    match image::read(a.get("href").ok_or("Missing SVG image href")?, work, depth)?
                    {
                        image::Source::Raster(image) => [image.width as f64, image.height as f64],
                        image::Source::Svg(mut document) => {
                            style::apply(&mut document, work)?;
                            let attrs = attributes(&document);
                            let vb = attrs.get("viewBox").map(|v| svg_numbers(v)).transpose()?;
                            if vb
                                .as_ref()
                                .is_some_and(|b| b.len() != 4 || b[2] <= 0. || b[3] <= 0.)
                            {
                                return Err("Invalid SVG image viewBox".into());
                            }
                            image::intrinsic_size(&attrs, vb.as_deref())?
                        }
                    };
                match (w, h) {
                    (Some(w), None) => (w, w / size[0] * size[1]),
                    (None, Some(h)) => (h / size[1] * size[0], h),
                    _ => (size[0], size[1]),
                }
            };
            rectangle(&mut result, [x, y, x + w, y + h], m);
        } else if name == "use" {
            let href = a
                .get("href")
                .and_then(|v| v.strip_prefix('#'))
                .ok_or("Expected local SVG use reference")?;
            let child = definitions.get(href).ok_or("Missing SVG use target")?;
            let x = length(a.get("x"), 0., viewport[0])?;
            let y = length(a.get("y"), 0., viewport[1])?;
            let m = matrix(&[op(&[1., 0., 0., 1., x, y], "cm")], m)?;
            let reference = *child as *const SvgEl;
            if active.contains(&reference) {
                return Err("Cyclic SVG geometry reference".into());
            }
            active.push(reference);
            let result = visit(
                child,
                viewport,
                definitions,
                fonts,
                work,
                m,
                preserve,
                depth + 1,
                active,
            );
            active.pop();
            return result;
        } else if matches!(name, "g" | "svg" | "a") {
            for child in &node.children {
                if let SvgChild::El(child) = child {
                    if let Some(b) = visit(
                        child,
                        viewport,
                        definitions,
                        fonts,
                        work,
                        m,
                        preserve,
                        depth + 1,
                        active,
                    )? {
                        union(&mut result, b);
                    }
                }
            }
        } else {
            return Err(format!("Unsupported SVG geometry {name}"));
        }
        if result.is_some_and(|b| b.iter().any(|v| !v.is_finite())) {
            return Err("SVG bounds exceed numeric range".into());
        }
        Ok(result)
    }
    visit(
        node,
        viewport,
        definitions,
        fonts,
        work,
        [1., 0., 0., 1., 0., 0.],
        false,
        0,
        &mut Vec::new(),
    )
}
