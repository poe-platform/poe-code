//! Vega path layout applies scale to raw arc parameters, then bounds cubic arcs.
//! SVG painting retains the authored geometry and its canonical affine transform.
use std::f64::consts::{FRAC_PI_2, TAU};
use svg_renderer_rust::{PathSegment, visit_path};

pub(crate) fn scaled(source: &str, scale: f64, work: &mut usize) -> Result<String, &'static str> {
    if !scale.is_finite() || scale < 0. {
        return Err("Invalid Vega symbol scale");
    }
    let point = |(x, y): (f64, f64)| -> Result<String, &'static str> {
        let (x, y) = (x * scale, y * scale);
        if !x.is_finite() || !y.is_finite() {
            return Err("Vega path numeric range exceeded");
        }
        Ok(format!("{x},{y}"))
    };
    let mut output = String::new();
    visit_path(source, work, |segment, work| {
        let command = match segment {
            PathSegment::Move(p) => format!("M{}", point(p)?),
            PathSegment::Line([_, p]) => format!("L{}", point(p)?),
            PathSegment::Cubic([_, a, b, c]) => {
                format!("C{} {} {}", point(a)?, point(b)?, point(c)?)
            }
            PathSegment::Quadratic([_, a, b]) => format!("Q{} {}", point(a)?, point(b)?),
            PathSegment::Arc([_, end], radii, rotation, [large, sweep]) => format!(
                "A{} {rotation} {} {} {}",
                point(radii)?,
                u8::from(large),
                u8::from(sweep),
                point(end)?
            ),
            PathSegment::Close => "Z".into(),
        };
        *work = work
            .checked_sub(1 + command.len() / 64)
            .ok_or("Vega path operation limit exceeded")?;
        if output.len().saturating_add(command.len()) > 16_777_216 {
            return Err("Vega SVG output byte limit exceeded");
        }
        output.push_str(&command);
        Ok(())
    })?;
    Ok(output)
}

fn add(bounds: &mut [f64; 4], [x, y]: [f64; 2]) -> Result<(), &'static str> {
    if !x.is_finite() || !y.is_finite() {
        return Err("Vega path numeric range exceeded");
    }
    bounds[0] = bounds[0].min(x);
    bounds[1] = bounds[1].min(y);
    bounds[2] = bounds[2].max(x);
    bounds[3] = bounds[3].max(y);
    Ok(())
}

fn cubic(bounds: &mut [f64; 4], p: [[f64; 2]; 4]) -> Result<(), &'static str> {
    if !p.into_iter().flatten().all(f64::is_finite) {
        return Err("Vega path numeric range exceeded");
    }
    add(bounds, p[3])?;
    for axis in 0..2 {
        let [x0, x1, x2, x3] = p.map(|p| p[axis]);
        let a = x3 - x0 + 3. * x1 - 3. * x2;
        let b = x0 + x2 - 2. * x1;
        let c = x0 - x1;
        let roots = if a.abs() > 1e-14 {
            let r = b * b + c * a;
            if r < 0. {
                continue;
            }
            let r = r.sqrt();
            [(-b + r) / a, (-b - r) / a]
        } else {
            [0.5 * c / b, 0.]
        };
        for t in roots {
            if t > 0. && t < 1. {
                let s = 1. - t;
                let value =
                    s * s * s * x0 + 3. * s * s * t * x1 + 3. * s * t * t * x2 + t * t * t * x3;
                if !value.is_finite() {
                    return Err("Vega path numeric range exceeded");
                }
                bounds[axis] = bounds[axis].min(value);
                bounds[axis + 2] = bounds[axis + 2].max(value);
            }
        }
    }
    Ok(())
}

