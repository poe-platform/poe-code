// Bounded axial/radial shading with exponential and stitching functions (PDF 32000-1 §§7.10, 8.7.4).
use super::{Objects, Value};

pub(super) struct Shading {
    pub geometry: Geometry,
    domain: [f64; 2],
    pub extend: [bool; 2],
    pub bbox: Option<[f64; 4]>,
    functions: Vec<Function>,
    components: usize,
}
pub(super) enum Geometry {
    Axial([f64; 4]),
    Radial([f64; 6]),
}
pub(super) struct Function {
    domain: [f64; 2],
    range: Option<Vec<f64>>,
    kind: FunctionKind,
}
enum FunctionKind {
    Exponential {
        c0: Vec<f64>,
        c1: Vec<f64>,
        n: f64,
    },
    Stitch {
        functions: Vec<Function>,
        bounds: Vec<f64>,
        encode: Vec<f64>,
    },
}
fn numbers<'a>(objects: &mut Objects<'a>, value: &Value<'a>, count: usize) -> Option<Vec<f64>> {
    let Value::Array(values) = objects.resolve(value)? else {
        return None;
    };
    if values.len() != count {
        return None;
    }
    values
        .iter()
        .map(|v| {
            let n = objects.resolve(v)?.number()?;
            n.is_finite().then_some(n)
        })
        .collect()
}
impl Shading {
    pub(super) fn read<'a>(objects: &mut Objects<'a>, value: &Value<'a>) -> Option<Self> {
        let dict = objects.resolve(value)?;
        let kind = objects.resolve(dict.get(b"ShadingType")?)?.number()?;
        let components = match objects.resolve(dict.get(b"ColorSpace")?)?.word()? {
            b"/DeviceGray" => 1,
            b"/DeviceRGB" => 3,
            b"/DeviceCMYK" => 4,
            _ => return None,
        };
        let geometry = match kind {
            2. => {
                let coords: [f64; 4] =
                    numbers(objects, dict.get(b"Coords")?, 4)?.try_into().ok()?;
                let length = (coords[2] - coords[0]).powi(2) + (coords[3] - coords[1]).powi(2);
                if !length.is_finite() || length == 0. {
                    return None;
                }
                Geometry::Axial(coords)
            }
            3. => {
                let c: [f64; 6] = numbers(objects, dict.get(b"Coords")?, 6)?.try_into().ok()?;
                if c[2] < 0.
                    || c[5] < 0.
                    || !((c[3] - c[0]).powi(2)
                        + (c[4] - c[1]).powi(2)
                        + (c[5] - c[2]).powi(2)
                        + c[2].powi(2))
                    .is_finite()
                {
                    return None;
                }
                Geometry::Radial(c)
            }
            _ => return None,
        };
        let domain: [f64; 2] = match dict.get(b"Domain") {
            Some(v) => numbers(objects, v, 2)?.try_into().ok()?,
            None => [0., 1.],
        };
        if domain[0] > domain[1] || !(domain[1] - domain[0]).is_finite() {
            return None;
        }
        let extend = match dict.get(b"Extend") {
            None => [false; 2],
            Some(v) => {
                let Value::Array(a) = objects.resolve(v)? else {
                    return None;
                };
                if a.len() != 2 {
                    return None;
                }
                let mut out = [false; 2];
                for (i, v) in a.iter().enumerate() {
                    out[i] = match objects.resolve(v)?.word()? {
                        b"true" => true,
                        b"false" => false,
                        _ => return None,
                    };
                }
                out
            }
        };
        let bbox = match dict.get(b"BBox") {
            None => None,
            Some(v) => {
                let b: [f64; 4] = numbers(objects, v, 4)?.try_into().ok()?;
                if b[0] > b[2] || b[1] > b[3] {
                    return None;
                }
                Some(b)
            }
        };
        let value = objects.resolve(dict.get(b"Function")?)?;
        let (values, outputs) = match value {
            Value::Array(a) if a.len() == components => (a, 1),
            Value::Dict(_) => (vec![value], components),
            _ => return None,
        };
        let mut nodes = 1024;
        let functions = values
            .iter()
            .map(|v| Function::read(objects, v, outputs, 0, &mut nodes))
            .collect::<Option<Vec<_>>>()?;
        Some(Self {
            geometry,
            domain,
            extend,
            bbox,
            functions,
            components,
        })
    }

    // The outer Option rejects unrepresentable arithmetic; the inner Option
    // distinguishes points outside the painted area from a valid parameter.
    pub(super) fn parameter(&self, x: f64, y: f64) -> Option<Option<f64>> {
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        let eligible = |t: f64| (t >= 0. || self.extend[0]) && (t <= 1. || self.extend[1]);
        let t = match self.geometry {
            Geometry::Axial([x0, y0, x1, y1]) => {
                let (dx, dy) = (x1 - x0, y1 - y0);
                let t = ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy);
                if !t.is_finite() {
                    return None;
                }
                eligible(t).then_some(t)
            }
            Geometry::Radial([x0, y0, r0, x1, y1, r1]) => {
                let (dx, dy, dr) = (x1 - x0, y1 - y0, r1 - r0);
                if (dx == 0. && dy == 0. && dr == 0.) || (r0 == 0. && r1 == 0.) {
                    return Some(None);
                }
                let (px, py) = (x - x0, y - y0);
                let (mut a, b, c) = (
                    dx * dx + dy * dy - dr * dr,
                    -2. * (px * dx + py * dy + r0 * dr),
                    px * px + py * py - r0 * r0,
                );
                if !a.is_finite() || !b.is_finite() || !c.is_finite() {
                    return None;
                }
                // Rounded focal points at a circle boundary otherwise produce
                // enormous extra roots. Match float-based PDF/SVG renderers at
                // this nearly-linear limit, independent of coordinate units.
                if a.abs() <= 1e-6 * (dx * dx + dy * dy + dr * dr) {
                    a = 0.;
                }
                // Normalize before the discriminant; the stable quadratic form
                // avoids cancellation when a circle approaches a cone's apex.
                let scale = a.abs().max(b.abs()).max(c.abs());
                if scale == 0. {
                    if dr == 0. {
                        return Some(None);
                    }
                    let apex = -r0 / dr;
                    if !apex.is_finite() {
                        return None;
                    }
                    return Some(eligible(apex).then_some(apex.clamp(0., 1.)));
                }
                let (a, b, c) = (a / scale, b / scale, c / scale);
                let roots = if a == 0. {
                    if b == 0. {
                        return Some(None);
                    }
                    [-c / b; 2]
                } else {
                    let discriminant = b.mul_add(b, -4. * a * c);
                    if discriminant < 0. {
                        return Some(None);
                    }
                    let q = -0.5 * (b + discriminant.sqrt().copysign(b));
                    if q == 0. { [0.; 2] } else { [q / a, c / q] }
                };
                let radii = roots.map(|t| r0 + t * dr);
                if roots.iter().chain(&radii).any(|n| !n.is_finite()) {
                    return None;
                }
                // Later circles paint over earlier circles. Only consider roots
                // with a nonnegative radius and permitted endpoint extension.
                roots
                    .into_iter()
                    .zip(radii)
                    .filter_map(|(t, r)| (r >= 0. && eligible(t)).then_some(t))
                    .max_by(f64::total_cmp)
            }
        };
        Some(t.map(|t| t.clamp(0., 1.)))
    }

    // side selects a one-sided limit at a discontinuity for SVG stops; zero samples exactly.
    pub(super) fn color(&self, t: f64, side: i8) -> Option<[u8; 3]> {
        let input = self.domain[0] + t * (self.domain[1] - self.domain[0]);
        let mut values = [0.; 4];
        let outputs = self.components / self.functions.len();
        for (f, out) in self.functions.iter().zip(values.chunks_mut(outputs)) {
            f.evaluate(input, side, out)?;
            for value in out {
                *value = value.clamp(0., 1.);
            }
        }
        let rgb = match self.components {
            1 => [values[0]; 3],
            3 => [values[0], values[1], values[2]],
            _ => [0, 1, 2].map(|i| 1. - (values[i] + values[3]).min(1.)),
        };
        Some(rgb.map(|c| (c * 255.).round() as u8))
    }
}

