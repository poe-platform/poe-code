//! Filled DrawingML compound strokes. All distances are points.
//! Dash traversal follows Poe Code's PDF stroke implementation, including
//! zero-length dashes and joining a dash across a closed subpath's seam.
use super::*;
use document_ast_rust::vector::{LineCap, LineJoin, Stroke, validate_stroke};

type Point = [f64; 2];
const TOLERANCE: f64 = 0.01;

struct Line {
    points: Vec<Point>,
    closed: bool,
    // A zero-length dash still has the source segment's direction.
    direction: Point,
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}
fn add(a: Point, b: Point) -> Point {
    [a[0] + b[0], a[1] + b[1]]
}
fn mul(a: Point, n: f64) -> Point {
    [a[0] * n, a[1] * n]
}
fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn length(a: Point) -> f64 {
    a[0].hypot(a[1])
}
fn normal(a: Point) -> Point {
    [-a[1], a[0]]
}
fn unit(a: Point) -> Point {
    mul(a, 1. / length(a))
}

fn same_point(a: Point, b: Point) -> bool {
    let scale = a.into_iter().chain(b).map(f64::abs).fold(1., f64::max);
    // Arc endpoints can differ by floating-point roundoff across platforms.
    // This is far below an EMU, including after scaling a group.
    length(sub(a, b)) <= 1e-12 + 32. * f64::EPSILON * scale
}

fn push(points: &mut Vec<Point>, p: Point, work: &mut usize) -> Result<(), String> {
    pay(work, 64)?;
    for n in p {
        coordinate(n)?;
    }
    if points.last().is_none_or(|last| !same_point(*last, p)) {
        points.push(p);
    }
    Ok(())
}

fn flatten_curve(
    points: &mut Vec<Point>,
    p: [Point; 4],
    width: f64,
    depth: u8,
    work: &mut usize,
) -> Result<(), String> {
    pay(work, 128)?;
    let chord = sub(p[3], p[0]);
    let len = length(chord);
    let polygon = length(sub(p[1], p[0])) + length(sub(p[2], p[1])) + length(sub(p[3], p[2]));
    let tolerance = TOLERANCE.min(width / 1024.);
    let flat = if len == 0. {
        polygon <= tolerance
    } else {
        let direction = mul(chord, 1. / len);
        let distance = p[1..3]
            .iter()
            .all(|v| cross(sub(*v, p[0]), direction).abs() <= tolerance);
        // Bound the offset error too: a very wide stroke needs closer samples
        // than its centerline alone would suggest. Collinear reversals must split.
        let tangent = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[3], p[2])]
            .into_iter()
            .filter(|d| length(*d) > 0.)
            .all(|d| width * (1. - dot(unit(d), direction)).max(0.) <= tolerance);
        distance && tangent && polygon - len <= tolerance
    };
    if flat || polygon <= tolerance {
        return push(points, p[3], work);
    }
    if depth == 24 {
        return Err("Compound curve exceeds its subdivision limit".into());
    }
    let a = mul(add(p[0], p[1]), 0.5);
    let b = mul(add(p[1], p[2]), 0.5);
    let c = mul(add(p[2], p[3]), 0.5);
    let d = mul(add(a, b), 0.5);
    let e = mul(add(b, c), 0.5);
    let f = mul(add(d, e), 0.5);
    flatten_curve(points, [p[0], a, d, f], width, depth + 1, work)?;
    flatten_curve(points, [f, e, c, p[3]], width, depth + 1, work)
}

