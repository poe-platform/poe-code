//! SVG path data decoded into bounded, flattened subpaths.
use std::f64::consts::{PI, TAU};
pub(super) struct Subpath {
    pub points: Vec<(f64, f64)>,
    pub closed: bool,
}
struct Reader<'a> {
    source: &'a [u8],
    at: usize,
}
impl Reader<'_> {
    fn space(&mut self) {
        while self
            .source
            .get(self.at)
            .is_some_and(|b| b.is_ascii_whitespace() || *b == b',')
        {
            self.at += 1;
        }
    }
    fn peek(&mut self) -> Option<u8> {
        self.space();
        self.source.get(self.at).copied()
    }
    fn number(&mut self) -> Result<f64, &'static str> {
        self.space();
        let start = self.at;
        if matches!(self.source.get(self.at), Some(b'+' | b'-')) {
            self.at += 1;
        }
        while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
            self.at += 1;
        }
        if self.source.get(self.at) == Some(&b'.') {
            self.at += 1;
            while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
                self.at += 1;
            }
        }
        if matches!(self.source.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.source.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
                self.at += 1;
            }
        }
        std::str::from_utf8(&self.source[start..self.at])
            .ok()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite() && n.abs() < 1e12)
            .ok_or("invalid SVG path number")
    }
    fn point(&mut self, relative: bool, current: (f64, f64)) -> Result<(f64, f64), &'static str> {
        let x = self.number()?;
        let y = self.number()?;
        Ok(if relative {
            (x + current.0, y + current.1)
        } else {
            (x, y)
        })
    }
    fn flag(&mut self) -> Result<bool, &'static str> {
        let flag = match self.peek() {
            Some(b'0') => false,
            Some(b'1') => true,
            _ => return Err("invalid SVG arc flag"),
        };
        self.at += 1;
        Ok(flag)
    }
}
fn push(
    points: &mut Vec<(f64, f64)>,
    point: (f64, f64),
    work: &mut usize,
) -> Result<(), &'static str> {
    *work = work
        .checked_sub(1)
        .ok_or("SVG path operation limit exceeded")?;
    if !point.0.is_finite() || !point.1.is_finite() {
        return Err("SVG path numeric range exceeded");
    }
    points.push(point);
    Ok(())
}
fn cubic(
    points: &mut Vec<(f64, f64)>,
    p: [(f64, f64); 4],
    tolerance: f64,
    depth: usize,
    work: &mut usize,
) -> Result<(), &'static str> {
    *work = work
        .checked_sub(1)
        .ok_or("SVG path operation limit exceeded")?;
    let [a, b, c, d] = p;
    let flat = (a.0 - 2. * b.0 + c.0)
        .hypot(a.1 - 2. * b.1 + c.1)
        .max((b.0 - 2. * c.0 + d.0).hypot(b.1 - 2. * c.1 + d.1));
    if flat <= tolerance || depth >= 14 {
        return push(points, d, work);
    }
    let mid = |p: (f64, f64), q: (f64, f64)| ((p.0 + q.0) / 2., (p.1 + q.1) / 2.);
    let ab = mid(a, b);
    let bc = mid(b, c);
    let cd = mid(c, d);
    let abc = mid(ab, bc);
    let bcd = mid(bc, cd);
    let center = mid(abc, bcd);
    cubic(points, [a, ab, abc, center], tolerance, depth + 1, work)?;
    cubic(points, [center, bcd, cd, d], tolerance, depth + 1, work)
}
fn arc(
    points: &mut Vec<(f64, f64)>,
    endpoints: [(f64, f64); 2],
    radii: (f64, f64),
    rotation: f64,
    flags: [bool; 2],
    tolerance: f64,
    work: &mut usize,
) -> Result<(), &'static str> {
    let [start, end] = endpoints;
    let [large, sweep] = flags;
    let (mut rx, mut ry) = (radii.0.abs(), radii.1.abs());
    if start == end {
        return Ok(());
    }
    if rx == 0. || ry == 0. {
        return push(points, end, work);
    }
    let (sin, cos) = rotation.to_radians().sin_cos();
    let delta = ((start.0 - end.0) / 2., (start.1 - end.1) / 2.);
    let x = cos * delta.0 + sin * delta.1;
    let y = -sin * delta.0 + cos * delta.1;
    let ratio = x * x / (rx * rx) + y * y / (ry * ry);
    if ratio > 1. {
        rx *= ratio.sqrt();
        ry *= ratio.sqrt();
    }
    let denom = rx * rx * y * y + ry * ry * x * x;
    let coefficient = ((rx * rx * ry * ry - denom) / denom).max(0.).sqrt()
        * if large == sweep { -1. } else { 1. };
    let cx = coefficient * rx * y / ry;
    let cy = -coefficient * ry * x / rx;
    let center = (
        cos * cx - sin * cy + (start.0 + end.0) / 2.,
        sin * cx + cos * cy + (start.1 + end.1) / 2.,
    );
    let a = ((y - cy) / ry).atan2((x - cx) / rx);
    let b = ((-y - cy) / ry).atan2((-x - cx) / rx);
    let mut angle = b - a;
    if sweep && angle < 0. {
        angle += TAU;
    } else if !sweep && angle > 0. {
        angle -= TAU;
    }
    let step = (2. * (1. - tolerance / rx.max(ry)).clamp(-1., 1.).acos()).clamp(0.001, PI / 4.);
    let count = (angle.abs() / step).ceil().max(1.) as usize;
    if count > 65536 || count > *work {
        return Err("SVG arc operation limit exceeded");
    }
    for i in 1..=count {
        let (s, c) = (a + angle * i as f64 / count as f64).sin_cos();
        push(
            points,
            if i == count {
                end
            } else {
                (
                    center.0 + cos * rx * c - sin * ry * s,
                    center.1 + sin * rx * c + cos * ry * s,
                )
            },
            work,
        )?;
    }
    Ok(())
}
pub(super) fn parse(
    source: &str,
    tolerance: f64,
    work: &mut usize,
) -> Result<Vec<Subpath>, &'static str> {
    *work = work
        .checked_sub(source.len())
        .ok_or("SVG path operation limit exceeded")?;
    let mut reader = Reader {
        source: source.as_bytes(),
        at: 0,
    };
    let mut paths = Vec::new();
    let mut path = Subpath {
        points: Vec::new(),
        closed: false,
    };
    let mut current = (0., 0.);
    let mut start = current;
    let mut control = current;
    let mut previous = b' ';
    let mut command = b' ';
    while let Some(next) = reader.peek() {
        if next.is_ascii_alphabetic() {
            command = next;
            reader.at += 1;
        }
        let kind = command.to_ascii_uppercase();
        let relative = command.is_ascii_lowercase();
        if path.points.is_empty() && kind != b'M' {
            return Err("SVG path must begin with moveto");
        }
        match kind {
            b'M' => {
                if !path.points.is_empty() {
                    paths.push(path);
                    path = Subpath {
                        points: Vec::new(),
                        closed: false,
                    };
                }
                current = reader.point(relative, current)?;
                start = current;
                push(&mut path.points, current, work)?;
                command = if relative { b'l' } else { b'L' };
            }
            b'L' => {
                current = reader.point(relative, current)?;
                push(&mut path.points, current, work)?;
            }
            b'H' => {
                let x = reader.number()?;
                current.0 = if relative { current.0 + x } else { x };
                push(&mut path.points, current, work)?;
            }
            b'V' => {
                let y = reader.number()?;
                current.1 = if relative { current.1 + y } else { y };
                push(&mut path.points, current, work)?;
            }
            b'C' | b'S' => {
                let a = if kind == b'C' {
                    reader.point(relative, current)?
                } else if previous == b'C' || previous == b'S' {
                    (2. * current.0 - control.0, 2. * current.1 - control.1)
                } else {
                    current
                };
                let b = reader.point(relative, current)?;
                let end = reader.point(relative, current)?;
                cubic(&mut path.points, [current, a, b, end], tolerance, 0, work)?;
                current = end;
                control = b;
            }
            b'Q' | b'T' => {
                let q = if kind == b'Q' {
                    reader.point(relative, current)?
                } else if previous == b'Q' || previous == b'T' {
                    (2. * current.0 - control.0, 2. * current.1 - control.1)
                } else {
                    current
                };
                let end = reader.point(relative, current)?;
                let a = (
                    current.0 + (q.0 - current.0) * 2. / 3.,
                    current.1 + (q.1 - current.1) * 2. / 3.,
                );
                let b = (
                    end.0 + (q.0 - end.0) * 2. / 3.,
                    end.1 + (q.1 - end.1) * 2. / 3.,
                );
                cubic(&mut path.points, [current, a, b, end], tolerance, 0, work)?;
                current = end;
                control = q;
            }
            b'A' => {
                let radii = (reader.number()?, reader.number()?);
                let rotation = reader.number()?;
                let large = reader.flag()?;
                let sweep = reader.flag()?;
                let end = reader.point(relative, current)?;
                arc(
                    &mut path.points,
                    [current, end],
                    radii,
                    rotation,
                    [large, sweep],
                    tolerance,
                    work,
                )?;
                current = end;
            }
            b'Z' => {
                path.closed = true;
                current = start;
                paths.push(path);
                path = Subpath {
                    points: Vec::new(),
                    closed: false,
                };
                command = b' ';
            }
            _ => return Err("invalid SVG path command"),
        }
        previous = kind;
    }
    if !path.points.is_empty() {
        paths.push(path);
    }
    Ok(paths)
}
