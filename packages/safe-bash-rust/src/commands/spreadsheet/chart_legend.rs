//! Legend placement follows XlsxWriter's chart.py::_write_legend element order
//! (238e935a6980b648f7d7d09832f52e6b0565c2e8; see LICENSE.XlsxWriter).
use super::inspection::chart_child;
use super::*;

/// Set r/l/t/b/tr placement, or remove the legend with None. Moving a legend
/// clears manual placement while preserving overlay, entries, fonts, paint and
/// extensions. A no-op
/// returns the original XML verbatim. Removing a legend also removes its style.
pub fn set_chart_legend(
    source: &str,
    position: Option<&str>,
    work: &mut usize,
) -> Result<String, String> {
    if position.is_some_and(|p| !matches!(p, "r" | "l" | "t" | "b" | "tr")) {
        return Err("Invalid chart legend position".into());
    }
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let current = chart_child(chart, "legend").map(|legend| {
        chart_child(legend, "legendPos")
            .and_then(|e| attribute(e, "val"))
            .unwrap_or("r")
    });
    if current == position {
        pay(work, source.len())?;
        return Ok(source.to_owned());
    }
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .ok_or("Missing chart root")?;
    let chart = space
        .children
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "chart" => Some(e),
            _ => None,
        })
        .ok_or("Missing chart definition")?;
    let index = chart.children.iter().position(
        |n| matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "legend"),
    );
    if let Some(position) = position {
        if let Some(index) = index {
            let Node::Element(legend) = &mut chart.children[index] else {
                unreachable!()
            };
            for child in &mut legend.children {
                if let Node::Element(layout) = child
                    && layout.namespace == CHART
                    && local(layout) == "layout"
                {
                    layout.children.retain(|n| !matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "manualLayout"));
                }
            }
            if let Some(pos) = legend.children.iter_mut().find_map(|n| match n {
                Node::Element(e) if e.namespace == CHART && local(e) == "legendPos" => Some(e),
                _ => None,
            }) {
                if let Some((_, val)) = pos.attrs.iter_mut().find(|(k, _)| k == "val") {
                    *val = position.into();
                } else {
                    pos.attrs.push(("val".into(), position.into()));
                }
            } else {
                let prefix = legend
                    .tag
                    .rsplit_once(':')
                    .map_or(String::new(), |(p, _)| format!("{p}:"));
                legend.children.insert(
                    0,
                    node(
                        &prefix,
                        "legendPos",
                        vec![("val".into(), position.into())],
                        vec![],
                    ),
                );
                legend.self_closing = false;
            }
        } else {
            let index = chart.children.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == CHART && matches!(local(e), "plotVisOnly" | "dispBlanksAs" | "showDLblsOverMax" | "extLst"))).unwrap_or(chart.children.len());
            chart.children.insert(
                index,
                node(
                    "c:",
                    "legend",
                    vec![("xmlns:c".into(), CHART.into())],
                    vec![node(
                        "c:",
                        "legendPos",
                        vec![("val".into(), position.into())],
                        vec![],
                    )],
                ),
            );
            chart.self_closing = false;
        }
    } else if let Some(index) = index {
        chart.children.remove(index);
    }
    serialize(&nodes, work)
}
