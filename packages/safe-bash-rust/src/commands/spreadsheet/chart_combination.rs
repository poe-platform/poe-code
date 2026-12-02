//! Combined plot and secondary-axis rules follow XlsxWriter chart.py,
//! revision 238e935a6980b648f7d7d09832f52e6b0565c2e8 (BSD-2-Clause).
//! See LICENSE.XlsxWriter. Each plot uses the existing AST-validated builder.
use super::types::{child_mut, horizontal, value};
use super::*;

#[derive(Clone, Debug)]
pub struct ChartPlot {
    pub kind: ChartKind,
    pub series: Vec<ChartSeries>,
    /// Use the independent right (or top, for bars) value scale.
    pub secondary_axis: bool,
}

impl Spreadsheet {
    /// Construct mixed plots in one chart. Plot and series order determine
    /// painting and legend order. Axes are shared within each axis group;
    /// horizontal and vertical plots must use different axis groups.
    /// Like `create_chart`, this does not mutate the workbook.
    pub fn create_combination_chart(
        &self,
        sheet: usize,
        title: Option<&str>,
        plots: &[ChartPlot],
        anchor: DrawingAnchor,
        limit: usize,
    ) -> Result<WorksheetDrawing, String> {
        if plots.is_empty() {
            return Err("A chart needs at least one plot".into());
        }
        if plots[0].secondary_axis {
            return Err("The first plot must use the primary axis".into());
        }
        let mut work = limit;
        pay(&mut work, plots.len().saturating_mul(2048))?;
        pay(&mut work, title.map_or(0, str::len).saturating_mul(8))?;
        let budget = work / plots.len().saturating_mul(2).saturating_add(1);
        let mut drawing = None;
        let mut nodes = Vec::new();
        let mut groups = Vec::new();
        let mut axes: [Vec<Node>; 2] = [Vec::new(), Vec::new()];
        let mut orientations = [None, None];
        let mut between = [false; 2];
        let mut index = 0usize;
        for (plot_index, plot) in plots.iter().enumerate() {
            let circular = matches!(plot.kind, ChartKind::Pie | ChartKind::Doughnut);
            let scale = usize::from(plot.secondary_axis);
            if circular && plot.secondary_axis {
                return Err("Pie and doughnut plots do not have a secondary axis".into());
            }
            if !circular {
                let orientation = horizontal(plot.kind);
                if orientations[scale].is_some_and(|old| old != orientation) {
                    return Err("Horizontal and vertical plots need separate axes".into());
                }
                orientations[scale] = Some(orientation);
                between[scale] |= !matches!(plot.kind, ChartKind::Area | ChartKind::Scatter);
            }
            // Charge borrowed inputs before cloning them into the single-plot
            // definition; each builder gets a disjoint part of the work budget.
            for series in &plot.series {
                pay(&mut work, 128)?;
                for text in [
                    series.name.as_deref(),
                    series.categories.as_deref(),
                    Some(series.values.as_str()),
                ]
                .into_iter()
                .flatten()
                {
                    pay(&mut work, text.len())?;
                }
            }
            pay(&mut work, budget)?;
            let definition = ChartDefinition {
                kind: plot.kind,
                title: (plot_index == 0)
                    .then_some(title)
                    .flatten()
                    .map(str::to_owned),
                series: plot.series.clone(),
            };
            let single = self.create_chart(sheet, &definition, anchor.clone(), budget)?;
            let mut parsed = parse(&single.charts["rId1"], &mut work)?;
            let Node::Element(space) = &mut parsed[0] else {
                unreachable!()
            };
            let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
            let mut axis_number = 0;
            let ids = if plot.secondary_axis {
                ["3", "4"]
            } else {
                ["1", "2"]
            };
            let mut plot_axes = Vec::new();
            for node in std::mem::take(&mut area.children) {
                let Node::Element(mut element) = node else {
                    continue;
                };
                if local(&element).ends_with("Chart") {
                    let mut axis_index = 0;
                    for node in &mut element.children {
                        let Node::Element(child) = node else { continue };
                        match local(child) {
                            "ser" => {
                                value(child, "idx", &index.to_string());
                                value(child, "order", &index.to_string());
                                index += 1;
                            }
                            "axId" => {
                                child.attrs = vec![("val".into(), ids[axis_index].into())];
                                axis_index += 1;
                            }
                            _ => (),
                        }
                    }
                    groups.push(Node::Element(element));
                } else if matches!(local(&element), "catAx" | "valAx") {
                    value(&mut element, "axId", ids[axis_number]);
                    value(&mut element, "crossAx", ids[1 - axis_number]);
                    if plot.secondary_axis {
                        if axis_number == 0 {
                            // The second category/X axis overlays the first and
                            // must not duplicate its labels. delete precedes axPos.
                            element.children.insert(
                                2,
                                super::node(
                                    "c:",
                                    "delete",
                                    vec![("val".into(), "1".into())],
                                    vec![],
                                ),
                            );
                            value(&mut element, "tickLblPos", "none");
                            element.children.retain(
                                |n| !matches!(n, Node::Element(e) if local(e) == "crosses"),
                            );
                        } else {
                            value(
                                &mut element,
                                "axPos",
                                if horizontal(plot.kind) { "t" } else { "r" },
                            );
                            value(&mut element, "crosses", "max");
                            element.children.retain(
                                |n| !matches!(n, Node::Element(e) if local(e) == "majorGridlines"),
                            );
                        }
                    }
                    plot_axes.push(Node::Element(element));
                    axis_number += 1;
                }
            }
            if axes[scale].is_empty() {
                axes[scale] = plot_axes;
            }
            if plot_index == 0 {
                drawing = Some(single);
                nodes = parsed;
            }
        }
        for scale in 0..2 {
            if between[scale]
                && let Some(Node::Element(axis)) = axes[scale].get_mut(1)
            {
                value(axis, "crossBetween", "between");
            }
        }
        // Excel writes secondary value before the hidden category/X axis.
        axes[1].reverse();
        let Node::Element(space) = &mut nodes[0] else {
            unreachable!()
        };
        let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
        area.children
            .push(super::node("c:", "layout", vec![], vec![]));
        area.children.extend(groups);
        area.children.extend(axes.into_iter().flatten());
        let mut drawing = drawing.unwrap();
        drawing
            .charts
            .insert("rId1".into(), serialize(&nodes, &mut work)?);
        drawing.validate(&mut work)?;
        Ok(drawing)
    }
}

