//! Chart properties exposed to editors without making clients parse DrawingML.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChartSourceRole {
    Title,
    AxisTitle,
    SeriesName,
    DataLabel,
    Categories,
    Values,
    XValues,
    YValues,
    BubbleSize,
    Other,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartSource {
    /// Series ordinal in plot order, independent of authored c:idx values.
    pub series: Option<usize>,
    pub role: ChartSourceRole,
    pub formula: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartPlotInfo {
    pub kind: Option<ChartKind>,
    /// Primary/secondary axis pair, or None for circular/unknown axis layouts.
    pub secondary_axis: Option<bool>,
    /// Number of series, in the same plot order as sources, colors and labels.
    pub series: usize,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartInfo {
    /// Authored workbook/sheet-qualified pivot name; separate from cell formulas.
    pub pivot_source: Option<String>,
    /// Literal title text. Linked titles remain editable through `sources`.
    pub title: Option<String>,
    /// Combined and unsupported plot types retain their sources and return None.
    pub kind: Option<ChartKind>,
    pub plots: Vec<ChartPlotInfo>,
    /// Legend position (r, l, t, b or tr). None means hidden.
    pub legend: Option<String>,
    /// Same document order as `map_chart_formulas`, including extension formulas.
    pub sources: Vec<ChartSource>,
    /// Primary paints in series order; empty if any plot is unsupported.
    pub series_colors: Vec<ChartColor>,
    /// Series defaults and authored point overrides after label inheritance.
    pub series_labels: Vec<ChartLabels>,
}
pub(in super::super) fn pivot_source(root: &Element) -> Option<String> {
    chart_child(chart_child(root, "pivotSource")?, "name").map(text)
}
pub(super) fn chart_child<'a>(element: &'a Element, name: &str) -> Option<&'a Element> {
    element.children.iter().find_map(|n| match n {
        Node::Element(e) if e.namespace == CHART && local(e) == name => Some(e),
        _ => None,
    })
}
pub(super) fn plots(chart: &Element) -> impl Iterator<Item = &Element> {
    chart_child(chart, "plotArea")
        .into_iter()
        .flat_map(|area| area.children.iter())
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
}
pub(super) fn chart_kind(chart: &Element) -> Option<ChartKind> {
    let mut groups = plots(chart);
    let first = groups.next()?;
    if groups.next().is_some() {
        return None;
    }
    plot_kind(first)
}
pub(super) fn plot_kind(plot: &Element) -> Option<ChartKind> {
    Some(match local(plot) {
        "barChart" => {
            let grouping = chart_child(plot, "grouping")
                .and_then(|e| attribute(e, "val"))
                .unwrap_or("clustered");
            match (
                chart_child(plot, "barDir").and_then(|e| attribute(e, "val"))?,
                grouping,
            ) {
                ("bar", "stacked") => ChartKind::StackedBar,
                ("bar", "percentStacked") => ChartKind::PercentStackedBar,
                ("bar", _) => ChartKind::Bar,
                ("col", "stacked") => ChartKind::StackedColumn,
                ("col", "percentStacked") => ChartKind::PercentStackedColumn,
                ("col", _) => ChartKind::Column,
                _ => return None,
            }
        }
        "lineChart" => ChartKind::Line,
        "areaChart" => ChartKind::Area,
        "pieChart" => ChartKind::Pie,
        "doughnutChart" => ChartKind::Doughnut,
        "scatterChart" => ChartKind::Scatter,
        _ => return None,
    })
}
fn literal_title(title: &Element) -> Option<String> {
    let rich = chart_child(chart_child(title, "tx")?, "rich")?;
    let mut paragraphs = Vec::new();
    for node in &rich.children {
        let Node::Element(p) = node else {
            continue;
        };
        if p.namespace != MAIN || local(p) != "p" {
            continue;
        }
        let mut value = String::new();
        for element in walk(&p.children) {
            if element.namespace != MAIN {
                continue;
            }
            match local(element) {
                "t" => value.push_str(&text(element)),
                "br" => value.push('\n'),
                _ => (),
            }
        }
        paragraphs.push(value);
    }
    Some(paragraphs.join("\n"))
}