fn flatten(path: &Path, width: f64, work: &mut usize) -> Result<Vec<Line>, String> {
    let mut lines = Vec::new();
    let mut points = Vec::new();
    let mut pen = None;
    let mut start = [0.; 2];
    let mut drawn = false;
    for segment in &path.segments {
        pay(work, 128)?;
        match segment {
            PathSegment::MoveTo(p) => {
                if drawn {
                    lines.push(Line {
                        points: std::mem::take(&mut points),
                        closed: false,
                        direction: [1., 0.],
                    });
                }
                points.clear();
                drawn = false;
                push(&mut points, *p, work)?;
                pen = Some(*p);
                start = *p;
            }
            PathSegment::LineTo(p) => {
                let before = pen.ok_or("Drawing path must start with moveTo")?;
                if points.is_empty() {
                    push(&mut points, before, work)?;
                }
                push(&mut points, *p, work)?;
                pen = Some(*p);
                drawn = true;
            }
            PathSegment::CurveTo(p) => {
                let before = pen.ok_or("Drawing path must start with moveTo")?;
                for n in p {
                    coordinate(*n)?;
                }
                if points.is_empty() {
                    push(&mut points, before, work)?;
                }
                flatten_curve(
                    &mut points,
                    [before, [p[0], p[1]], [p[2], p[3]], [p[4], p[5]]],
                    width,
                    0,
                    work,
                )?;
                pen = Some([p[4], p[5]]);
                drawn = true;
            }
            PathSegment::Close => {
                pen.ok_or("Drawing path must start with moveTo")?;
                if points.len() > 1 && same_point(*points.last().unwrap(), points[0]) {
                    points.pop();
                }
                if !points.is_empty() {
                    lines.push(Line {
                        points: std::mem::take(&mut points),
                        closed: true,
                        direction: [1., 0.],
                    });
                }
                pen = Some(start);
                drawn = false;
            }
        }
    }
    if drawn {
        lines.push(Line {
            points,
            closed: false,
            direction: [1., 0.],
        });
    }
    Ok(lines)
}

fn dashed(lines: Vec<Line>, stroke: &Stroke, work: &mut usize) -> Result<Vec<Line>, String> {
    if stroke.dash.is_empty() {
        return Ok(lines);
    }
    let count = stroke.dash.len() * if stroke.dash.len() % 2 == 1 { 2 } else { 1 };
    let cycle = stroke.dash.iter().sum::<f64>() * if stroke.dash.len() % 2 == 1 { 2. } else { 1. };
    if !cycle.is_finite() || cycle == 0. {
        return Err("Invalid compound dash cycle".into());
    }
    let value = |i: usize| stroke.dash[i % stroke.dash.len()];
    let mut result: Vec<Line> = Vec::new();
    for line in lines {
        let first = result.len();
        let mut index = 0;
        let mut phase = stroke.dash_offset.rem_euclid(cycle);
        while phase > 0. {
            pay(work, 64)?;
            if phase < value(index) {
                break;
            }
            phase -= value(index);
            index = (index + 1) % count;
        }
        let mut remaining = value(index) - phase;
        let mut run = Vec::new();
        let n = line.points.len();
        let edges = n.saturating_sub(1) + usize::from(line.closed && n > 1);
        for i in 0..edges {
            let a = line.points[i];
            let b = line.points[(i + 1) % n];
            let delta = sub(b, a);
            let len = length(delta);
            if len / cycle * count as f64 > *work as f64 / 64. {
                return Err("Compound dash exceeds its work limit".into());
            }
            let direction = unit(delta);
            let mut distance = 0.;
            let point = |d| {
                if d == len {
                    b
                } else {
                    add(a, mul(direction, d))
                }
            };
            while len - distance > 8. * f64::EPSILON * len.max(1.) {
                let start = point(distance);
                while remaining <= 0. {
                    pay(work, 128)?;
                    if index % 2 == 0 {
                        if value(index) == 0. {
                            result.push(Line {
                                points: vec![start],
                                closed: false,
                                direction,
                            });
                        }
                        if !run.is_empty() {
                            result.push(Line {
                                points: std::mem::take(&mut run),
                                closed: false,
                                direction,
                            });
                        }
                    }
                    index = (index + 1) % count;
                    remaining = value(index);
                }
                let step = remaining.min(len - distance);
                if distance + step == distance {
                    return Err("Compound dash exceeds numeric limits".into());
                }
                pay(work, 64)?;
                distance += step;
                remaining -= step;
                if index % 2 == 0 {
                    if run.is_empty() {
                        push(&mut run, start, work)?;
                    }
                    push(&mut run, point(distance), work)?;
                }
            }
        }
        if !run.is_empty() {
            result.push(Line {
                points: run,
                closed: false,
                direction: line.direction,
            });
        }
        if line.closed
            && result.len() > first
            && result[first].points.first() == line.points.first()
            && result.last().and_then(|r| r.points.last()) == line.points.first()
        {
            if result.len() == first + 1 {
                result[first].closed = true;
                result[first].points.pop();
            } else {
                let mut last = result.pop().unwrap();
                pay(work, result[first].points.len().saturating_mul(64))?;
                last.points.extend_from_slice(&result[first].points[1..]);
                result[first] = last;
            }
        }
    }
    Ok(result)
}

