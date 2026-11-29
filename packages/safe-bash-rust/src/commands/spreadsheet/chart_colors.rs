//! Primary series paint follows XlsxWriter's chart writers (see LICENSE.XlsxWriter).
use super::inspection::{chart_child, chart_kind};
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
    let Some(kind) = chart_kind(chart) else {
        return vec![];
    };
    let plot = chart_child(chart, "plotArea")
        .unwrap()
        .children
        .iter()
        .find_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
        .unwrap();
    let line = matches!(kind, ChartKind::Line | ChartKind::Scatter);
    plot.children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(inspect(e, line)),
            _ => None,
        })
        .collect()
}
fn ensure_child<'a>(
    parent: &'a mut Element,
    namespace: &str,
    name: &str,
    before: &[&str],
) -> &'a mut Element {
    let index = parent
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if e.namespace == namespace && local(e) == name))
        .unwrap_or_else(|| {
            let index = parent
                .children
                .iter()
                .position(|n| matches!(n, Node::Element(e) if before.contains(&local(e))))
                .unwrap_or(parent.children.len());
            let prefix = if namespace == MAIN { "a" } else { "c" };
            parent.children.insert(
                index,
                Node::Element(Element {
                    tag: format!("{prefix}:{name}"),
                    namespace: namespace.into(),
                    attrs: vec![(format!("xmlns:{prefix}"), namespace.into())],
                    children: vec![],
                    self_closing: true,
                }),
            );
            parent.self_closing = false;
            index
        });
    let Node::Element(e) = &mut parent.children[index] else {
        unreachable!()
    };
    e
}
/// Change primary paints by series ordinal in a single supported plot. None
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
    let line = matches!(
        chart_kind(chart),
        Some(ChartKind::Line | ChartKind::Scatter)
    );
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let chart = ensure_child(space, CHART, "chart", &[]);
    let area = ensure_child(chart, CHART, "plotArea", &[]);
    let plot = area
        .children
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
        .unwrap();
    for (index, series) in plot
        .children
        .iter_mut()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(e),
            _ => None,
        })
        .enumerate()
    {
        let Some(color) = requested.get(&index) else {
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
    serialize(&nodes, work)
}
