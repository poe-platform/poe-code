use super::*;
type Point = [f64; 3];
pub(super) fn xyz(p: [f64; 2]) -> Point {
    [p[1].cos() * p[0].cos(), p[1].cos() * p[0].sin(), p[1].sin()]
}
fn dot(a: Point, b: Point) -> f64 {
    a.into_iter().zip(b).map(|(a, b)| a * b).sum()
}
fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn same(a: Point, b: Point) -> bool {
    a.into_iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-9)
}
fn boundary(t: f64, r: f64) -> Point {
    [r.cos(), r.sin() * t.sin(), r.sin() * t.cos()]
}
fn boundary_angle(p: Point) -> f64 {
    p[1].atan2(p[2]).rem_euclid(2. * PI)
}
fn geographic(projection: &Projection, p: Point) -> [f64; 2] {
    projection.unrotate(p[1].atan2(p[0]), p[2].clamp(-1., 1.).asin())
}

pub(super) fn line(
    projection: &Projection,
    points: &[[f64; 2]],
    budget: &mut Budget,
) -> Result<Vec<Vec<[f64; 2]>>> {
    budget.charge(points.len())?;
    budget.items(points.len().saturating_mul(4))?;
    let threshold = projection.clip_angle.to_radians().cos();
    let visible = |p: [f64; 2]| p[0].cos() * p[1].cos() > threshold;
    let equal = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).abs() < 1e-6 && (a[1] - b[1]).abs() < 1e-6;
    // Intersect the great-circle plane with x = cos(clipAngle) and the unit sphere.
    let intersections = |a: [f64; 2], b: [f64; 2]| -> Option<[[f64; 2]; 2]> {
        let normal = cross(xyz(a), xyz(b));
        let norm = dot(normal, normal);
        let determinant = norm - normal[0] * normal[0];
        if determinant == 0. {
            return None;
        }
        let factor = -threshold * normal[0] / determinant;
        let center = [
            threshold * norm / determinant + factor * normal[0],
            factor * normal[1],
            factor * normal[2],
        ];
        let direction = [0., -normal[2], normal[1]];
        let length = dot(direction, direction);
        let offset = dot(center, direction);
        let discriminant = offset * offset - length * (dot(center, center) - 1.);
        if discriminant < 0. {
            return None;
        }
        Some([-1., 1.].map(|sign| {
            let t = (-offset + sign * discriminant.sqrt()) / length;
            let p = std::array::from_fn::<_, 3, _>(|i| center[i] + t * direction[i]);
            [p[1].atan2(p[0]), p[2].clamp(-1., 1.).asin()]
        }))
    };
    let between = |a: [f64; 2], b: [f64; 2], p: [f64; 2]| {
        let left = a[0].min(b[0]);
        let right = a[0].max(b[0]);
        let delta = right - left;
        if (delta - PI).abs() < 1e-6 {
            (a[1] + b[1] > 0.)
                ^ (p[1]
                    < if (p[0] - left).abs() < 1e-6 {
                        a[1]
                    } else {
                        b[1]
                    })
        } else if delta < 1e-6 {
            p[1] >= a[1].min(b[1]) && p[1] <= a[1].max(b[1])
        } else {
            (delta > PI) ^ (p[0] >= left && p[0] <= right)
        }
    };
    let mut result = Vec::new();
    let mut current = Vec::new();
    let mut previous = None;
    for point in points {
        budget.charge(1)?;
        let point = projection.spherical(point[0], point[1]);
        let shown = visible(point);
        if let Some(before) = previous {
            let was_shown = visible(before);
            if shown != was_shown {
                let (a, b) = if shown {
                    (point, before)
                } else {
                    (before, point)
                };
                let edge = intersections(a, b).map_or(a, |pair| pair[0]);
                current.push(edge);
                if !shown {
                    result.push(std::mem::take(&mut current));
                }
            } else if threshold.abs() > 1e-6
                && ((threshold > 0.) ^ shown)
                && let Some(pair) = intersections(point, before)
                && between(point, before, pair[0])
            {
                if threshold > 0. {
                    result.push(pair.to_vec());
                } else {
                    current.push(pair[1]);
                    result.push(std::mem::take(&mut current));
                    current.push(pair[0]);
                }
            }
        }
        if shown && current.last().is_none_or(|last| !equal(*last, point)) {
            current.push(point);
        }
        previous = Some(point);
    }
    if !current.is_empty() {
        result.push(current);
    }
    for segment in &mut result {
        budget.charge(segment.len())?;
        for point in segment {
            *point = projection.unrotate(point[0], point[1]);
        }
    }
    Ok(result)
}

