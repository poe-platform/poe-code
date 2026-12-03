//! SVG path parsing and bounded arc conversion for vector PDF output.
//! Number/flag grammar adapted from svgtypes 723dad9c3cd9e12cd9c9e5c240a63114999934a1.
//! Ellipse conversion adapted from Kurbo f978aa9e1e5c47804fb7bce0b3fa9ec665cca8fc.
//! Copyright the respective project contributors; MIT licenses in LICENSE.svgtypes
//! and LICENSE.kurbo at the package root.
use super::op;

struct Reader<'a> {
    source: &'a str,
    at: usize,
}
impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.source.as_bytes().get(self.at).copied()
    }
    fn spaces(&mut self) {
        while self.peek().is_some_and(|c| c.is_ascii_whitespace()) {
            self.at += 1;
        }
    }
    fn separator(&mut self) {
        self.spaces();
        if self.peek() == Some(b',') {
            self.at += 1;
        }
        self.spaces();
    }
    fn number(&mut self) -> Result<f64, String> {
        self.spaces();
        let start = self.at;
        if self.peek().is_some_and(|c| matches!(c, b'+' | b'-')) {
            self.at += 1;
        }
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.at += 1;
            }
        }
        if self.peek().is_some_and(|c| matches!(c, b'e' | b'E')) {
            self.at += 1;
            if self.peek().is_some_and(|c| matches!(c, b'+' | b'-')) {
                self.at += 1;
            }
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.at += 1;
            }
        }
        let value = self.source[start..self.at]
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or("Invalid SVG path number")?;
        self.separator();
        Ok(value)
    }
    fn flag(&mut self) -> Result<bool, String> {
        self.spaces();
        let value = match self.peek() {
            Some(b'0') => false,
            Some(b'1') => true,
            _ => return Err("Invalid SVG arc flag".into()),
        };
        self.at += 1;
        self.separator();
        Ok(value)
    }
}

pub(super) fn parse(source: &str, work: &mut usize) -> Result<Vec<String>, String> {
    *work = work
        .checked_sub(source.len())
        .ok_or("SVG path exceeds limit")?;
    let mut reader = Reader { source, at: 0 };
    reader.spaces();
    if reader.peek().is_some_and(|c| !matches!(c, b'M' | b'm')) {
        return Err("SVG path must begin with moveto".into());
    }
    let (mut cmd, mut prev) = (' ', ' ');
    let (mut p, mut start, mut control) = ([0.; 2], [0.; 2], [0.; 2]);
    let mut ops = vec![];
    while reader.peek().is_some() {
        *work = work.checked_sub(128).ok_or("SVG path exceeds limit")?;
        if let Some(c) = reader.peek().filter(u8::is_ascii_alphabetic) {
            cmd = c as char;
            reader.at += 1;
        }
        let rel = cmd.is_ascii_lowercase();
        let upper = cmd.to_ascii_uppercase();
        let mut next = |axis: usize| {
            let value = reader.number()?;
            let value = if rel { value + p[axis] } else { value };
            if value.is_finite() {
                Ok(value)
            } else {
                Err("SVG path exceeds numeric range".to_owned())
            }
        };
        let reflect = |k: usize| p[k] + (p[k] - control[k]);
        match upper {
            'Z' => {
                ops.push("h".into());
                p = start;
                cmd = ' ';
            }
            'M' | 'L' => {
                p = [next(0)?, next(1)?];
                ops.push(op(&p, if upper == 'M' { "m" } else { "l" }));
                if upper == 'M' {
                    start = p;
                    cmd = if rel { 'l' } else { 'L' };
                }
            }
            'H' => {
                p[0] = next(0)?;
                ops.push(op(&p, "l"));
            }
            'V' => {
                p[1] = next(1)?;
                ops.push(op(&p, "l"));
            }
            'C' | 'S' => {
                let a = if upper == 'C' {
                    [next(0)?, next(1)?]
                } else if matches!(prev, 'C' | 'S') {
                    [reflect(0), reflect(1)]
                } else {
                    p
                };
                control = [next(0)?, next(1)?];
                p = [next(0)?, next(1)?];
                let curve = [a[0], a[1], control[0], control[1], p[0], p[1]];
                if curve.iter().any(|v| !v.is_finite()) {
                    return Err("SVG path exceeds numeric range".into());
                }
                ops.push(op(&curve, "c"));
            }
            'Q' | 'T' => {
                control = if upper == 'Q' {
                    [next(0)?, next(1)?]
                } else if matches!(prev, 'Q' | 'T') {
                    [reflect(0), reflect(1)]
                } else {
                    p
                };
                let end = [next(0)?, next(1)?];
                let cp = |v: f64, c: f64| v / 3. + c * (2. / 3.);
                ops.push(op(
                    &[
                        cp(p[0], control[0]),
                        cp(p[1], control[1]),
                        cp(end[0], control[0]),
                        cp(end[1], control[1]),
                        end[0],
                        end[1],
                    ],
                    "c",
                ));
                p = end;
            }
            'A' => {
                let radii = [reader.number()?, reader.number()?];
                let rotation = reader.number()?;
                let flags = [reader.flag()?, reader.flag()?];
                let mut end = [reader.number()?, reader.number()?];
                if rel {
                    end[0] += p[0];
                    end[1] += p[1];
                }
                arc(p, end, radii, rotation, flags, &mut ops, work)?;
                p = end;
            }
            _ => return Err(format!("Unsupported SVG path command {cmd}")),
        }
        if p.iter().chain(control.iter()).any(|v| !v.is_finite()) {
            return Err("SVG path exceeds numeric range".into());
        }
        reader.spaces();
        prev = upper;
    }
    Ok(ops)
}

