use super::{Edge, Element, Matrix, Node, color, number, transform};

pub(crate) struct Gradient {
    pub(crate) inverse: Matrix,
    pub(crate) start: (f64, f64),
    pub(crate) end: (f64, f64),
    pub(crate) radii: Option<(f64, f64)>,
    pub(crate) stops: Vec<(f64, [u8; 4])>,
    pub(crate) spread: String,
}
impl Gradient {
    pub(super) fn parse(
        element: &Element,
        edges: &[Edge],
        matrix: Matrix,
    ) -> Result<Self, &'static str> {
        let fraction = |raw: &str| {
            if let Some(raw) = raw.strip_suffix('%') {
                number(raw).map(|n| n / 100.)
            } else {
                number(raw)
            }
        };
        let n = |key, default| {
            element
                .attribute(key)
                .map(fraction)
                .unwrap_or(Some(default))
                .ok_or("invalid SVG gradient number")
        };
        let mut basis = matrix;
        if element.attribute("gradientUnits") != Some("userSpaceOnUse") {
            let inverse = matrix.inverse()?;
            let mut bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            for &(a, b) in edges {
                for p in [a, b] {
                    let p = inverse.point(p.0, p.1);
                    bounds[0] = bounds[0].min(p.0);
                    bounds[1] = bounds[1].min(p.1);
                    bounds[2] = bounds[2].max(p.0);
                    bounds[3] = bounds[3].max(p.1);
                }
            }
            basis = basis.then(Matrix {
                a: bounds[2] - bounds[0],
                d: bounds[3] - bounds[1],
                e: bounds[0],
                f: bounds[1],
                ..Matrix::identity()
            });
        }
        if let Some(value) = element.attribute("gradientTransform") {
            basis = basis.then(transform(value)?);
        }
        let (start, end, radii) = match element.name.rsplit(':').next().unwrap_or("") {
            "linearGradient" => (
                (n("x1", 0.)?, n("y1", 0.)?),
                (n("x2", 1.)?, n("y2", 0.)?),
                None,
            ),
            "radialGradient" => {
                let center = (n("cx", 0.5)?, n("cy", 0.5)?);
                let radii = (n("fr", 0.)?, n("r", 0.5)?);
                if radii.0 < 0. || radii.1 <= 0. || radii.0 >= radii.1 {
                    return Err("invalid SVG gradient radius");
                }
                (
                    (n("fx", center.0)?, n("fy", center.1)?),
                    center,
                    Some(radii),
                )
            }
            _ => return Err("unsupported SVG paint server"),
        };
        let mut stops = Vec::new();
        let mut previous = 0.;
        for node in &element.children {
            let Node::Element(stop) = node else { continue };
            if stop.name.rsplit(':').next() != Some("stop") {
                continue;
            }
            let offset = stop
                .attribute("offset")
                .and_then(fraction)
                .unwrap_or(0.)
                .clamp(previous, 1.);
            previous = offset;
            let mut paint = stop.attribute("stop-color").unwrap_or("black");
            let mut opacity = stop
                .attribute("stop-opacity")
                .and_then(number)
                .unwrap_or(1.);
            if let Some(style) = stop.attribute("style") {
                for declaration in style.split(';') {
                    if let Some((key, value)) = declaration.split_once(':') {
                        match key.trim() {
                            "stop-color" => paint = value.trim(),
                            "stop-opacity" => {
                                opacity = number(value.trim()).ok_or("invalid SVG stop opacity")?
                            }
                            _ => {}
                        }
                    }
                }
            }
            let mut rgba = color(paint).ok_or("invalid SVG stop color")?;
            rgba[3] = (f64::from(rgba[3]) * opacity.clamp(0., 1.)).round() as u8;
            stops.push((offset, rgba));
        }
        Ok(Self {
            inverse: basis.inverse()?,
            start,
            end,
            radii,
            stops,
            spread: element.attribute("spreadMethod").unwrap_or("pad").into(),
        })
    }
    pub(super) fn color(&self, x: f64, y: f64) -> [u8; 4] {
        if self.stops.is_empty() {
            return [0; 4];
        }
        let p = self.inverse.point(x, y);
        let delta = (self.end.0 - self.start.0, self.end.1 - self.start.1);
        let q = (p.0 - self.start.0, p.1 - self.start.1);
        let mut t = if let Some((r0, r1)) = self.radii {
            let dr = r1 - r0;
            let a = delta.0 * delta.0 + delta.1 * delta.1 - dr * dr;
            let b = -2. * (q.0 * delta.0 + q.1 * delta.1 + r0 * dr);
            let c = q.0 * q.0 + q.1 * q.1 - r0 * r0;
            let t = if a.abs() < 1e-12 {
                if b.abs() < 1e-12 {
                    if c.abs() > 1e-12 {
                        return [0; 4];
                    }
                    0.
                } else {
                    -c / b
                }
            } else {
                let discriminant = b * b - 4. * a * c;
                if discriminant < 0. {
                    return [0; 4];
                }
                let discriminant = discriminant.sqrt();
                let first = (-b + discriminant) / (2. * a);
                let second = (-b - discriminant) / (2. * a);
                first.max(second)
            };
            if r0 + dr * t < 0. {
                return [0; 4];
            }
            t
        } else {
            let length = delta.0 * delta.0 + delta.1 * delta.1;
            if length == 0. {
                1.
            } else {
                (q.0 * delta.0 + q.1 * delta.1) / length
            }
        };
        t = match self.spread.as_str() {
            "repeat" => t.rem_euclid(1.),
            "reflect" => 1. - (t.rem_euclid(2.) - 1.).abs(),
            _ => t.clamp(0., 1.),
        };
        if t <= self.stops[0].0 {
            return self.stops[0].1;
        }
        for pair in self.stops.windows(2) {
            let [(left, a), (right, b)] = pair else {
                unreachable!()
            };
            if t <= *right && right > left {
                let mix = (t - left) / (right - left);
                return std::array::from_fn(|i| {
                    (f64::from(a[i]) + (f64::from(b[i]) - f64::from(a[i])) * mix).round() as u8
                });
            }
        }
        self.stops.last().unwrap().1
    }
}