// Intersect a minor great-circle arc with x >= cos(radius). The arc is a*cos(t)+u*sin(t),
// so intersections are roots of a scalar sinusoid, including two crossings when both ends are hidden.
fn edge(a: Point, b: Point, threshold: f64, budget: &mut Budget) -> Result<Vec<(Point, Point)>> {
    budget.charge(1)?;
    let cosine = dot(a, b).clamp(-1., 1.);
    let length = cosine.acos();
    let sine = length.sin();
    if length < 1e-12 {
        return Ok(if a[0] >= threshold {
            vec![(a, b)]
        } else {
            vec![]
        });
    }
    if sine.abs() < 1e-12 {
        return Err("Ambiguous antipodal polygon edge".into());
    }
    let u = std::array::from_fn::<_, 3, _>(|i| (b[i] - a[i] * cosine) / sine);
    let point = |t: f64| std::array::from_fn::<_, 3, _>(|i| a[i] * t.cos() + u[i] * t.sin());
    let amplitude = a[0].hypot(u[0]);
    let mut cuts = vec![0., length];
    if amplitude > 1e-15 && threshold.abs() <= amplitude {
        let phase = u[0].atan2(a[0]);
        let offset = (threshold / amplitude).clamp(-1., 1.).acos();
        for sign in [-1., 1.] {
            for turn in -1..=1 {
                let t = phase + sign * offset + turn as f64 * 2. * PI;
                if t > 1e-10 && t < length - 1e-10 {
                    cuts.push(t);
                }
            }
        }
    }
    cuts.sort_by(f64::total_cmp);
    cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-10);
    let mut result = Vec::new();
    for t in cuts.windows(2) {
        if point((t[0] + t[1]) / 2.)[0] >= threshold {
            result.push((
                if t[0] == 0. { a } else { point(t[0]) },
                if t[1] == length { b } else { point(t[1]) },
            ));
        }
    }
    Ok(result)
}
pub(super) fn contains(rings: &[Vec<Point>], point: Point, budget: &mut Budget) -> Result<bool> {
    let mut winding = 0.;
    let mut area = 0.;
    for ring in rings {
        if ring.len() < 3 {
            continue;
        }
        for i in 0..ring.len() {
            budget.charge(1)?;
            let a = ring[i];
            let b = ring[(i + 1) % ring.len()];
            winding += dot(point, cross(a, b)).atan2(dot(a, b) - dot(a, point) * dot(b, point));
        }
        let a = ring[0];
        for i in 1..ring.len() - 1 {
            let b = ring[i];
            let c = ring[i + 1];
            area -= 2. * dot(a, cross(b, c)).atan2(1. + dot(a, b) + dot(b, c) + dot(c, a));
        }
    }
    Ok(if area < -1e-12 {
        winding < PI
    } else {
        winding < -PI
    })
}
pub(super) fn polygon(
    projection: &Projection,
    values: &R,
    budget: &mut Budget,
) -> Result<Vec<Vec<[f64; 2]>>> {
    let mut rings = Vec::new();
    if let Some(values) = values.as_array() {
        for value in values.iter() {
            let mut ring = Vec::new();
            if let Some(points) = value.as_array() {
                for point in points.iter() {
                    budget.charge(1)?;
                    if let Some(p) = point.as_array()
                        && p.len() >= 2
                    {
                        let lon = p[0].number();
                        let lat = p[1].number();
                        if lon.is_finite() && lat.is_finite() {
                            ring.push(xyz(projection.spherical(lon, lat)));
                        }
                    }
                }
            }
            if ring.len() > 1 && same(ring[0], *ring.last().unwrap()) {
                ring.pop();
            }
            if !ring.is_empty() {
                rings.push(ring);
            }
        }
    }
    let radius = projection.clip_angle.to_radians();
    let threshold = radius.cos();
    let mut complete = Vec::new();
    let mut fragments: Vec<Vec<Point>> = Vec::new();
    for ring in &rings {
        let start = fragments.len();
        let mut current = Vec::new();
        for i in 0..ring.len() {
            for (a, b) in edge(ring[i], ring[(i + 1) % ring.len()], threshold, budget)? {
                if current.last().is_some_and(|p| !same(*p, a)) {
                    fragments.push(std::mem::take(&mut current));
                }
                if current.is_empty() {
                    current.push(a);
                }
                current.push(b);
            }
        }
        if !current.is_empty() {
            fragments.push(current);
        }
        if fragments.len() > start + 1
            && same(
                *fragments.last().unwrap().last().unwrap(),
                fragments[start][0],
            )
        {
            let mut last = fragments.pop().unwrap();
            last.extend_from_slice(&fragments[start][1..]);
            fragments[start] = last;
        }
        if fragments.len() == start + 1
            && same(fragments[start][0], *fragments[start].last().unwrap())
        {
            complete.push(fragments.pop().unwrap());
        }
    }
    if fragments.is_empty() {
        if contains(&rings, boundary(PI, radius), budget)? {
            let start = 1.5 * PI - radius;
            complete.push(
                (0..=180)
                    .map(|i| boundary(start + i as f64 * PI / 90., radius))
                    .collect(),
            );
        }
    } else {
        complete.extend(join(
            fragments,
            |p| boundary_angle(*p),
            |end, target, ring, budget| {
                let end = boundary_angle(*end);
                let distance = (boundary_angle(*target) - end).rem_euclid(2. * PI);
                // The boundary nudge follows Vega's tangent-intersection convention.
                let mut t = end + 1e-6;
                while t < end + distance + 1e-6 {
                    budget.charge(1)?;
                    ring.push(boundary(t, radius));
                    t += PI / 90.;
                }
                Ok(())
            },
            budget,
        )?);
    }

    budget.items(complete.iter().map(Vec::len).sum())?;
    Ok(complete
        .into_iter()
        .map(|ring| {
            ring.into_iter()
                .map(|p| geographic(projection, p))
                .collect()
        })
        .collect())
}