fn arc(
    from: [f64; 2],
    to: [f64; 2],
    radii: [f64; 2],
    degrees: f64,
    [large, sweep]: [bool; 2],
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
    use std::f64::consts::TAU;
    if from == to {
        return Ok(());
    }
    let [mut rx, mut ry] = radii.map(f64::abs);
    if rx == 0. || ry == 0. {
        ops.push(op(&to, "l"));
        return Ok(());
    }
    let (sin, cos) = (degrees.rem_euclid(360.).to_radians()).sin_cos();
    let half = [from[0] * 0.5 - to[0] * 0.5, from[1] * 0.5 - to[1] * 0.5];
    let p = [
        cos * half[0] + sin * half[1],
        -sin * half[0] + cos * half[1],
    ];
    // SVG F.6.6: enlarge radii that cannot connect the endpoints.
    let scale = (p[0] / rx).hypot(p[1] / ry);
    if scale > 1. {
        rx *= scale;
        ry *= scale;
    }
    let u = p[0] / rx;
    let v = p[1] / ry;
    let norm = u.hypot(v);
    if !norm.is_finite() || norm == 0. || !rx.is_finite() || !ry.is_finite() {
        return Err("SVG arc exceeds numeric range".into());
    }
    // Normalize before multiplying radii to avoid squared-product overflow.
    let factor = (1. - norm * norm).max(0.).sqrt() * if large == sweep { -1. } else { 1. };
    let center_local = [rx * (v / norm) * factor, -ry * (u / norm) * factor];
    let center = [
        cos * center_local[0] - sin * center_local[1] + from[0] * 0.5 + to[0] * 0.5,
        sin * center_local[0] + cos * center_local[1] + from[1] * 0.5 + to[1] * 0.5,
    ];
    let start = ((p[1] - center_local[1]) / ry).atan2((p[0] - center_local[0]) / rx);
    let end = ((-p[1] - center_local[1]) / ry).atan2((-p[0] - center_local[0]) / rx);
    let mut delta = (end - start) % TAU;
    if sweep && delta < 0. {
        delta += TAU;
    }
    if !sweep && delta > 0. {
        delta -= TAU;
    }
    if delta == 0. && large {
        delta = if sweep { TAU } else { -TAU };
    }
    // Kurbo's error-based subdivision, at 0.01 SVG units. Each cubic is
    // charged before allocation; extreme radii cannot cause unbounded work.
    let subdivisions = (1.1163 * (rx.max(ry) / 0.01)).powf(1. / 6.).max(3.999_999);
    let count = (subdivisions * delta.abs() / TAU).ceil().max(1.);
    if !count.is_finite() || count > (*work / 256) as f64 {
        return Err("SVG arc exceeds limit".into());
    }
    let count = count as usize;
    *work -= count * 256;
    let step = delta / count as f64;
    let arm = 4. / 3. * (step / 4.).tan();
    let point = |angle: f64| {
        let (s, c) = angle.sin_cos();
        [rx * c * cos - ry * s * sin, rx * c * sin + ry * s * cos]
    };
    let derivative = |angle: f64| {
        let (s, c) = angle.sin_cos();
        [-rx * s * cos - ry * c * sin, -rx * s * sin + ry * c * cos]
    };
    for i in 0..count {
        let a = start + step * i as f64;
        let b = start + step * (i + 1) as f64;
        let first = point(a);
        let last = point(b);
        let da = derivative(a);
        let db = derivative(b);
        let end = if i + 1 == count {
            to
        } else {
            [center[0] + last[0], center[1] + last[1]]
        };
        let curve = [
            center[0] + first[0] + arm * da[0],
            center[1] + first[1] + arm * da[1],
            center[0] + last[0] - arm * db[0],
            center[1] + last[1] - arm * db[1],
            end[0],
            end[1],
        ];
        if curve.iter().any(|v| !v.is_finite()) {
            return Err("SVG arc exceeds numeric range".into());
        }
        ops.push(op(&curve, "c"));
    }
    Ok(())
}