/// Assign input-series identities to a newly constructed grouped chart. The
/// list maps each input series to its global plot-order ordinal. Both automatic
/// paint and legend order use the input identity; sources and plot order stay put.
pub fn set_chart_series_identities(
    source: &str,
    order: &[usize],
    work: &mut usize,
) -> Result<String, String> {
    pay(work, order.len().saturating_mul(128))?;
    let mut identities = vec![None; order.len()];
    for (input, &output) in order.iter().enumerate() {
        let slot = identities
            .get_mut(output)
            .ok_or("Invalid chart series order")?;
        if slot.replace(input).is_some() {
            return Err("Duplicate chart series ordinal".into());
        }
    }
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let chart = child_mut(space, "chart").ok_or("Missing chart definition")?;
    let area = child_mut(chart, "plotArea").ok_or("Missing chart plot area")?;
    let mut count = 0;
    let mut changed = false;
    for plot in area.children.iter_mut().filter_map(|n| match n {
        Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
        _ => None,
    }) {
        for series in plot.children.iter_mut().filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(e),
            _ => None,
        }) {
            pay(work, 64)?;
            let identity = identities
                .get(count)
                .and_then(|i| *i)
                .ok_or("Expected an identity for every chart series")?
                .to_string();
            count += 1;
            for name in ["idx", "order"] {
                let e = super::inspection::chart_child(series, name)
                    .ok_or("Missing chart series identity")?;
                if attribute(e, "val") != Some(identity.as_str()) {
                    changed = true;
                    value(series, name, &identity);
                }
            }
        }
    }
    if count == 0 || count != identities.len() {
        return Err("Expected an identity for every chart series".into());
    }
    if !changed {
        pay(work, source.len())?;
        return Ok(source.into());
    }
    serialize(&nodes, work)
}
