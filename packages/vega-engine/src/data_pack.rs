use super::*;
// Sequential front-chain circle packing. The boundary is kept as indices,
// avoiding recursion and allocating one pair of links per input circle.
pub(super) fn circles(circles: &mut [[f64; 3]], budget: &mut Budget) -> Result<f64> {
    let n = circles.len();
    if n == 0 {
        return Ok(0.);
    }
    circles[0][0] = 0.;
    circles[0][1] = 0.;
    if n == 1 {
        return Ok(circles[0][2]);
    }
    circles[0][0] = -circles[1][2];
    circles[1][0] = circles[0][2];
    circles[1][1] = 0.;
    if n > 2 {
        let p = tangent(circles[1], circles[0], circles[2][2]);
        circles[2][0] = p[0];
        circles[2][1] = p[1];
        let mut next = vec![0; n];
        let mut prev = vec![0; n];
        next[0] = 1;
        next[1] = 2;
        next[2] = 0;
        prev[0] = 2;
        prev[1] = 0;
        prev[2] = 1;
        let mut a = 0;
        let mut b = 1;
        for i in 3..n {
            loop {
                budget.charge(1)?;
                let p = tangent(circles[a], circles[b], circles[i][2]);
                circles[i][0] = p[0];
                circles[i][1] = p[1];
                let mut forward = next[b];
                let mut backward = prev[a];
                let mut fd = circles[b][2];
                let mut bd = circles[a][2];
                let mut collision = false;
                loop {
                    budget.charge(1)?;
                    if fd <= bd {
                        if overlaps(circles[i], circles[forward]) {
                            b = forward;
                            next[a] = b;
                            prev[b] = a;
                            collision = true;
                            break;
                        }
                        fd += circles[forward][2];
                        forward = next[forward];
                    } else {
                        if overlaps(circles[i], circles[backward]) {
                            a = backward;
                            next[a] = b;
                            prev[b] = a;
                            collision = true;
                            break;
                        }
                        bd += circles[backward][2];
                        backward = prev[backward];
                    }
                    if forward == next[backward] {
                        break;
                    }
                }
                if collision {
                    continue;
                }
                next[a] = i;
                prev[i] = a;
                next[i] = b;
                prev[b] = i;
                let score = |index: usize| {
                    let x = circles[index];
                    let y = circles[next[index]];
                    let r = x[2] + y[2];
                    if r == 0. {
                        return 0.;
                    }
                    let cx = (x[0] * y[2] + y[0] * x[2]) / r;
                    let cy = (x[1] * y[2] + y[1] * x[2]) / r;
                    cx * cx + cy * cy
                };
                let mut best = score(a);
                let mut current = next[i];
                while current != i {
                    budget.charge(1)?;
                    let candidate = score(current);
                    if candidate < best {
                        a = current;
                        best = candidate;
                    }
                    current = next[current];
                }
                b = next[a];
                break;
            }
        }
    }
    let enclosing = enclose(circles, budget)?;
    for circle in circles {
        circle[0] -= enclosing[0];
        circle[1] -= enclosing[1];
    }
    Ok(enclosing[2])
}
fn tangent(a: [f64; 3], b: [f64; 3], radius: f64) -> [f64; 2] {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let distance = dx.hypot(dy);
    if distance == 0. {
        return [a[0] + a[2] + radius, a[1]];
    }
    let ar = a[2] + radius;
    let br = b[2] + radius;
    let along = (distance * distance + ar * ar - br * br) / (2. * distance);
    let height = (ar * ar - along * along).max(0.).sqrt();
    [
        a[0] + (along * dx + height * dy) / distance,
        a[1] + (along * dy - height * dx) / distance,
    ]
}
fn overlaps(a: [f64; 3], b: [f64; 3]) -> bool {
    let radius = a[2] + b[2] - 1e-6;
    radius > 0. && (a[0] - b[0]).hypot(a[1] - b[1]) < radius
}
fn contains(a: [f64; 3], b: [f64; 3]) -> bool {
    a[2] + 1e-8 * a[2].max(1.) >= (a[0] - b[0]).hypot(a[1] - b[1]) + b[2]
}
fn pair(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    if contains(a, b) {
        return a;
    }
    if contains(b, a) {
        return b;
    }
    let d = (a[0] - b[0]).hypot(a[1] - b[1]);
    let radius = (d + a[2] + b[2]) / 2.;
    let t = (radius - a[2]) / d;
    [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), radius]
}
fn triple(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<[f64; 3]> {
    let row = |p: [f64; 3]| {
        [
            2. * (p[0] - a[0]),
            2. * (p[1] - a[1]),
            p[0] * p[0] + p[1] * p[1] - p[2] * p[2] - (a[0] * a[0] + a[1] * a[1] - a[2] * a[2]),
            2. * (p[2] - a[2]),
        ]
    };
    let b = row(b);
    let c = row(c);
    let det = b[0] * c[1] - b[1] * c[0];
    if det.abs() < 1e-12 {
        return None;
    }
    let ux = (b[2] * c[1] - b[1] * c[2]) / det;
    let uy = (b[0] * c[2] - b[2] * c[0]) / det;
    let vx = (b[3] * c[1] - b[1] * c[3]) / det;
    let vy = (b[0] * c[3] - b[3] * c[0]) / det;
    let aa = vx * vx + vy * vy - 1.;
    let bb = 2. * ((ux - a[0]) * vx + (uy - a[1]) * vy + a[2]);
    let cc = (ux - a[0]).powi(2) + (uy - a[1]).powi(2) - a[2] * a[2];
    let radius = if aa.abs() < 1e-12 {
        -cc / bb
    } else {
        let discriminant = bb * bb - 4. * aa * cc;
        if discriminant < 0. {
            return None;
        }
        (-bb - discriminant.sqrt()) / (2. * aa)
    };
    if radius.is_finite() && radius >= 0. {
        Some([ux + vx * radius, uy + vy * radius, radius])
    } else {
        None
    }
}
fn enclose(circles: &[[f64; 3]], budget: &mut Budget) -> Result<[f64; 3]> {
    let mut boundary = Vec::<usize>::new();
    let mut enclosing = [0., 0., -1.];
    let mut index = 0;
    while index < circles.len() {
        budget.charge(1)?;
        if contains(enclosing, circles[index]) {
            index += 1;
            continue;
        }
        let mut candidates = boundary.clone();
        candidates.push(index);
        let mut best = None;
        let mut best_basis = Vec::new();
        let mut offer = |circle: [f64; 3], basis: Vec<usize>| {
            if best.is_none_or(|best: [f64; 3]| circle[2] < best[2])
                && candidates.iter().all(|&i| contains(circle, circles[i]))
            {
                best = Some(circle);
                best_basis = basis;
            }
        };
        for &i in &candidates {
            offer(circles[i], vec![i]);
        }
        for (j, &i) in candidates.iter().enumerate() {
            for &k in &candidates[j + 1..] {
                offer(pair(circles[i], circles[k]), vec![i, k]);
            }
        }
        for a in 0..candidates.len() {
            for b in a + 1..candidates.len() {
                for c in b + 1..candidates.len() {
                    budget.charge(1)?;
                    let (i, j, k) = (candidates[a], candidates[b], candidates[c]);
                    if let Some(circle) = triple(circles[i], circles[j], circles[k]) {
                        offer(circle, vec![i, j, k]);
                    }
                }
            }
        }
        enclosing = best.ok_or("Unable to enclose packed circles")?;
        boundary = best_basis;
        index = 0;
    }
    Ok(enclosing)
}
