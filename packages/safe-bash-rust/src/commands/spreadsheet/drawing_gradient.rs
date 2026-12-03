//! DrawingML rectangular path gradients, following Microsoft's fillToRect example:
//! https://learn.microsoft.com/en-us/answers/questions/2247174/
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn rectangular(
    gradient: &Element,
    path: &Element,
    [left, top, width, height]: [f64; 4],
    [x, y, right, bottom]: [f64; 4],
    stops: &[(f64, String, f64)],
    id: &str,
    defs: &mut String,
) -> Result<(), String> {
    let rectangle = |node| -> Result<[f64; 4], String> {
        Ok([
            left + percent(node, "l")? * width,
            top + percent(node, "t")? * height,
            left + (1. - percent(node, "r")?) * width,
            top + (1. - percent(node, "b")?) * height,
        ])
    };
    let outer = rectangle(child(gradient, MAIN, "tileRect"))?;
    let inner = rectangle(child(path, MAIN, "fillToRect"))?;
    let [l, t, r, b] = outer;
    let [il, it, ir, ib] = inner;
    if !outer
        .iter()
        .chain(&inner)
        .chain(&[x, y, right, bottom])
        .all(|v| v.is_finite())
        || l >= r
        || t >= b
        || x >= right
        || y >= bottom
    {
        return Err("Invalid rectangular gradient bounds".into());
    }
    if il > ir || it > ib || il < l || ir > r || it < t || ib > b {
        return Err("Rectangular gradient focus outside its tile cannot be displayed yet".into());
    }
    // At each point t is the largest normalized distance from the inner rectangle.
    // Paint successive maxima over the previous result, rather than four disjoint
    // sectors whose antialiased edges leave translucent seams. Both paints agree
    // at every boundary. A separate luminance mask applies stop opacity once.
    let mut planes: Vec<[f64; 3]> = Vec::new();
    let mut layers = Vec::new();
    for [x1, y1, x2, y2] in [
        [il, it, il, t],
        [ir, it, r, it],
        [il, ib, il, b],
        [il, it, l, it],
    ] {
        if x1 == x2 && y1 == y2 {
            continue;
        }
        let plane = if x1 == x2 {
            [0., 1. / (y2 - y1), -y1 / (y2 - y1)]
        } else {
            [1. / (x2 - x1), 0., -x1 / (x2 - x1)]
        };
        if plane.iter().any(|v| !v.is_finite()) {
            return Err("Rectangular gradient exceeds numeric range".into());
        }
        let mut polygon = vec![[l, t], [r, t], [r, b], [l, b]];
        for previous in &planes {
            let delta = [
                plane[0] - previous[0],
                plane[1] - previous[1],
                plane[2] - previous[2],
            ];
            let distance = |p: [f64; 2]| delta[0] * p[0] + delta[1] * p[1] + delta[2];
            let mut clipped = Vec::new();
            for i in 0..polygon.len() {
                let a = polygon[i];
                let b = polygon[(i + 1) % polygon.len()];
                let da = distance(a);
                let db = distance(b);
                if da >= 0. {
                    clipped.push(a);
                }
                if (da >= 0.) != (db >= 0.) {
                    let fraction = da / (da - db);
                    clipped.push([
                        a[0] + fraction * (b[0] - a[0]),
                        a[1] + fraction * (b[1] - a[1]),
                    ]);
                }
            }
            polygon = clipped;
        }
        let mut data = String::new();
        for (i, [px, py]) in polygon.into_iter().enumerate() {
            write!(data, "{}{px:.6} {py:.6}", if i == 0 { 'M' } else { 'L' }).unwrap();
        }
        if !data.is_empty() {
            data.push('Z');
        }
        planes.push(plane);
        layers.push(([x1, y1, x2, y2], data));
    }
    let first = stops
        .iter()
        .take_while(|s| s.0 == 0.)
        .last()
        .unwrap_or(&stops[0]);
    let last = stops.last().unwrap();
    let transparent = stops.iter().any(|s| s.2 != 1.);
    let mut colors = String::new();
    let mut alphas = String::new();
    for (is_alpha, content) in [(false, &mut colors), (true, &mut alphas)] {
        if is_alpha && !transparent {
            continue;
        }
        let suffix = if is_alpha { "alpha" } else { "color" };
        let paint = |stop: &(f64, String, f64)| {
            if is_alpha {
                let a = (stop.2 * 255.).round() as u8;
                format!("#{a:02X}{a:02X}{a:02X}")
            } else {
                stop.1.clone()
            }
        };
        write!(
            content,
            r#"<rect x="{x:.6}" y="{y:.6}" width="{:.6}" height="{:.6}" fill="{}"/>"#,
            right - x,
            bottom - y,
            paint(last)
        )
        .unwrap();
        if layers.is_empty() {
            write!(
                content,
                r#"<rect x="{l:.6}" y="{t:.6}" width="{:.6}" height="{:.6}" fill="{}"/>"#,
                r - l,
                b - t,
                paint(first)
            )
            .unwrap();
        }
        for (i, ([x1, y1, x2, y2], data)) in layers.iter().enumerate() {
            if data.is_empty() {
                continue;
            }
            let name = format!("{id}-{suffix}-{i}");
            write!(defs, r#"<linearGradient id="{name}" gradientUnits="userSpaceOnUse" x1="{x1:.6}" y1="{y1:.6}" x2="{x2:.6}" y2="{y2:.6}">"#).unwrap();
            for stop in stops {
                write!(
                    defs,
                    r#"<stop offset="{:.6}" stop-color="{}"/>"#,
                    stop.0,
                    paint(stop)
                )
                .unwrap();
            }
            defs.push_str("</linearGradient>");
            write!(content, r#"<path d="{data}" fill="url(#{name})"/>"#).unwrap();
        }
    }
    let w = right - x;
    let h = bottom - y;
    let mask = if transparent {
        write!(defs, r#"<mask id="{id}-opacity" maskUnits="userSpaceOnUse" x="{x:.6}" y="{y:.6}" width="{w:.6}" height="{h:.6}" mask-type="luminance">{alphas}</mask>"#).unwrap();
        format!(r#" mask="url(#{id}-opacity)""#)
    } else {
        String::new()
    };
    // Cover actual painted bounds, including outlines/arrowheads; use a viewBox
    // to retain logical coordinates with negative bounds. Padding never wraps.
    write!(defs, r#"<pattern id="{id}" patternUnits="userSpaceOnUse" x="{x:.6}" y="{y:.6}" width="{w:.6}" height="{h:.6}" viewBox="{x:.6} {y:.6} {w:.6} {h:.6}"><g{mask}>{colors}</g></pattern>"#).unwrap();
    Ok(())
}
