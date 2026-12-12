//! DrawingML stroke geometry, using the presentation reader's units and rules.
use super::*;
use document_ast_rust::vector::{LineCap, LineJoin, Stroke};

fn ratio(node: &Element, name: &str) -> Result<f64, String> {
    let value = attr(node, name).ok_or("Missing drawing outline percentage")?;
    let (value, scale) = value
        .strip_suffix('%')
        .map_or((value, 100000.), |v| (v, 100.));
    value
        .parse::<f64>()
        .ok()
        .map(|v| v / scale)
        .filter(|v| v.is_finite() && (0. ..=1000.).contains(v))
        .ok_or_else(|| "Invalid drawing outline percentage".into())
}

pub(super) fn read(
    lines: &[Option<&Element>],
    width: f64,
    work: &mut usize,
) -> Result<Stroke, String> {
    // Apache POI DrawShape.getStroke renders authored zero widths as 0.25pt.
    let mut stroke = Stroke {
        width: if width == 0. { 0.25 } else { width },
        line_join: LineJoin::Round,
        ..Stroke::default()
    };
    let cap = lines.iter().flatten().find_map(|n| attr(n, "cap"))
        .unwrap_or("flat");
    stroke.line_cap = match cap {
        "flat" => LineCap::Butt,
        "rnd" => LineCap::Round,
        "sq" => LineCap::Square,
        _ => return Err("Invalid drawing outline cap".into()),
    };
    fn join(node: &Element) -> Option<&Element> {
        children(node)
            .find(|n| n.namespace == MAIN && matches!(local(n), "round" | "bevel" | "miter"))
    }
    if let Some(node) = lines.iter().flatten().find_map(|n| join(n)) {
        stroke.line_join = match local(node) {
            "round" => LineJoin::Round,
            "bevel" => LineJoin::Bevel,
            _ => {
                // A limit below one always bevels a non-collinear join; SVG
                // requires at least one, which produces the same geometry.
                stroke.miter_limit = if attr(node, "lim").is_some() {
                    ratio(node, "lim")?
                } else {
                    8.
                }
                .max(1.);
                LineJoin::Miter
            }
        };
    }
    fn dash(node: &Element) -> Option<&Element> {
        children(node).find(|n| n.namespace == MAIN && matches!(local(n), "prstDash" | "custDash"))
    }
    if let Some(node) = lines.iter().flatten().find_map(|n| dash(n)) {
        if local(node) == "custDash" {
            for stop in children(node).filter(|n| n.namespace == MAIN && local(n) == "ds") {
                if stroke.dash.len() >= 2048 {
                    return Err("Drawing outline dash exceeds its limit".into());
                }
                pay(work, 32)?;
                for key in ["d", "sp"] {
                    stroke.dash.push(ratio(stop, key)? * stroke.width);
                }
            }
            if stroke.dash.is_empty() || stroke.dash.iter().sum::<f64>() == 0. {
                return Err("Invalid drawing outline dash cycle".into());
            }
        } else {
            let pattern: &[f64] = match attr(node, "val").ok_or("Missing drawing outline dash")? {
                "solid" => &[],
                "dot" => &[1., 3.],
                "sysDot" => &[1., 1.],
                "dash" => &[4., 3.],
                "sysDash" => &[3., 1.],
                "lgDash" => &[8., 3.],
                "dashDot" => &[4., 3., 1., 3.],
                "lgDashDot" => &[8., 3., 1., 3.],
                "lgDashDotDot" => &[8., 3., 1., 3., 1., 3.],
                "sysDashDot" => &[3., 1., 1., 1.],
                "sysDashDotDot" => &[3., 1., 1., 1., 1., 1.],
                _ => return Err("Unsupported drawing outline dash".into()),
            };
            pay(work, pattern.len().saturating_mul(16))?;
            stroke.dash = pattern.iter().map(|v| v * stroke.width).collect();
        }
        // Office includes round caps in dash lengths, and square caps in
        // presets only (LibreOffice lineproperties.cxx468–480). SVG adds caps.
        // Unlike ODF, our stroke geometry supports true zero-length dots.
        if stroke.line_cap == LineCap::Round
            || (stroke.line_cap == LineCap::Square && local(node) == "prstDash")
        {
            for pair in stroke.dash.as_chunks_mut::<2>().0 {
                if pair[0] >= stroke.width {
                    pair[0] -= stroke.width;
                    pair[1] += stroke.width;
                }
            }
        }
    }
    Ok(stroke)
}
