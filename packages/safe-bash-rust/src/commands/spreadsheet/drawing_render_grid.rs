//! Chart grid strokes and minor intervals, independent of axis tick visibility.
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn outline(out: &mut String, axis: Option<&Element>, minor: bool, style: u32,
    theme: &[Node], id: &str, size: [f64; 2], work: &mut usize) -> Result<Option<String>, String> {
    let Some(grid) = axis.and_then(|a| child(a, if minor { "minorGridlines" } else { "majorGridlines" })) else { return Ok(None); };
    let line = child(grid, "spPr").and_then(|p| main_child(p, "ln"));
    Ok(Some(line_outline(out, line, minor, style, theme, id, size, work)?))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn line_outline(out: &mut String, line: Option<&Element>, minor: bool, style: u32,
    theme: &[Node], id: &str, size: [f64; 2], work: &mut usize) -> Result<String, String> {
    // Axes and major grids share the same automatic theme line style.
    // Chart style tint is the placeholder for the theme's subtle line. Keep
    // both transform chains unrounded until DrawingML color resolution.
    let mut automatic = None;
    for node in walk(theme) {
        pay(work, 64)?;
        if node.namespace == MAIN && local(node) == "fmtScheme" {
            automatic = main_child(node, "lnStyleLst").and_then(|e| main_child(e, "ln"));
            break;
        }
    }
    let color = if automatic.is_some() {
        let token = if !minor && style >= 33 { "dk1" } else { "tx1" };
        let tint = if minor { if style >= 41 { 90000 } else { 50000 } } else { 75000 };
        parse(&format!(r#"<a:color xmlns:a="{MAIN}"><a:schemeClr val="{token}"><a:tint val="{tint}"/></a:schemeClr></a:color>"#), work)?
    } else { Vec::new() };
    let automatic = match automatic { Some(line) => Some((line, root(&color)?, 1.)), None => None };
    let shape::ChartOutline { defs, attributes: outline, .. } = if line.is_some() || automatic.is_some() {
        shape::chart_outline([line, None], automatic, "var(--chart-line)", theme, id, [0., 0., size[0], size[1]], work)?
    } else { shape::ChartOutline { attributes: r#"stroke="var(--chart-line)" stroke-width="1""#.into(), ..Default::default() } };
    out.push_str(&defs);
    Ok(outline)
}

pub(super) fn line(out: &mut String, outline: &str, position: f64, horizontal_axis: bool,
    [left, top, width, height]: [f64; 4], work: &mut usize) -> Result<(), String> {
    if !position.is_finite() { return Ok(()); }
    pay(work, outline.len().saturating_add(256))?;
    if horizontal_axis {
        write!(out, r#"<path d="M{position:.3} {top:.3}v{height:.3}" fill="none" {outline}/>"#).unwrap();
    } else {
        write!(out, r#"<path d="M{left:.3} {position:.3}h{width:.3}" fill="none" {outline}/>"#).unwrap();
    }
    Ok(())
}

pub(super) fn minor_values(node: &Element, [min, max, origin, major]: [f64; 4],
    log_base: Option<f64>, work: &mut usize) -> Result<Vec<f64>, String> {
    let mut values = Vec::new();
    if let Some(base) = log_base {
        // Subdivide logarithmic intervals in value space (2..9 for base ten).
        let first = min.log(base).floor();
        let count = (max.log(base).ceil() - first).max(0.) as usize;
        pay(work, count.checked_mul(8 * 32).ok_or(LIMIT)?)?;
        for i in 0..count {
            let start = base.powf(first + i as f64);
            for part in 1..9 {
                let value = start * (1. + (base - 1.) * part as f64 / 9.);
                if value >= min && value <= max { values.push(value); }
            }
        }
    } else {
        // Excel's automatic minor unit is one fifth of the major interval.
        let step = number(node, "minorUnit").filter(|n| *n > 0.).unwrap_or(major / 5.);
        let first = ((min - origin) / step).ceil();
        let count = (((max - origin) / step - first + 0.00001).floor().max(-1.) + 1.) as usize;
        pay(work, count.checked_mul(32).ok_or(LIMIT)?)?;
        for i in 0..count {
            let value = origin + (first + i as f64) * step;
            let position = (value - origin) / major;
            if (position - position.round()).abs() >= 0.0000001 { values.push(value); }
        }
    }
    Ok(values)
}
