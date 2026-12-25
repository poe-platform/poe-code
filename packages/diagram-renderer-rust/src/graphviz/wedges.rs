use super::*;

// Wedge weights describe polar angles, counterclockwise from the right.
pub(super) fn wedges(node: &GvLayoutNode) -> Option<Vec<(&str, String)>> {
    let a = &node.attributes;
    if !matches!(a.get("shape").unwrap_or("ellipse"), "ellipse" | "oval" | "circle" | "doublecircle")
        || !a.get("style")?.split(',').any(|s| s.trim() == "wedged")
    {
        return None;
    }
    let fill = a.get("fillcolor")?;
    if !fill.contains(':') {
        return None;
    }
    let mut colors = vec![];
    for entry in fill.split(':') {
        let (color, weight) = entry.split_once(';').unwrap_or((entry, "0"));
        let Ok(weight) = weight.trim().parse::<f64>() else { return Some(vec![]); };
        if !weight.is_finite() || weight < 0. {
            return Some(vec![]);
        }
        colors.push((color, weight));
    }
    let total: f64 = colors.iter().map(|c| c.1).sum();
    let unspecified = colors.iter().filter(|c| c.1 == 0.).count();
    let share = if unspecified == 0 { 0. } else { (1. - total).max(0.) / unspecified as f64 };
    let inset = if a.get("shape") == Some("doublecircle") { 4. } else { 0. };
    let (x, y, rx, ry) = (node.x, node.y, (node.width / 2. - inset).max(1.), (node.height / 2. - inset).max(1.));
    let angle = |fraction: f64| {
        if fraction >= 1. { return std::f64::consts::TAU; }
        let angle = fraction * std::f64::consts::TAU;
        (rx * angle.sin()).atan2(ry * angle.cos()).rem_euclid(std::f64::consts::TAU)
    };
    let mut start = 0.;
    let mut paths = vec![];
    for (i, &(color, weight)) in colors.iter().enumerate() {
        let end = if i == colors.len() - 1 { 1. } else { (start + if weight == 0. { share } else { weight }).min(1.) };
        if end <= start {
            continue;
        }
        let (from, to) = (angle(start), angle(end));
        let mut d = format!("M{},{}L{},{}", gv_fmt(x), gv_fmt(y), gv_fmt(x + rx * from.cos()), gv_fmt(y - ry * from.sin()));
        // The editable vector format uses cubic curves, at most a quarter ellipse each.
        let count = ((to - from) / std::f64::consts::FRAC_PI_2).ceil() as usize;
        for j in 0..count {
            let t0 = from + (to - from) * j as f64 / count as f64;
            let t1 = from + (to - from) * (j + 1) as f64 / count as f64;
            let k = 4. / 3. * ((t1 - t0) / 4.).tan();
            d.push_str(&format!("C{},{} {},{} {},{}",
                gv_fmt(x + rx * (t0.cos() - k * t0.sin())), gv_fmt(y - ry * (t0.sin() + k * t0.cos())),
                gv_fmt(x + rx * (t1.cos() + k * t1.sin())), gv_fmt(y - ry * (t1.sin() - k * t1.cos())),
                gv_fmt(x + rx * t1.cos()), gv_fmt(y - ry * t1.sin())));
        }
        d.push('Z');
        paths.push((color, d));
        start = end;
    }
    Some(paths)
}
