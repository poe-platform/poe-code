//! Primary series paint follows XlsxWriter's chart writers (see LICENSE.XlsxWriter).
use super::inspection::{chart_child, plot_kind, plots};
use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChartColor {
    Automatic,
    /// Opaque CSS #RRGGBB. Theme colors and transformed colors remain Custom.
    Rgb(String),
    Custom,
}
fn fill(e: &Element) -> bool {
    e.namespace == MAIN
        && matches!(
            local(e),
            "noFill" | "solidFill" | "gradFill" | "blipFill" | "pattFill" | "grpFill"
        )
}
// A filled series uses spPr paint; lines/scatter use spPr/ln. Move the
// authored primary paint when that meaning changes, retaining line details.
pub(super) fn convert_paint(series: &mut Element, to_line: bool) -> Result<(), String> {
    let Some(shape) = super::types::child_mut(series, "spPr") else {
        return Ok(());
    };
    let source = if to_line {
        Some(&*shape)
    } else {
        main_child(shape, "ln")
    };
    let Some(source) = source else { return Ok(()) };
    let paints: Vec<_> = source
        .children
        .iter()
        .filter(|n| matches!(n, Node::Element(e) if fill(e)))
        .cloned()
        .collect();
    if paints.is_empty() {
        return Ok(());
    }
    if to_line
        && paints
            .iter()
            .any(|n| matches!(n, Node::Element(e) if matches!(local(e), "blipFill" | "grpFill")))
    {
        return Err("This series fill cannot be converted to a line paint".into());
    }
    shape
        .children
        .retain(|n| !matches!(n, Node::Element(e) if fill(e)));
    let target = if to_line {
        let line = ensure_child(
            shape,
            MAIN,
            "ln",
            &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
        );
        line.children
            .retain(|n| !matches!(n, Node::Element(e) if fill(e)));
        line
    } else {
        // The old stroke remains a valid outline on a filled series.
        shape
    };
    let index = if to_line {
        0
    } else {
        target.children.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == MAIN && matches!(local(e), "ln" | "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"))).unwrap_or(target.children.len())
    };
    target.children.splice(index..index, paints);
    target.self_closing = false;
    Ok(())
}
fn rgb(s: &str) -> bool {
    s.len() == 6 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
fn inspect(series: &Element, line: bool) -> ChartColor {
    let shape = chart_child(series, "spPr");
    let paint = if line {
        shape.and_then(|s| main_child(s, "ln"))
    } else {
        shape
    };
    let Some(paint) = paint else {
        return ChartColor::Automatic;
    };
    let mut fills = paint.children.iter().filter_map(|n| match n {
        Node::Element(e) if fill(e) => Some(e),
        _ => None,
    });
    let Some(paint) = fills.next() else {
        return ChartColor::Automatic;
    };
    if fills.next().is_some() || local(paint) != "solidFill" {
        return ChartColor::Custom;
    }
    let mut children = paint.children.iter().filter_map(|n| match n {
        Node::Element(e) => Some(e),
        _ => None,
    });
    let Some(color) = children.next() else {
        return ChartColor::Custom;
    };
    if children.next().is_some()
        || color.namespace != MAIN
        || local(color) != "srgbClr"
        || color.children.iter().any(|n| matches!(n, Node::Element(_)))
    {
        return ChartColor::Custom;
    }
    match attribute(color, "val").filter(|s| rgb(s)) {
        Some(value) => ChartColor::Rgb(format!("#{}", value.to_ascii_uppercase())),
        _ => ChartColor::Custom,
    }
}
pub(super) fn series_colors(chart: &Element) -> Vec<ChartColor> {
    let mut result = Vec::new();
    for plot in plots(chart) {
        let Some(kind) = plot_kind(plot) else {
            return vec![];
        };
        let line = matches!(kind, ChartKind::Line | ChartKind::Scatter);
        result.extend(plot.children.iter().filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(inspect(e, line)),
            _ => None,
        }));
    }
    result
}
/// Change primary paints by global series ordinal across supported plots. None
/// restores automatic paint. Explicit markers and point overrides remain intact.
/// Validate the whole batch before editing; unchanged edits return original XML.
pub fn set_chart_series_colors(
    source: &str,
    edits: &[(usize, Option<&str>)],
    work: &mut usize,
) -> Result<String, String> {
    pay(work, edits.len().saturating_mul(128))?;
    let mut requested = BTreeMap::new();
    for &(index, value) in edits {
        let color = match value {
            None => ChartColor::Automatic,
            Some(value) if value.starts_with('#') && rgb(&value[1..]) => {
                ChartColor::Rgb(value.to_ascii_uppercase())
            }
            _ => return Err("Invalid chart color; use #RRGGBB".into()),
        };
        if requested.insert(index, color).is_some() {
            return Err("Duplicate chart series color".into());
        }
    }
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let current = series_colors(chart);
    for &index in requested.keys() {
        if index >= current.len() {
            return Err("Unsupported chart series color target".into());
        }
    }
    requested.retain(|index, color| current[*index] != *color);
    if requested.is_empty() {
        pay(work, source.len())?;
        return Ok(source.into());
    }
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let chart = ensure_child(space, CHART, "chart", &[]);
    let area = ensure_child(chart, CHART, "plotArea", &[]);
    let mut index = 0;
    for plot in area.children.iter_mut().filter_map(|n| match n {
        Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
        _ => None,
    }) {
        let line = matches!(plot_kind(plot), Some(ChartKind::Line | ChartKind::Scatter));
        for series in plot.children.iter_mut().filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(e),
            _ => None,
        }) {
            let ordinal = index;
            index += 1;
            let Some(color) = requested.get(&ordinal) else {
                continue;
            };
            let shape = ensure_child(
                series,
                CHART,
                "spPr",
                &[
                    "invertIfNegative",
                    "pictureOptions",
                    "marker",
                    "explosion",
                    "dPt",
                    "dLbls",
                    "trendline",
                    "errBars",
                    "cat",
                    "val",
                    "xVal",
                    "yVal",
                    "smooth",
                    "extLst",
                ],
            );
            let paint = if line {
                ensure_child(
                    shape,
                    MAIN,
                    "ln",
                    &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                )
            } else {
                shape
            };
            paint
                .children
                .retain(|n| !matches!(n, Node::Element(e) if fill(e)));
            if let ChartColor::Rgb(color) = color {
                let replacement = parse(
                    &format!(
                        r#"<a:solidFill xmlns:a="{MAIN}"><a:srgbClr val="{}"/></a:solidFill>"#,
                        &color[1..]
                    ),
                    work,
                )?
                .remove(0);
                let index = if line {
                    0
                } else {
                    paint.children.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == MAIN && matches!(local(e), "ln" | "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"))).unwrap_or(paint.children.len())
                };
                paint.children.insert(index, replacement);
                paint.self_closing = false;
            }
        }
    }
    serialize(&nodes, work)
}
