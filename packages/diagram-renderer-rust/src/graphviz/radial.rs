use super::*;

pub(super) fn gradient(node: &GvLayoutNode, id: &str) -> Option<String> {
    let a = &node.attributes;
    if !a
        .get("style")
        .unwrap_or("")
        .split(',')
        .any(|style| style.trim() == "radial")
    {
        return None;
    }
    if matches!(a.get("shape"), Some("none" | "plaintext")) {
        return Some(String::new());
    }
    let Some(colors) = a.get("fillcolor").filter(|color| color.contains(':')) else {
        return Some(String::new());
    };
    // Graphviz radial fills ignore weights and use only the first two colors.
    let stops = colors.split(':').take(2).enumerate().map(|(offset, entry)| {
        let color = entry.split(';').next().unwrap_or("").trim();
        let [r, g, b, alpha] = crate::geometry::color(color).unwrap_or([0, 0, 0, 255]);
        format!(
            "<stop offset=\"{offset}\" stop-color=\"#{r:02x}{g:02x}{b:02x}\" stop-opacity=\"{}\"/>",
            gv_fmt(f64::from(alpha) / 255.)
        )
    }).collect::<String>();
    let angle = gv_numeric(a.get("gradientangle"), 0., 0.).trunc();
    let radians = angle.to_radians();
    let x = if angle == 0. {
        50.
    } else {
        (50. + 50. * radians.cos()).round()
    };
    let y = if angle == 0. {
        50.
    } else {
        (50. - 50. * radians.sin()).round()
    };
    Some(format!(
        "<defs><radialGradient id=\"{id}\" cx=\"50%\" cy=\"50%\" r=\"75%\" fx=\"{x}%\" fy=\"{y}%\">{stops}</radialGradient></defs>"
    ))
}
