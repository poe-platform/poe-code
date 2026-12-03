//! SVG element opacity composites the completed element once, including overlaps.
use super::*;

pub(super) struct Group {
    pub(super) bounds: [f64; 4],
    pub(super) content: Vec<String>,
    pub(super) opacity: Option<f64>,
}

pub(super) fn value(attrs: &BTreeMap<String, String>, key: &str) -> Result<f64, String> {
    let value = attrs.get(key).map_or("1", |v| v.trim());
    let (number, scale) = value.strip_suffix('%').map_or((value, 1.), |n| (n, 100.));
    number
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .map(|n| (n / scale).clamp(0., 1.))
        .ok_or_else(|| format!("Invalid SVG {key}"))
}

// Bound a form by the visible page in its parent's coordinate system, rather
// than the object's fill geometry: strokes, italic glyphs and filters can extend
// beyond that geometry. These operations contain only the current scope's CTM.
pub(super) fn clip(ops: &[String], bounds: [f64; 4]) -> Result<Option<[f64; 4]>, String> {
    let [a, b, c, d, e, f] = bounds::matrix(ops, [1., 0., 0., 1., 0., 0.])?;
    let scale = a.abs().max(b.abs()).max(c.abs()).max(d.abs());
    if scale == 0. {
        return Ok(None);
    }
    let [a, b, c, d] = [a / scale, b / scale, c / scale, d / scale];
    let det = a * d - b * c;
    if det == 0. {
        return Ok(None);
    }
    let mut result = None;
    for [x, y] in [
        [bounds[0], bounds[1]],
        [bounds[0], bounds[3]],
        [bounds[2], bounds[1]],
        [bounds[2], bounds[3]],
    ] {
        let x = (x - e) / scale;
        let y = (y - f) / scale;
        let p = [(d * x - c * y) / det, (a * y - b * x) / det];
        if p.iter().any(|v| !v.is_finite()) {
            return Err("SVG opacity bounds exceed numeric range".into());
        }
        bounds::union(&mut result, [p[0], p[1], p[0], p[1]]);
    }
    Ok(result)
}

pub(super) fn finish(
    ops: &mut Vec<String>,
    start: usize,
    bounds: [f64; 4],
    opacity: f64,
    groups: &mut Vec<Group>,
    work: &mut usize,
) -> Result<(), String> {
    if opacity == 1. || ops.len() == start {
        return Ok(());
    }
    *work = work
        .checked_sub(256)
        .ok_or("SVG opacity groups exceed limit")?;
    let content = ops.split_off(start);
    let index = groups.len();
    groups.push(Group {
        bounds,
        content,
        opacity: Some(opacity),
    });
    ops.extend([
        "q".into(),
        format!("/OG{index} gs"),
        format!("/O{index} Do"),
        "Q".into(),
    ]);
    Ok(())
}

pub(super) fn grayscale(groups: &mut [Group]) -> Result<(), String> {
    for group in groups {
        mask::grayscale(&mut group.content)?;
    }
    Ok(())
}

pub(super) fn objects(
    groups: Vec<Group>,
    first: usize,
    work: &mut usize,
) -> Result<(String, String, Vec<Vec<u8>>), String> {
    let mut forms = String::new();
    let mut states = String::new();
    let mut objects = Vec::new();
    for (index, group) in groups.into_iter().enumerate() {
        let id = first + objects.len();
        forms.push_str(&format!("/O{index} {id} 0 R\n"));
        let transparency = if let Some(alpha) = group.opacity {
            let alpha = num(alpha);
            states.push_str(&format!(
                "/OG{index} << /Type /ExtGState /ca {alpha} /CA {alpha} >>\n"
            ));
            "/Group << /S /Transparency /I true /K false /CS /DeviceRGB >>"
        } else {
            ""
        };
        let bbox = group.bounds.map(num).join(" ");
        objects.push(mask::stream(
            &format!(
                "/Type /XObject /Subtype /Form /BBox [{bbox}] {transparency} /Resources 6 0 R"
            ),
            &group.content,
            work,
        )?);
    }
    Ok((forms, states, objects))
}

pub(super) fn paint(
    alpha: [f64; 2],
    states: &mut Vec<[f64; 2]>,
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
    if alpha == [1.; 2] {
        return Ok(());
    }
    *work = work
        .checked_sub(states.len().saturating_mul(16))
        .ok_or("SVG opacity states exceed limit")?;
    let index = if let Some(index) = states.iter().position(|value| *value == alpha) {
        index
    } else {
        *work = work
            .checked_sub(128)
            .ok_or("SVG opacity states exceed limit")?;
        states.push(alpha);
        states.len() - 1
    };
    ops.push(format!("/A{index} gs"));
    Ok(())
}