/// Inspect a chart without evaluating or rewriting its authored XML.
pub fn inspect_chart(source: &str, work: &mut usize) -> Result<ChartInfo, String> {
    let nodes = parse(source, work)?;
    let root = root(&nodes)?;
    if root.namespace != CHART || local(root) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(root, "chart").ok_or("Missing chart definition")?;
    let title = chart_child(chart, "title").and_then(literal_title);
    let kind = chart_kind(chart);
    let legend = chart_child(chart, "legend").map(|legend| {
        chart_child(legend, "legendPos")
            .and_then(|p| attribute(p, "val"))
            .unwrap_or("r")
            .to_owned()
    });
    let mut pending = vec![(root, None, ChartSourceRole::Other, false)];
    let mut series_count = 0;
    let mut sources = Vec::new();
    while let Some((element, mut series, mut role, mut axis)) = pending.pop() {
        pay(work, 64)?;
        if element.namespace == CHART {
            match local(element) {
                "ser" => {
                    series = Some(series_count);
                    series_count += 1;
                    role = ChartSourceRole::Other;
                }
                "catAx" | "valAx" | "dateAx" | "serAx" => {
                    axis = true;
                    series = None;
                }
                "title" => {
                    role = if axis {
                        ChartSourceRole::AxisTitle
                    } else {
                        ChartSourceRole::Title
                    }
                }
                "dLbls" | "dLbl" => role = ChartSourceRole::DataLabel,
                "tx" if series.is_some() && role != ChartSourceRole::DataLabel => {
                    role = ChartSourceRole::SeriesName;
                }
                "cat" => role = ChartSourceRole::Categories,
                "val" => role = ChartSourceRole::Values,
                "xVal" => role = ChartSourceRole::XValues,
                "yVal" => role = ChartSourceRole::YValues,
                "bubbleSize" => role = ChartSourceRole::BubbleSize,
                "f" => {
                    let formula = text(element);
                    pay(work, formula.len())?;
                    sources.push(ChartSource {
                        series,
                        role,
                        formula,
                    });
                }
                _ => (),
            }
        }
        pending.extend(element.children.iter().rev().filter_map(|n| match n {
            Node::Element(e) => Some((e, series, role, axis)),
            _ => None,
        }));
    }
    let axes = chart_child(chart, "plotArea").and_then(|area| axes::pairs(area).ok());
    let plots = plots(chart).map(|plot| {
        pay(work, 64)?;
        Ok(ChartPlotInfo {
            kind: plot_kind(plot),
            secondary_axis: axes.as_ref().and_then(|axes| axes::group(plot, axes)).map(|group| group == 1),
            series: plot.children.iter().filter(|n| matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "ser")).count(),
        })
    }).collect::<Result<Vec<_>, String>>()?;
    Ok(ChartInfo {
        pivot_source: pivot_source(root),
        plots,
        title,
        kind,
        legend,
        sources,
        series_colors: colors::series_colors(chart),
        series_labels: labels::series_labels(chart, work)?,
    })
}

/// Change only the main title's text. Retain its layout, shape/text properties,
/// overlay, all axes and series, and unknown chart settings. None removes it.
/// Unchanged literal text returns the original XML verbatim.
pub fn set_chart_title(
    source: &str,
    title: Option<&str>,
    work: &mut usize,
) -> Result<String, String> {
    let title = title.filter(|s| !s.is_empty());
    let mut nodes = parse(source, work)?;
    let root = root(&nodes)?;
    if root.namespace != CHART || local(root) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(root, "chart").ok_or("Missing chart definition")?;
    let old = chart_child(chart, "title");
    if old.is_none() && title.is_none()
        || title.is_some() && old.and_then(literal_title).as_deref() == title
    {
        pay(work, source.len())?;
        return Ok(source.to_owned());
    }
    let replacement = if let Some(title) = title {
        pay(work, title.len().saturating_mul(16))?;
        let escape = xml::Escaping::Unicode;
        let mut text_xml =
            format!(r#"<c:tx xmlns:c="{CHART}" xmlns:a="{MAIN}"><c:rich><a:bodyPr/><a:lstStyle/>"#);
        for line in title.split('\n') {
            write!(
                text_xml,
                "<a:p><a:r><a:t>{}</a:t></a:r></a:p>",
                escape.escape(line, false)
            )
            .unwrap();
        }
        text_xml.push_str("</c:rich></c:tx>");
        Some(parse(&text_xml, work)?.remove(0))
    } else {
        None
    };
    let root = nodes
        .iter_mut()
        .find_map(|node| match node {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .ok_or("Missing chart root")?;
    let chart = root
        .children
        .iter_mut()
        .find_map(|node| match node {
            Node::Element(e) if e.namespace == CHART && local(e) == "chart" => Some(e),
            _ => None,
        })
        .ok_or("Missing chart definition")?;
    let existing = chart.children.iter().position(
        |node| matches!(node,Node::Element(e) if e.namespace==CHART && local(e)=="title"),
    );
    if let Some(replacement) = replacement {
        if let Some(index) = existing {
            let Node::Element(title) = &mut chart.children[index] else {
                unreachable!()
            };
            if let Some(tx) = title.children.iter_mut().find(
                |node| matches!(node,Node::Element(e) if e.namespace==CHART && local(e)=="tx"),
            ) {
                *tx = replacement;
            } else {
                title.children.insert(0, replacement);
            }
            title.self_closing = false;
        } else {
            chart.children.insert(
                0,
                Node::Element(Element {
                    tag: "c:title".into(),
                    namespace: CHART.into(),
                    attrs: vec![("xmlns:c".into(), CHART.into())],
                    children: vec![replacement],
                    self_closing: false,
                }),
            );
        }
    } else if let Some(index) = existing {
        chart.children.remove(index);
    }
    if let Some(Node::Element(flag)) = chart.children.iter_mut().find(
        |node| matches!(node, Node::Element(e) if e.namespace == CHART && local(e) == "autoTitleDeleted"),
    ) {
        let value = if title.is_some() { "0" } else { "1" };
        if let Some((_, val)) = flag.attrs.iter_mut().find(|(key, _)| key == "val") {
            *val = value.into();
        } else {
            flag.attrs.push(("val".into(), value.into()));
        }
    }
    serialize(&nodes, work)
}