pub(super) fn join<P: Clone>(
    fragments: Vec<Vec<P>>,
    angle: impl Fn(&P) -> f64,
    arc: impl Fn(&P, &P, &mut Vec<P>, &mut Budget) -> Result<()>,
    budget: &mut Budget,
) -> Result<Vec<Vec<P>>> {
    budget.charge(fragments.len().saturating_mul(fragments.len()))?;
    let mut next = Vec::with_capacity(fragments.len());
    for fragment in &fragments {
        let end = angle(fragment.last().unwrap());
        let index = (0..fragments.len())
            .min_by(|&a, &b| {
                let distance = |i: usize| (angle(&fragments[i][0]) - end).rem_euclid(2. * PI);
                distance(a).total_cmp(&distance(b))
            })
            .unwrap();
        next.push(index);
    }
    let mut complete = Vec::new();
    let mut visited = vec![false; fragments.len()];
    for start in 0..fragments.len() {
        if visited[start] {
            continue;
        }
        let mut ring = Vec::new();
        let mut current = start;
        loop {
            if visited[current] {
                if current != start {
                    return Err("Invalid polygon boundary joins".into());
                }
                break;
            }
            visited[current] = true;
            ring.extend_from_slice(&fragments[current]);
            arc(
                fragments[current].last().unwrap(),
                &fragments[next[current]][0],
                &mut ring,
                budget,
            )?;
            current = next[current];
        }
        if let Some(first) = ring.first() {
            ring.push(first.clone());
        }
        complete.push(ring);
    }
    Ok(complete)
}