fn arc_points(
    points: &mut Vec<Point>,
    center: Point,
    from: Point,
    angle: f64,
    work: &mut usize,
) -> Result<(), String> {
    let radius = length(from);
    if radius == 0. {
        return push(points, center, work);
    }
    let tolerance = TOLERANCE.min(radius / 1024.);
    let step = (2. * (1. - (tolerance / radius).min(1.)).acos()).max(1e-6);
    let count = (angle.abs() / step).ceil().max(1.) as usize;
    pay(work, count.saturating_mul(64))?;
    for i in 1..=count {
        let (s, c) = (angle * i as f64 / count as f64).sin_cos();
        push(
            points,
            add(
                center,
                [from[0] * c - from[1] * s, from[0] * s + from[1] * c],
            ),
            work,
        )?;
    }
    Ok(())
}

fn boundary(
    line: &Line,
    distance: f64,
    stroke: &Stroke,
    work: &mut usize,
) -> Result<Vec<Point>, String> {
    let mut result = Vec::new();
    let n = line.points.len();
    for i in 0..n {
        let p = line.points[i];
        let before = (i > 0 || line.closed).then(|| unit(sub(p, line.points[(i + n - 1) % n])));
        let after = (i + 1 < n || line.closed).then(|| unit(sub(line.points[(i + 1) % n], p)));
        let (Some(before), Some(after)) = (before, after) else {
            push(
                &mut result,
                add(p, mul(normal(before.or(after).unwrap()), distance)),
                work,
            )?;
            continue;
        };
        let a = mul(normal(before), distance);
        let b = mul(normal(after), distance);
        let turn = cross(before, after);
        let cosine = dot(before, after).clamp(-1., 1.);
        let miter = (cosine > -1. + 1e-12).then(|| mul(add(a, b), 1. / (1. + cosine)));
        let outer = turn * distance < 0.;
        if distance == 0. || cosine > 1. - 1e-12 {
            push(&mut result, add(p, b), work)?;
        } else if !outer && miter.is_some() {
            let reach = length(sub(p, line.points[(i + n - 1) % n]))
                .min(length(sub(line.points[(i + 1) % n], p)));
            // Smooth curve samples can be shorter than the outline radius.
            // Their inner offsets must stay continuous, even past a sample.
            if cosine >= 0. || dot(miter.unwrap(), before).abs() <= reach {
                push(&mut result, add(p, miter.unwrap()), work)?;
            } else {
                // The inner offsets of a short, nearly reversed segment can
                // meet far beyond both adjacent segments. Keep the local
                // concave join; nonzero winding removes its overlapping edge.
                push(&mut result, add(p, a), work)?;
                push(&mut result, p, work)?;
                push(&mut result, add(p, b), work)?;
            }
        } else if stroke.line_join == LineJoin::Miter
            && miter.is_some_and(|m| length(m) <= stroke.miter_limit * distance.abs())
        {
            push(&mut result, add(p, miter.unwrap()), work)?;
        } else {
            push(&mut result, add(p, a), work)?;
            if stroke.line_join == LineJoin::Round {
                let angle = if turn.abs() < 1e-12 {
                    -std::f64::consts::PI * distance.signum()
                } else {
                    turn.atan2(cosine)
                };
                arc_points(&mut result, p, a, angle, work)?;
            } else {
                push(&mut result, add(p, b), work)?;
            }
        }
    }
    Ok(result)
}

fn contour(output: &mut Path, points: &[Point], work: &mut usize) -> Result<(), String> {
    pay(work, points.len().saturating_mul(64).saturating_add(64))?;
    if let Some((first, rest)) = points.split_first() {
        for point in points {
            for value in point {
                coordinate(*value)?;
            }
        }
        output.segments.push(PathSegment::MoveTo(*first));
        output
            .segments
            .extend(rest.iter().copied().map(PathSegment::LineTo));
        output.segments.push(PathSegment::Close);
    }
    Ok(())
}