pub(crate) fn bounds(
    source: &str,
    origin: [f64; 2],
    angle: f64,
    [sx, sy]: [f64; 2],
    work: &mut usize,
) -> Result<[f64; 4], &'static str> {
    if ![origin[0], origin[1], angle, sx, sy]
        .into_iter()
        .all(f64::is_finite)
    {
        return Err("Invalid Vega path transform");
    }
    let (sin, cos) = angle.to_radians().sin_cos();
    let rotate = |[x, y]: [f64; 2]| [cos * x - sin * y + origin[0], sin * x + cos * y + origin[1]];
    let scale = |(x, y): (f64, f64)| [x * sx, y * sy];
    let transform = |p| rotate(scale(p));
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    visit_path(source, work, |segment, work| {
        *work = work
            .checked_sub(1)
            .ok_or("Vega path operation limit exceeded")?;
        match segment {
            PathSegment::Move(p) | PathSegment::Line([_, p]) => add(&mut bounds, transform(p))?,
            PathSegment::Cubic(p) => cubic(&mut bounds, p.map(transform))?,
            PathSegment::Quadratic(p) => {
                let p = p.map(transform);
                if !p.into_iter().flatten().all(f64::is_finite) {
                    return Err("Vega path numeric range exceeded");
                }
                add(&mut bounds, p[2])?;
                for axis in 0..2 {
                    let [x0, x1, x2] = p.map(|p| p[axis]);
                    let t = (x0 - x1) / (x0 + x2 - 2. * x1);
                    if t > 0. && t < 1. {
                        let value = x0 + (x1 - x0) * t;
                        bounds[axis] = bounds[axis].min(value);
                        bounds[axis + 2] = bounds[axis + 2].max(value);
                    }
                }
            }
            PathSegment::Arc(endpoints, (rx, ry), rotation, [large, sweep]) => {
                let [start, end] = endpoints.map(scale);
                let (mut rx, mut ry) = ((rx * sx).abs(), (ry * sy).abs());
                if ![start[0], start[1], end[0], end[1], rx, ry]
                    .into_iter()
                    .all(f64::is_finite)
                {
                    return Err("Vega path numeric range exceeded");
                }
                if start == end {
                    return Ok(());
                }
                if rx == 0. || ry == 0. {
                    return add(&mut bounds, rotate(end));
                }
                let (rs, rc) = rotation.to_radians().sin_cos();
                let px = rc * (start[0] - end[0]) * 0.5 + rs * (start[1] - end[1]) * 0.5;
                let py = rc * (start[1] - end[1]) * 0.5 - rs * (start[0] - end[0]) * 0.5;
                let correction = px * px / (rx * rx) + py * py / (ry * ry);
                if correction > 1. {
                    let correction = correction.sqrt();
                    rx *= correction;
                    ry *= correction;
                }
                let [a00, a01, a10, a11] = [rc / rx, rs / rx, -rs / ry, rc / ry];
                let unit = |p: [f64; 2]| [a00 * p[0] + a01 * p[1], a10 * p[0] + a11 * p[1]];
                let [u, v] = [start, end].map(unit);
                let d = (v[0] - u[0]).powi(2) + (v[1] - u[1]).powi(2);
                let factor = (1. / d - 0.25).max(0.).sqrt() * if sweep == large { -1. } else { 1. };
                let center = [
                    0.5 * (u[0] + v[0]) - factor * (v[1] - u[1]),
                    0.5 * (u[1] + v[1]) + factor * (v[0] - u[0]),
                ];
                let start_angle = (u[1] - center[1]).atan2(u[0] - center[0]);
                let mut arc = (v[1] - center[1]).atan2(v[0] - center[0]) - start_angle;
                if ![center[0], center[1], start_angle, arc]
                    .into_iter()
                    .all(f64::is_finite)
                {
                    return Err("Vega path numeric range exceeded");
                }
                if arc < 0. && sweep {
                    arc += TAU;
                } else if arc > 0. && !sweep {
                    arc -= TAU;
                }
                let count = (arc.abs() / (FRAC_PI_2 + 0.001)).ceil() as usize;
                *work = work
                    .checked_sub(count)
                    .ok_or("Vega path operation limit exceeded")?;
                let [a00, a01, a10, a11] = [rc * rx, -rs * ry, rs * rx, rc * ry];
                let project =
                    |p: [f64; 2]| rotate([a00 * p[0] + a01 * p[1], a10 * p[0] + a11 * p[1]]);
                let mut previous = rotate(start);
                for i in 0..count {
                    let a = start_angle + i as f64 * arc / count as f64;
                    let b = start_angle + (i + 1) as f64 * arc / count as f64;
                    let half = 0.5 * (b - a);
                    let tangent = (8. / 3.) * (half * 0.5).sin().powi(2) / half.sin();
                    let (sa, ca) = a.sin_cos();
                    let (sb, cb) = b.sin_cos();
                    let c1 =
                        project([center[0] + ca - tangent * sa, center[1] + sa + tangent * ca]);
                    let point = [center[0] + cb, center[1] + sb];
                    let c2 = project([point[0] + tangent * sb, point[1] - tangent * cb]);
                    let end = project(point);
                    cubic(&mut bounds, [previous, c1, c2, end])?;
                    previous = end;
                }
            }
            PathSegment::Close => {}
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
    fn path_layout_is_bounded_and_rejects_nonfinite_intermediate_geometry() {
        assert!(scaled("M0,0L1,1", 2., &mut 0).is_err());
        assert!(scaled("M2,2", 1e308, &mut 1000).is_err());
        assert!(scaled("M0,0", f64::NAN, &mut 1000).is_err());
        assert!(bounds("M0,0A10,20 25 1 0 30,40", [0.; 2], 0., [1.; 2], &mut 0).is_err());
        assert!(bounds("M0,0C1,1 2,2 0,0", [0.; 2], 0., [1e308; 2], &mut 1000).is_err());
        assert!(bounds("M0,0A10,20 25 1 0 1,1", [0.; 2], 0., [1e308; 2], &mut 1000).is_err());
        let mut work = 1000;
        assert_eq!(
            bounds("M0,0L10,20", [3., 4.], 0., [2., 3.], &mut work).unwrap(),
            [3., 4., 23., 64.]
        );
        assert!(work < 1000);
    }
}
