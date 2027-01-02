use super::*;
fn boundary_angle(p: &[f64; 2]) -> f64 {
    if p[0] > 0. {
        FRAC_PI_2 - p[1]
    } else {
        1.5 * PI + p[1]
    }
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
                            ring.push(projection.spherical(lon, lat));
                        }
                    }
                }
            }
            if ring.len() > 1 && ring.first() == ring.last() {
                ring.pop();
            }
            if !ring.is_empty() {
                rings.push(ring);
            }
        }
    }
    let mut complete = Vec::new();
    let mut fragments = Vec::new();
    for ring in &rings {
        let start = fragments.len();
        let mut current = vec![ring[0]];
        for i in 0..ring.len() {
            budget.charge(1)?;
            let a = ring[i];
            let b = ring[(i + 1) % ring.len()];
            if (a[0] - b[0]).abs() > PI {
                let numerator =
                    a[1].cos() * a[0].sin() * b[1].sin() - a[1].sin() * b[1].cos() * b[0].sin();
                let denominator = a[1].cos() * b[1].cos() * (b[0] - a[0]).sin();
                let latitude = (numerator / denominator).atan();
                let edge = PI * a[0].signum();
                current.push([edge, latitude]);
                fragments.push(std::mem::take(&mut current));
                current.push([-edge, latitude]);
            }
            current.push(b);
        }
        if fragments.len() == start {
            complete.push(current);
        } else {
            current.extend_from_slice(&fragments[start][1..]);
            fragments[start] = current;
        }
    }
    if fragments.is_empty() {
        let vectors = rings
            .iter()
            .map(|ring| ring.iter().copied().map(circle_clip::xyz).collect())
            .collect::<Vec<_>>();
        if circle_clip::contains(&vectors, [0., 0., -1.], budget)? {
            complete.push(vec![
                [-PI, FRAC_PI_2],
                [0., FRAC_PI_2],
                [PI, FRAC_PI_2],
                [PI, -FRAC_PI_2],
                [0., -FRAC_PI_2],
                [-PI, -FRAC_PI_2],
                [-PI, FRAC_PI_2],
            ]);
        }
    } else {
        complete.extend(circle_clip::join(
            fragments,
            boundary_angle,
            |end, target, ring, budget| {
                let start = boundary_angle(end);
                let end = start + (boundary_angle(target) - start).rem_euclid(2. * PI);
                let mut k = (start / PI).floor() as i64 + 1;
                while (k as f64) * PI < end {
                    budget.charge(3)?;
                    let latitude = if k % 2 == 1 { -FRAC_PI_2 } else { FRAC_PI_2 };
                    let side = if k % 2 == 1 { PI } else { -PI };
                    ring.extend([[side, latitude], [0., latitude], [-side, latitude]]);
                    k += 1;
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
                .map(|p| projection.unrotate(p[0].clamp(-PI + 1e-12, PI - 1e-12), p[1]))
                .collect()
        })
        .collect())
}
