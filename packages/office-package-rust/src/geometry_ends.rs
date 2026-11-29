//! Office line decorations in the shared vector AST. Dimensions are in points.
use super::*;

/// Construct independent line-end paths using endpoint tangents, including
/// Bézier controls and repeated points. Filled markers use the outline paint.
/// Source paths and XML remain unchanged; output and traversal are budgeted.
pub fn line_ends(
    path: &Path,
    stroke: f64,
    ends: [Option<&Element>; 2],
    work: &mut usize,
) -> Result<Vec<PaintedPath>, String> {
    if coordinate(stroke)? < 0. {
        return Err("Invalid drawing outline width".into());
    }
    if stroke == 0.
        || ends
            .iter()
            .all(|e| e.is_none_or(|e| attr(e, "type").unwrap_or("none") == "none"))
    {
        return Ok(Vec::new());
    }
    let mut endpoints = [None; 2];
    let mut pen = [0.; 2];
    let mut start = pen;
    let mut begun = false;
    for segment in &path.segments {
        pay(work, 128)?;
        let controls = match segment {
            PathSegment::MoveTo(point) => {
                pen = [coordinate(point[0])?, coordinate(point[1])?];
                start = pen;
                begun = true;
                continue;
            }
            PathSegment::LineTo(point) => [pen, pen, *point],
            PathSegment::CurveTo(p) => [[p[0], p[1]], [p[2], p[3]], [p[4], p[5]]],
            PathSegment::Close => [pen, pen, start],
        };
        if !begun {
            return Err("Drawing path must start with moveTo".into());
        }
        for point in controls {
            for value in point {
                coordinate(value)?;
            }
        }
        let end = controls[2];
        if endpoints[0].is_none() {
            endpoints[0] = controls.iter().find(|p| **p != pen).map(|p| (pen, *p));
        }
        if let Some(next) = [controls[1], controls[0], pen]
            .into_iter()
            .find(|p| *p != end)
        {
            endpoints[1] = Some((end, next));
        }
        pen = end;
    }
    let mut markers = Vec::new();
    for (index, node) in ends.into_iter().enumerate() {
        let Some(node) = node else { continue };
        let kind = attr(node, "type").unwrap_or("none");
        match kind {
            "none" => continue,
            "arrow" | "triangle" | "stealth" | "diamond" | "oval" => {}
            _ => return Err("Unsupported drawing line end".into()),
        }
        // Reuse the existing presentation engine's 2/3/5 Office marker sizes
        // and minimum 2pt baseline, so hairline arrowheads remain visible.
        let size = |key| -> Result<f64, String> {
            Ok(stroke.max(2.)
                * match attr(node, key).unwrap_or("med") {
                    "sm" => 2.,
                    "med" => 3.,
                    "lg" => 5.,
                    _ => return Err("Invalid drawing line end size".into()),
                })
        };
        let length = coordinate(size("len")?)?;
        let half = coordinate(size("w")? / 2.)?;
        let Some((tip, next)) = endpoints[index] else {
            continue;
        };
        let delta = [next[0] - tip[0], next[1] - tip[1]];
        let distance = delta[0].hypot(delta[1]);
        let direction = [delta[0] / distance, delta[1] / distance];
        pay(work, 1024)?;
        use PathSegment::{Close, LineTo, MoveTo};
        let mut marker = Path::default();
        marker.segments = if kind == "oval" {
            let mut pen = [length / 2., 0.];
            marker.segments.push(MoveTo(pen));
            arc(&mut marker, &mut pen, length / 2., half, 0., 360., work)?;
            marker.segments.push(Close);
            marker.segments
        } else if kind == "diamond" {
            vec![
                MoveTo([-length / 2., 0.]),
                LineTo([0., -half]),
                LineTo([length / 2., 0.]),
                LineTo([0., half]),
                Close,
            ]
        } else {
            let mut points = vec![
                MoveTo([length, -half]),
                LineTo([0., 0.]),
                LineTo([length, half]),
            ];
            if kind == "stealth" {
                points.push(LineTo([length * 0.6, 0.]));
            }
            if kind != "arrow" {
                points.push(Close);
            }
            points
        };
        for segment in &mut marker.segments {
            let values: &mut [f64] = match segment {
                MoveTo(p) | LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                Close => continue,
            };
            for point in values.chunks_exact_mut(2) {
                let [x, y] = [point[0], point[1]];
                point[0] = coordinate(tip[0] + direction[0] * x - direction[1] * y)?;
                point[1] = coordinate(tip[1] + direction[1] * x + direction[0] * y)?;
            }
        }
        markers.push(PaintedPath {
            path: marker,
            fill: if kind == "arrow" {
                Fill::None
            } else {
                Fill::Normal
            },
            stroke: kind == "arrow",
        });
    }
    Ok(markers)
}
