//! SVG path data decoded into bounded, flattened subpaths.
use std::f64::consts::{PI, TAU};
#[derive(Default)]
pub(super) struct Subpath {
    pub points: Vec<(f64, f64)>,
    pub closed: bool,
    // Exact endpoint directions for open caps; zero uses the flattened chord.
    pub tangents: [(f64, f64); 2],
}
#[derive(Default)]
struct Reader<'a> {
    source: &'a [u8],
    at: usize,
    render_precision: bool,
    open: bool,
    current: (f64, f64),
    start: (f64, f64),
    control: (f64, f64),
    previous: u8,
    command: u8,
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
        let integer_start = self.at;
        while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
            self.at += 1;
        }
        let integer_end = self.at;
        let mut fraction = self.at..self.at;
        if self.source.get(self.at) == Some(&b'.') {
            self.at += 1;
            fraction.start = self.at;
            while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
                self.at += 1;
            }
            fraction.end = self.at;
        }
        let mut exponent = self.at..self.at;
        let mut negative_exponent = false;
        if matches!(self.source.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            negative_exponent = self.source.get(self.at) == Some(&b'-');
            if matches!(self.source.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            exponent.start = self.at;
            while self.source.get(self.at).is_some_and(u8::is_ascii_digit) {
                self.at += 1;
            }
            exponent.end = self.at;
        }
        let value = std::str::from_utf8(&self.source[start..self.at])
            .ok()
            .and_then(|s| s.parse::<f64>().ok())
            .ok_or("invalid SVG path number")?;
        if !value.is_finite() || value.abs() >= 1e12 {
            return Err(if self.render_precision {
                "SVG path numeric range exceeded"
            } else {
                "invalid SVG path number"
            });
        }
        if !self.render_precision {
            return Ok(value);
        }
        // SVG literal numbers use float digit accumulation before path arithmetic.
        // Keep the existing f64 numeric admission above: a range failure must not
        // become a recoverable malformed-path prefix.
        if fraction.start > integer_end && fraction.is_empty() {
            return Err("invalid SVG path number");
        }
        let mut integer = 0_f32;
        let mut multiplier = 1_f32;
        for digit in self.source[integer_start..integer_end].iter().rev() {
            integer += multiplier * f32::from(digit - b'0');
            multiplier *= 10.;
        }
        let mut decimal = 0_f32;
        let mut weight = 1_f32;
        for digit in &self.source[fraction] {
            weight *= 0.1;
            decimal += f32::from(digit - b'0') * weight;
        }
        let mut value = (integer + decimal) * if self.source[start] == b'-' { -1. } else { 1. };
        let mut power = 0_f32;
        for digit in &self.source[exponent] {
            power = power * 10. + f32::from(digit - b'0');
        }
        if negative_exponent {
            power = -power;
        }
        if power > f32::MAX_10_EXP as f32 {
            return Err("invalid SVG path number");
        }
        if power != 0. {
            value *= 10_f64.powf(f64::from(power)) as f32;
        }
        if !value.is_finite() {
            return Err("invalid SVG path number");
        }
        if f64::from(value).abs() >= 1e12 {
            return Err("SVG path numeric range exceeded");
        }
        Ok(f64::from(value))
    }
    fn point(&mut self, relative: bool, current: (f64, f64)) -> Result<(f64, f64), &'static str> {
        let x = self.number()?;
        let y = self.number()?;
        Ok(if relative && self.render_precision {
            (
                f64::from(x as f32 + current.0 as f32),
                f64::from(y as f32 + current.1 as f32),
            )
        } else if relative {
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
    fn next_segment(&mut self) -> Result<Option<Segment>, &'static str> {
        let Some(next) = self.peek() else {
            return Ok(None);
        };
        if next.is_ascii_alphabetic() {
            self.command = next;
            self.at += 1;
        }
        let kind = self.command.to_ascii_uppercase();
        let relative = self.command.is_ascii_lowercase();
        if !self.open && kind != b'M' {
            return Err("SVG path must begin with moveto");
        }
        let from = self.current;
        let segment = match kind {
            b'M' => {
                self.current = self.point(relative, self.current)?;
                self.start = self.current;
                self.open = true;
                self.command = if relative { b'l' } else { b'L' };
                Segment::Move(self.current)
            }
            b'L' => {
                self.current = self.point(relative, self.current)?;
                Segment::Line([from, self.current])
            }
            b'H' => {
                let x = self.number()?;
                self.current.0 = if relative && self.render_precision {
                    f64::from(self.current.0 as f32 + x as f32)
                } else if relative {
                    self.current.0 + x
                } else {
                    x
                };
                Segment::Line([from, self.current])
            }
            b'V' => {
                let y = self.number()?;
                self.current.1 = if relative && self.render_precision {
                    f64::from(self.current.1 as f32 + y as f32)
                } else if relative {
                    self.current.1 + y
                } else {
                    y
                };
                Segment::Line([from, self.current])
            }
            b'C' | b'S' => {
                let a = if kind == b'C' {
                    self.point(relative, self.current)?
                } else if self.previous == b'C' || self.previous == b'S' {
                    if self.render_precision {
                        (
                            f64::from(2. * self.current.0 as f32 - self.control.0 as f32),
                            f64::from(2. * self.current.1 as f32 - self.control.1 as f32),
                        )
                    } else {
                        (
                            2. * self.current.0 - self.control.0,
                            2. * self.current.1 - self.control.1,
                        )
                    }
                } else {
                    self.current
                };
                let b = self.point(relative, self.current)?;
                self.current = self.point(relative, self.current)?;
                self.control = b;
                Segment::Cubic([from, a, b, self.current])
            }
            b'Q' | b'T' => {
                let q = if kind == b'Q' {
                    self.point(relative, self.current)?
                } else if self.previous == b'Q' || self.previous == b'T' {
                    if self.render_precision {
                        (
                            f64::from(2. * self.current.0 as f32 - self.control.0 as f32),
                            f64::from(2. * self.current.1 as f32 - self.control.1 as f32),
                        )
                    } else {
                        (
                            2. * self.current.0 - self.control.0,
                            2. * self.current.1 - self.control.1,
                        )
                    }
                } else {
                    self.current
                };
                self.current = self.point(relative, self.current)?;
                self.control = q;
                Segment::Quadratic([from, q, self.current])
            }
            b'A' => {
                let radii = (self.number()?, self.number()?);
                let rotation = self.number()?;
                let flags = [self.flag()?, self.flag()?];
                self.current = self.point(relative, self.current)?;
                Segment::Arc([from, self.current], radii, rotation, flags)
            }
            b'Z' => {
                self.current = self.start;
                self.open = false;
                self.command = b' ';
                Segment::Close
            }
            _ => return Err("invalid SVG path command"),
        };
        self.previous = kind;
        Ok(Some(segment))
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
struct ArcGeometry {
    center: (f64, f64),
    radii: (f64, f64),
    rotation: (f64, f64),
    start: f64,
    sweep: f64,
}
fn arc_geometry(
    endpoints: [(f64, f64); 2],
    radii: (f64, f64),
    rotation: f64,
    flags: [bool; 2],
) -> Option<ArcGeometry> {
    let [start, end] = endpoints;
    let [large, sweep] = flags;
    let (mut rx, mut ry) = (radii.0.abs(), radii.1.abs());
    if start == end {
        return None;
    }
    if rx == 0. || ry == 0. {
        return None;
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
    Some(ArcGeometry {
        center,
        radii: (rx, ry),
        rotation: (sin, cos),
        start: a,
        sweep: angle,
    })
}
fn arc(
    points: &mut Vec<(f64, f64)>,
    endpoints: [(f64, f64); 2],
    geometry: Option<ArcGeometry>,
    tolerance: f64,
    work: &mut usize,
) -> Result<[(f64, f64); 2], &'static str> {
    let [start, end] = endpoints;
    let Some(ArcGeometry {
        center,
        radii: (rx, ry),
        rotation: (sin, cos),
        start: a,
        sweep: angle,
    }) = geometry
    else {
        if start != end {
            push(points, end, work)?;
        }
        return Ok([(end.0 - start.0, end.1 - start.1); 2]);
    };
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
    Ok([a, a + angle].map(|theta| {
        let (s, c) = theta.sin_cos();
        (
            (-cos * rx * s - sin * ry * c) * angle.signum(),
            (-sin * rx * s + cos * ry * c) * angle.signum(),
        )
    }))
}
/// Resolved absolute SVG path commands, before arc radii correction or flattening.
pub enum Segment {
    Move((f64, f64)),
    Line([(f64, f64); 2]),
    Cubic([(f64, f64); 4]),
    Quadratic([(f64, f64); 3]),
    Arc([(f64, f64); 2], (f64, f64), f64, [bool; 2]),
    Close,
}

// Both flattening and analytic bounds consume these resolved commands. Relative
// coordinates, repeated commands and reflected controls have one parser.
pub fn visit(
    source: &str,
    work: &mut usize,
    mut emit: impl FnMut(Segment, &mut usize) -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    *work = work
        .checked_sub(source.len())
        .ok_or("SVG path operation limit exceeded")?;
    let mut reader = Reader {
        source: source.as_bytes(),
        ..Reader::default()
    };
    while let Some(segment) = reader.next_segment()? {
        emit(segment, work)?;
    }
    Ok(())
}

pub(super) fn parse(
    source: &str,
    tolerance: f64,
    work: &mut usize,
    render_precision: bool,
) -> Result<Vec<Subpath>, &'static str> {
    // The extra literal-render pass accumulates float values from the same
    // token spans. Pay for it before scanning or allocating path points.
    let scans = source
        .len()
        .checked_mul(if render_precision { 2 } else { 1 })
        .ok_or("SVG path operation limit exceeded")?;
    *work = work
        .checked_sub(scans)
        .ok_or("SVG path operation limit exceeded")?;
    let mut reader = Reader {
        source: source.as_bytes(),
        render_precision,
        ..Reader::default()
    };
    let mut paths = Vec::new();
    let mut path = Subpath::default();
    loop {
        let segment = match reader.next_segment() {
            Ok(Some(segment)) => segment,
            Ok(None) => break,
            // SVG paints the completed prefix before a malformed literal number.
            // Numeric-range and operation-limit errors are never swallowed.
            Err("invalid SVG path number") if render_precision => break,
            Err(error) => return Err(error),
        };
        let directions = match segment {
            Segment::Move(point) => {
                if !path.points.is_empty() {
                    paths.push(std::mem::take(&mut path));
                }
                push(&mut path.points, point, work)?;
                None
            }
            Segment::Line([from, end]) => {
                push(&mut path.points, end, work)?;
                Some([(end.0 - from.0, end.1 - from.1); 2])
            }
            Segment::Cubic(p) => {
                let [from, a, b, end] = p;
                cubic(&mut path.points, p, tolerance, 0, work)?;
                Some([
                    [a, b, end]
                        .map(|p| (p.0 - from.0, p.1 - from.1))
                        .into_iter()
                        .find(|p| *p != (0., 0.))
                        .unwrap_or((0., 0.)),
                    [b, a, from]
                        .map(|p| (end.0 - p.0, end.1 - p.1))
                        .into_iter()
                        .find(|p| *p != (0., 0.))
                        .unwrap_or((0., 0.)),
                ])
            }
            Segment::Quadratic([from, q, end]) => {
                let a = (
                    from.0 + (q.0 - from.0) * 2. / 3.,
                    from.1 + (q.1 - from.1) * 2. / 3.,
                );
                let b = (
                    end.0 + (q.0 - end.0) * 2. / 3.,
                    end.1 + (q.1 - end.1) * 2. / 3.,
                );
                cubic(&mut path.points, [from, a, b, end], tolerance, 0, work)?;
                Some([
                    if q == from {
                        (end.0 - from.0, end.1 - from.1)
                    } else {
                        (q.0 - from.0, q.1 - from.1)
                    },
                    if q == end {
                        (end.0 - from.0, end.1 - from.1)
                    } else {
                        (end.0 - q.0, end.1 - q.1)
                    },
                ])
            }
            Segment::Arc(endpoints, radii, rotation, flags) => {
                let geometry = arc_geometry(endpoints, radii, rotation, flags);
                Some(arc(&mut path.points, endpoints, geometry, tolerance, work)?)
            }
            Segment::Close => {
                path.closed = true;
                paths.push(std::mem::take(&mut path));
                None
            }
        };
        if let Some(directions) = directions
            && directions[0] != (0., 0.)
        {
            if path.tangents[0] == (0., 0.) {
                path.tangents[0] = directions[0];
            }
            path.tangents[1] = directions[1];
        }
    }
    if !path.points.is_empty() {
        paths.push(path);
    }
    Ok(paths)
}

/// Analytic path bounds after the SVG affine transform `[a,b,c,d,e,f]`.
/// Curves are evaluated at their extrema without flattening or allocating paths.
/// Uses the same command parser and caller-owned operation budget as rendering.
pub fn bounds_transformed(
    source: &str,
    [a, b, c, d, e, f]: [f64; 6],
    work: &mut usize,
) -> Result<[f64; 4], &'static str> {
    if ![a, b, c, d, e, f].into_iter().all(f64::is_finite) {
        return Err("invalid SVG path transform");
    }
    let transform = |(x, y): (f64, f64)| (a * x + c * y + e, b * x + d * y + f);
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let add =
        |bounds: &mut [f64; 4], point: (f64, f64), work: &mut usize| -> Result<(), &'static str> {
            *work = work
                .checked_sub(1)
                .ok_or("SVG path operation limit exceeded")?;
            if !point.0.is_finite() || !point.1.is_finite() {
                return Err("SVG path numeric range exceeded");
            }
            bounds[0] = bounds[0].min(point.0);
            bounds[1] = bounds[1].min(point.1);
            bounds[2] = bounds[2].max(point.0);
            bounds[3] = bounds[3].max(point.1);
            Ok(())
        };
    visit(source, work, |segment, work| {
        *work = work
            .checked_sub(1)
            .ok_or("SVG path operation limit exceeded")?;
        match segment {
            Segment::Move(point) => add(&mut bounds, transform(point), work)?,
            Segment::Line([_, end]) => add(&mut bounds, transform(end), work)?,
            Segment::Quadratic(p) => {
                let [p0, p1, p2] = p.map(transform);
                if ![p1.0, p1.1].into_iter().all(f64::is_finite) {
                    return Err("SVG path numeric range exceeded");
                }
                add(&mut bounds, p2, work)?;
                for (x0, x1, x2) in [(p0.0, p1.0, p2.0), (p0.1, p1.1, p2.1)] {
                    let scale = x0.abs().max(x1.abs()).max(x2.abs());
                    if scale == 0. {
                        continue;
                    }
                    let [x0, x1, x2] = [x0, x1, x2].map(|x| x / scale);
                    let t = (x0 - x1) / (x0 + x2 - 2. * x1);
                    if t > 0. && t < 1. {
                        let s = 1. - t;
                        add(
                            &mut bounds,
                            (
                                s * s * p0.0 + 2. * s * t * p1.0 + t * t * p2.0,
                                s * s * p0.1 + 2. * s * t * p1.1 + t * t * p2.1,
                            ),
                            work,
                        )?;
                    }
                }
            }
            Segment::Cubic(p) => {
                let [p0, p1, p2, p3] = p.map(transform);
                if ![p1.0, p1.1, p2.0, p2.1].into_iter().all(f64::is_finite) {
                    return Err("SVG path numeric range exceeded");
                }
                add(&mut bounds, p3, work)?;
                for (x0, x1, x2, x3) in [(p0.0, p1.0, p2.0, p3.0), (p0.1, p1.1, p2.1, p3.1)] {
                    let scale = x0.abs().max(x1.abs()).max(x2.abs()).max(x3.abs());
                    if scale == 0. {
                        continue;
                    }
                    let [x0, x1, x2, x3] = [x0, x1, x2, x3].map(|x| x / scale);
                    let a = x3 - x0 + 3. * (x1 - x2);
                    let b = 2. * (x0 + x2 - 2. * x1);
                    let c = x1 - x0;
                    let roots = if a == 0. {
                        [-c / b, f64::NAN]
                    } else {
                        let discriminant = b * b - 4. * a * c;
                        if discriminant < 0. {
                            continue;
                        }
                        let q = -0.5 * (b + discriminant.sqrt().copysign(b));
                        if q == 0. {
                            [-b / (2. * a), f64::NAN]
                        } else {
                            [q / a, c / q]
                        }
                    };
                    for t in roots {
                        if t > 0. && t < 1. {
                            let s = 1. - t;
                            let eval = |x0, x1, x2, x3| {
                                s * s * s * x0
                                    + 3. * s * s * t * x1
                                    + 3. * s * t * t * x2
                                    + t * t * t * x3
                            };
                            add(
                                &mut bounds,
                                (eval(p0.0, p1.0, p2.0, p3.0), eval(p0.1, p1.1, p2.1, p3.1)),
                                work,
                            )?;
                        }
                    }
                }
            }
            Segment::Arc(endpoints, radii, rotation, flags) => {
                let [_, end] = endpoints;
                let geometry = arc_geometry(endpoints, radii, rotation, flags);
                add(&mut bounds, transform(end), work)?;
                if let Some(ArcGeometry {
                    center,
                    radii: (rx, ry),
                    rotation: (sin, cos),
                    start,
                    sweep,
                }) = geometry
                {
                    let center = transform(center);
                    let u = (a * cos * rx + c * sin * rx, b * cos * rx + d * sin * rx);
                    let v = (-a * sin * ry + c * cos * ry, -b * sin * ry + d * cos * ry);
                    if ![center.0, center.1, u.0, u.1, v.0, v.1, start, sweep]
                        .into_iter()
                        .all(f64::is_finite)
                    {
                        return Err("SVG path numeric range exceeded");
                    }
                    for (axis, (center, u, v)) in [(center.0, u.0, v.0), (center.1, u.1, v.1)]
                        .into_iter()
                        .enumerate()
                    {
                        let radius = u.hypot(v);
                        for (angle, value) in [
                            (v.atan2(u), center + radius),
                            (v.atan2(u) + PI, center - radius),
                        ] {
                            let delta = if sweep >= 0. {
                                angle - start
                            } else {
                                start - angle
                            }
                            .rem_euclid(TAU);
                            if delta > 0. && delta < sweep.abs() {
                                *work = work
                                    .checked_sub(1)
                                    .ok_or("SVG path operation limit exceeded")?;
                                if !value.is_finite() {
                                    return Err("SVG path numeric range exceeded");
                                }
                                bounds[axis] = bounds[axis].min(value);
                                bounds[axis + 2] = bounds[axis + 2].max(value);
                            }
                        }
                    }
                }
            }
            Segment::Close => {}
        }
        Ok(())
    })?;
    Ok(if bounds[0].is_finite() {
        bounds
    } else {
        [0.; 4]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_tangents_preserve_curve_direction_and_degenerate_controls() {
        for (source, expected) in [
            ("M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0", [(0., 1.), (0., 1.)]),
            ("M5 0A5 5 0 1 0 -5 0A5 5 0 1 0 5 0", [(0., -1.), (0., -1.)]),
            ("M0 6A6 3 90 0 1 0 -6", [(-1., 0.), (1., 0.)]),
            (
                "M5 0L5 0C5 0 5 7 -5 0C5 -7 5 0 5 0L5 0",
                [(0., 1.), (0., 1.)],
            ),
            (
                "M0 0Q0 0 10 0Q10 0 10 0A1 1 0 0 1 10 0",
                [(1., 0.), (1., 0.)],
            ),
            ("M0 0C0 5 5 5 5 0S10 -5 10 0", [(0., 1.), (0., 1.)]),
            ("M0 0Q5 5 10 0T20 0", [(1., 1.), (1., 1.)]),
            ("M0 0C0 5 5 5 5 0L10 0", [(0., 1.), (1., 0.)]),
            ("M0 0A0 5 0 0 1 10 0", [(1., 0.), (1., 0.)]),
        ] {
            let paths = parse(source, 0.02, &mut 10_000, false).unwrap();
            assert!(!paths[0].closed);
            for (actual, expected) in paths[0].tangents.into_iter().zip(expected) {
                let expected: (f64, f64) = expected;
                let a = actual.0.hypot(actual.1);
                let b = expected.0.hypot(expected.1);
                assert!((actual.0 / a - expected.0 / b).abs() < 1e-12, "{source}");
                assert!((actual.1 / a - expected.1 / b).abs() < 1e-12, "{source}");
            }
        }
    }

    #[test]
    fn endpoint_metadata_resets_at_moveto_and_keeps_zero_length_paths() {
        let paths = parse(
            "M0 0L0 0M1 1Q1 1 1 1M5 0A5 5 0 0 1 -5 0Z",
            0.02,
            &mut 10_000,
            false,
        )
        .unwrap();
        assert_eq!(paths.len(), 3);
        assert_eq!(paths[0].tangents, [(0., 0.); 2]);
        assert_eq!(paths[1].tangents, [(0., 0.); 2]);
        assert!(paths[2].closed);
        assert!(paths[2].tangents[0].1 > 0.);
    }

    #[test]
    fn exact_endpoint_tangents_keep_existing_flattening_and_work_limits() {
        let circle = "M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0";
        // One moveto point and eighteen chords per semicircle, unchanged by
        // retaining tangents. No extra subdivision is needed to orient caps.
        let required = circle.len() + 37;
        for budget in [0, circle.len(), required - 1] {
            assert!(parse(circle, 0.02, &mut { budget }, false).is_err());
        }
        let mut remaining = required;
        let paths = parse(circle, 0.02, &mut remaining, false).unwrap();
        assert_eq!(remaining, 0);
        assert_eq!(paths[0].points.len(), 37);
        let cubic = "M5 0C5 7 -5 7 -5 0C-5 -7 5 -7 5 0";
        let mut remaining = 10_000;
        parse(cubic, 0.02, &mut remaining, false).unwrap();
        let required = 10_000 - remaining;
        assert!(parse(cubic, 0.02, &mut { required - 1 }, false).is_err());
        assert!(parse(cubic, 0.02, &mut { required }, false).is_ok());
    }
}