impl Function {
    pub(super) fn read<'a>(
        objects: &mut Objects<'a>,
        value: &Value<'a>,
        outputs: usize,
        depth: usize,
        nodes: &mut usize,
    ) -> Option<Self> {
        if depth >= 32 {
            return None;
        }
        *nodes = nodes.checked_sub(1)?;
        // Retain the function tree in the same admission scope as its PDF objects.
        objects.tokens.reserve(std::mem::size_of::<Self>() + outputs * 32 + 32)?;
        let f = objects.resolve(value)?;
        let domain: [f64; 2] = numbers(objects, f.get(b"Domain")?, 2)?.try_into().ok()?;
        if domain[0] >= domain[1] || !(domain[1] - domain[0]).is_finite() {
            return None;
        }
        let range = match f.get(b"Range") {
            Some(v) => {
                let r = numbers(objects, v, outputs * 2)?;
                if r.as_chunks::<2>().0.iter().any(|p| p[0] > p[1]) {
                    return None;
                }
                Some(r)
            }
            None => None,
        };
        let kind = match objects.resolve(f.get(b"FunctionType")?)?.number()? {
            2. => {
                let n = objects.resolve(f.get(b"N")?)?.number()?;
                if !n.is_finite() || domain[0] < 0. || (domain[0] == 0. && n < 0.) {
                    return None;
                }
                let c0 = match f.get(b"C0") {
                    Some(v) => numbers(objects, v, outputs)?,
                    None if outputs == 1 => vec![0.],
                    _ => return None,
                };
                let c1 = match f.get(b"C1") {
                    Some(v) => numbers(objects, v, outputs)?,
                    None if outputs == 1 => vec![1.],
                    _ => return None,
                };
                FunctionKind::Exponential { c0, c1, n }
            }
            3. => {
                let Value::Array(values) = objects.resolve(f.get(b"Functions")?)? else {
                    return None;
                };
                if values.is_empty() || values.len() > *nodes {
                    return None;
                }
                objects.tokens.reserve(values.len().checked_mul(24)?)?;
                let bounds = numbers(objects, f.get(b"Bounds")?, values.len() - 1)?;
                let mut previous = domain[0];
                for &bound in &bounds {
                    if bound <= previous || bound >= domain[1] {
                        return None;
                    }
                    previous = bound;
                }
                let encode = numbers(objects, f.get(b"Encode")?, values.len() * 2)?;
                if encode
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .any(|p| !(p[1] - p[0]).is_finite())
                {
                    return None;
                }
                let functions = values
                    .iter()
                    .map(|v| Self::read(objects, v, outputs, depth + 1, nodes))
                    .collect::<Option<Vec<_>>>()?;
                FunctionKind::Stitch {
                    functions,
                    bounds,
                    encode,
                }
            }
            _ => return None,
        };
        Some(Self {
            domain,
            range,
            kind,
        })
    }

    pub(super) fn evaluate(&self, input: f64, side: i8, out: &mut [f64]) -> Option<()> {
        // Move at each mapping so rounding in reversed/nested Encode intervals cannot
        // erase the requested side of a sharp stop.
        let input = match side.cmp(&0) {
            std::cmp::Ordering::Less => input.next_down(),
            std::cmp::Ordering::Greater => input.next_up(),
            std::cmp::Ordering::Equal => input,
        }
        .clamp(self.domain[0], self.domain[1]);
        match &self.kind {
            FunctionKind::Exponential { c0, c1, n } => {
                let power = input.powf(*n);
                for ((value, a), b) in out.iter_mut().zip(c0).zip(c1) {
                    *value = a + power * (b - a);
                }
            }
            FunctionKind::Stitch {
                functions,
                bounds,
                encode,
            } => {
                let index = bounds.partition_point(|&b| b <= input);
                let low = if index == 0 {
                    self.domain[0]
                } else {
                    bounds[index - 1]
                };
                let high = bounds.get(index).copied().unwrap_or(self.domain[1]);
                let value = encode[2 * index]
                    + (input - low) / (high - low) * (encode[2 * index + 1] - encode[2 * index]);
                if !value.is_finite() {
                    return None;
                }
                let direction = if encode[2 * index + 1] > encode[2 * index] {
                    side
                } else if encode[2 * index + 1] < encode[2 * index] {
                    -side
                } else {
                    0
                };
                functions[index].evaluate(value, direction, out)?;
            }
        }
        for (i, value) in out.iter_mut().enumerate() {
            if !value.is_finite() {
                return None;
            }
            if let Some(range) = &self.range {
                *value = value.clamp(range[2 * i], range[2 * i + 1]);
            }
        }
        Some(())
    }

    pub(super) fn work(&self) -> usize {
        match &self.kind {
            FunctionKind::Exponential { .. } => 4,
            FunctionKind::Stitch { functions, .. } => {
                4 + functions.len().ilog2() as usize
                    + functions.iter().map(Self::work).max().unwrap_or(0)
            }
        }
    }

    fn boundaries(&self) -> Option<Vec<f64>> {
        let mut result = self.domain.to_vec();
        if let FunctionKind::Stitch {
            functions,
            bounds,
            encode,
        } = &self.kind
        {
            result.extend(bounds);
            for (i, function) in functions.iter().enumerate() {
                let [a, b] = [encode[2 * i], encode[2 * i + 1]];
                if a == b {
                    continue;
                }
                let low = if i == 0 {
                    self.domain[0]
                } else {
                    bounds[i - 1]
                };
                let high = bounds.get(i).copied().unwrap_or(self.domain[1]);
                for x in function.boundaries()? {
                    if x < a.min(b) || x > a.max(b) {
                        continue;
                    }
                    let value = low + (x - a) / (b - a) * (high - low);
                    if !value.is_finite() {
                        return None;
                    }
                    result.push(value);
                }
            }
        }
        Some(result)
    }
}

impl Shading {
    pub(super) fn sample_work(&self) -> usize {
        let geometry = match self.geometry {
            Geometry::Axial(_) => 4,
            Geometry::Radial(_) => 16,
        };
        geometry + self.functions.iter().map(Function::work).sum::<usize>()
    }

    pub(super) fn boundaries(&self) -> Option<Vec<f64>> {
        let mut result = vec![0., 1.];
        if self.domain[0] != self.domain[1] {
            for function in &self.functions {
                for x in function.boundaries()? {
                    if x <= self.domain[0] || x >= self.domain[1] {
                        continue;
                    }
                    let value = (x - self.domain[0]) / (self.domain[1] - self.domain[0]);
                    if !value.is_finite() {
                        return None;
                    }
                    result.push(value);
                }
            }
        }
        result.sort_by(f64::total_cmp);
        result.dedup();
        Some(result)
    }
}