/// Expand a compound outline into filled contours, leaving the source untouched.
/// `sng` returns None so callers can keep their native simple-stroke renderer.
/// Curves/round joins are flattened within 0.01pt; traversal, subdivision, dashes
/// and output allocations share the caller's work budget. Fill with NonZero.
pub fn compound_line(
    path: &Path,
    stroke: &Stroke,
    kind: &str,
    work: &mut usize,
) -> Result<Option<Path>, String> {
    let bands: &[[f64; 2]] = match kind {
        "sng" => return Ok(None),
        "dbl" => &[[-0.5, -1. / 6.], [1. / 6., 0.5]],
        "thickThin" => &[[-0.5, 0.], [0.25, 0.5]],
        "thinThick" => &[[-0.5, -0.25], [0., 0.5]],
        "tri" => &[[-0.5, -1. / 3.], [-1. / 6., 1. / 6.], [1. / 3., 0.5]],
        _ => return Err("Invalid drawing compound outline".into()),
    };
    Ok(Some(stroke_bands(path, stroke, bands, work)?))
}

/// Expand a simple stroke into filled contours, preserving caps, joins and dashes.
/// Used when effects need the painted boundary instead of the path's centerline.
pub fn stroke_outline(path: &Path, stroke: &Stroke, work: &mut usize) -> Result<Path, String> {
    stroke_bands(path, stroke, &[[-0.5, 0.5]], work)
}

fn stroke_bands(path: &Path, stroke: &Stroke, bands: &[[f64; 2]], work: &mut usize) -> Result<Path, String> {
    validate_stroke(stroke)?;
    coordinate(stroke.width)?;
    let mut output = Path::default();
    if stroke.width == 0. {
        return Ok(output);
    }
    let lines = dashed(flatten(path, stroke.width, work)?, stroke, work)?;
    for line in lines {
        for [lo, hi] in bands {
            let (lo, hi) = (lo * stroke.width, hi * stroke.width);
            let half = (hi - lo) / 2.;
            let middle = (lo + hi) / 2.;
            if line.points.len() < 2 {
                if line.points.is_empty() || stroke.line_cap == LineCap::Butt || line.closed {
                    continue;
                }
                let center = add(line.points[0], mul(normal(line.direction), middle));
                let mut points = Vec::new();
                if stroke.line_cap == LineCap::Round {
                    let from = mul(normal(line.direction), half);
                    push(&mut points, add(center, from), work)?;
                    arc_points(&mut points, center, from, -std::f64::consts::TAU, work)?;
                } else {
                    for [x, y] in [[-1., 1.], [1., 1.], [1., -1.], [-1., -1.]] {
                        push(
                            &mut points,
                            add(
                                center,
                                add(
                                    mul(line.direction, x * half),
                                    mul(normal(line.direction), y * half),
                                ),
                            ),
                            work,
                        )?;
                    }
                }
                contour(&mut output, &points, work)?;
                continue;
            }
            let mut high = boundary(&line, hi, stroke, work)?;
            let mut low = boundary(&line, lo, stroke, work)?;
            if line.closed {
                contour(&mut output, &high, work)?;
                low.reverse();
                contour(&mut output, &low, work)?;
                continue;
            }
            let first = line.points[0];
            let last = *line.points.last().unwrap();
            let start_direction = unit(sub(line.points[1], first));
            let end_direction = unit(sub(last, line.points[line.points.len() - 2]));
            if stroke.line_cap == LineCap::Square {
                for side in [&mut high, &mut low] {
                    side[0] = sub(side[0], mul(start_direction, half));
                    let last = side.last_mut().unwrap();
                    *last = add(*last, mul(end_direction, half));
                }
            }
            if stroke.line_cap == LineCap::Round {
                arc_points(
                    &mut high,
                    add(last, mul(normal(end_direction), middle)),
                    mul(normal(end_direction), half),
                    -std::f64::consts::PI,
                    work,
                )?;
            }
            pay(work, low.len().saturating_mul(64))?;
            high.extend(low.into_iter().rev());
            if stroke.line_cap == LineCap::Round {
                arc_points(
                    &mut high,
                    add(first, mul(normal(start_direction), middle)),
                    mul(normal(start_direction), -half),
                    -std::f64::consts::PI,
                    work,
                )?;
            }
            contour(&mut output, &high, work)?;
        }
    }
    Ok(output)
}
