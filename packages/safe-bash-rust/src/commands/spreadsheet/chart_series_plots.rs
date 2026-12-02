//! Per-series grouping keeps the authored series XML and uses the same plot/axis
//! conversion rules as whole-plot edits (XlsxWriter; see LICENSE.XlsxWriter).
use super::inspection::{chart_child, plot_kind, plots};
use super::types::{axis, child_mut, circular, default_axis, horizontal, plot_type, series, value};
use super::*;

fn val<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    chart_child(e, name).and_then(|c| attribute(c, "val"))
}
struct Original {
    node: Element,
    kind: ChartKind,
    axis: usize,
    members: Vec<usize>,
    insertion: usize,
    cost: usize,
}
fn scatter_style(group: &Original) -> &str {
    if group.kind == ChartKind::Scatter {
        val(&group.node, "scatterStyle").unwrap_or("marker")
    } else {
        "lineMarker"
    }
}
struct Group {
    template: usize,
    kind: ChartKind,
    axis: usize,
    members: Vec<usize>,
    received: bool,
}

// Match the renderer's property inheritance while retaining custom label XML.
// Point overrides merge by point index, rather than replacing all parent points.
fn merge_labels(
    base: &mut Element,
    mut local_labels: Element,
    work: &mut usize,
) -> Result<(), String> {
    for node in std::mem::take(&mut local_labels.children) {
        pay(
            work,
            base.children.len().saturating_add(1).saturating_mul(64),
        )?;
        let Node::Element(e) = &node else {
            base.children.push(node);
            continue;
        };
        let point = e.namespace == CHART && local(e) == "dLbl";
        let index = if point {
            Some(val(e, "idx").ok_or("Invalid data label index")?)
        } else {
            None
        };
        let at = base.children.iter().position(|n| matches!(n, Node::Element(old) if old.namespace == e.namespace && local(old) == local(e) && (!point || val(old, "idx") == index)));
        if let Some(at) = at {
            if point {
                let Node::Element(old) = &mut base.children[at] else {
                    unreachable!()
                };
                let Node::Element(e) = node else {
                    unreachable!()
                };
                merge_labels(old, e, work)?;
            } else {
                base.children[at] = node;
            }
        } else {
            base.children.push(node);
        }
    }
    // dLbls and dLbl share these fields; point idx precedes all properties.
    const FIELDS: &[&str] = &[
        "idx",
        "dLbl",
        "delete",
        "layout",
        "tx",
        "numFmt",
        "spPr",
        "txPr",
        "dLblPos",
        "showLegendKey",
        "showVal",
        "showCatName",
        "showSerName",
        "showPercent",
        "showBubbleSize",
        "separator",
        "showLeaderLines",
        "leaderLines",
        "extLst",
    ];
    base.children.sort_by_key(|n| match n {
        Node::Element(e) if e.namespace == CHART => FIELDS
            .iter()
            .position(|name| *name == local(e))
            .unwrap_or(FIELDS.len() - 1),
        _ => FIELDS.len() - 1,
    });
    base.self_closing = false;
    Ok(())
}
fn inherit(e: &mut Element, group: &Original, work: &mut usize) -> Result<(), String> {
    pay(work, group.cost.saturating_mul(64))?;
    if let Some(parent) = chart_child(&group.node, "dLbls") {
        let mut labels = parent.clone();
        if let Some(at) = e.children.iter().position(
            |n| matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "dLbls"),
        ) {
            let Node::Element(own) = e.children.remove(at) else {
                unreachable!()
            };
            merge_labels(&mut labels, own, work)?;
        }
        *ensure_child(
            e,
            CHART,
            "dLbls",
            &[
                "trendline",
                "errBars",
                "cat",
                "val",
                "xVal",
                "yVal",
                "smooth",
                "shape",
                "extLst",
            ],
        ) = labels;
    }
    if group.kind == ChartKind::Line {
        let marker = ensure_child(
            e,
            CHART,
            "marker",
            &[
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
        if chart_child(marker, "symbol").is_none() {
            let symbol = if matches!(val(&group.node, "marker"), Some("1" | "true")) {
                "auto"
            } else {
                "none"
            };
            ensure_child(marker, CHART, "symbol", &["size", "spPr", "extLst"]);
            value(marker, "symbol", symbol);
        }
        if chart_child(e, "smooth").is_none()
            && let Some(smooth) = chart_child(&group.node, "smooth")
        {
            *ensure_child(e, CHART, "smooth", &["extLst"]) = smooth.clone();
        }
    }
    Ok(())
}

/// Edit individual series types and axes atomically. Input indexes are global
/// plot-order ordinals; the returned mapping translates them to output ordinals.
/// Matching plots receive moved series; untouched imported plots stay separate.
/// Authored series IDs and legend order are retained.
pub fn set_chart_series_plots(
    source: &str,
    edits: &[(usize, ChartKind, bool)],
    work: &mut usize,
) -> Result<(String, Vec<usize>), String> {
    pay(work, edits.len().saturating_mul(128))?;
    let mut requested = BTreeMap::new();
    for &(index, kind, secondary) in edits {
        if circular(kind) && secondary {
            return Err("Pie and doughnut plots do not use axes".into());
        }
        if requested
            .insert(index, (kind, usize::from(secondary)))
            .is_some()
        {
            return Err("Duplicate chart series edit".into());
        }
    }
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let area = chart_child(chart, "plotArea").ok_or("Missing chart plot area")?;
    let pairs = axes::pairs(area)?;
    let mut original_kinds = Vec::new();
    let mut original_axes = Vec::new();
    for plot in plots(chart) {
        let kind = plot_kind(plot).ok_or("Unsupported chart plot type")?;
        let axis = if circular(kind) {
            0
        } else {
            axes::group(plot, &pairs).ok_or("Invalid chart axis references")?
        };
        original_kinds.push(kind);
        original_axes.push(axis);
    }
    let mut axis_pairs = Vec::new();
    let mut axis_kinds = Vec::new();
    for pair in &pairs {
        let (pair, kind) = axes::ordered(*pair)?;
        pay(work, source.len())?;
        axis_pairs.push([pair[0].clone(), pair[1].clone()]);
        axis_kinds.push(kind);
    }
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
    let mut originals = Vec::new();
    let mut inputs = Vec::new();
    let mut targets = Vec::new();
    let mut area_rest = Vec::new();
    let mut plot_position = None;
    for node in std::mem::take(&mut area.children) {
        match node {
            Node::Element(mut e) if e.namespace == CHART && local(&e).ends_with("Chart") => {
                plot_position.get_or_insert(area_rest.len());
                let index = originals.len();
                let kind = original_kinds[index];
                let axis = original_axes[index];
                let mut members = Vec::new();
                let mut metadata = Vec::new();
                let mut insertion = None;
                for node in std::mem::take(&mut e.children) {
                    if let Node::Element(s) = &node
                        && s.namespace == CHART
                        && local(s) == "ser"
                    {
                        pay(work, 256)?;
                        insertion.get_or_insert(metadata.len());
                        let ordinal = inputs.len();
                        members.push(ordinal);
                        targets.push(requested.remove(&ordinal).unwrap_or((kind, axis)));
                        let Node::Element(s) = node else {
                            unreachable!()
                        };
                        inputs.push((index, Some(s)));
                    } else {
                        metadata.push(node);
                    }
                }
                if members.is_empty() {
                    return Err("A chart needs at least one series".into());
                }
                e.children = metadata;
                let cost = serialize(&e.children, work)?.len().saturating_add(256);
                originals.push(Original {
                    node: e,
                    kind,
                    axis,
                    members,
                    insertion: insertion.unwrap(),
                    cost,
                });
            }
            Node::Element(e)
                if e.namespace == CHART
                    && matches!(local(&e), "catAx" | "dateAx" | "valAx" | "serAx") =>
            {
                ()
            }
            node => area_rest.push(node),
        }
    }
    if !requested.is_empty() {
        return Err("Unknown chart series".into());
    }
    if inputs.is_empty() {
        return Err("A chart needs at least one series".into());
    }
    if inputs
        .iter()
        .enumerate()
        .all(|(i, (group, _))| targets[i] == (originals[*group].kind, originals[*group].axis))
    {
        pay(work, source.len())?;
        return Ok((source.into(), (0..inputs.len()).collect()));
    }
    let mut groups = Vec::new();
    for (index, original) in originals.iter().enumerate() {
        let members: Vec<_> = original
            .members
            .iter()
            .copied()
            .filter(|&i| targets[i] == (original.kind, original.axis))
            .collect();
        if !members.is_empty() {
            groups.push(Group {
                template: index,
                kind: original.kind,
                axis: original.axis,
                members,
                received: false,
            });
        }
    }
    for (i, (source, _)) in inputs.iter().enumerate() {
        let (kind, axis) = targets[i];
        if (kind, axis) == (originals[*source].kind, originals[*source].axis) {
            continue;
        }
        let at = groups
            .iter()
            .position(|g| {
                (g.kind, g.axis) == (kind, axis)
                    // Scatter line visibility is a plot property. Keep different
                    // imported styles separate rather than changing their paint.
                    && (kind != ChartKind::Scatter
                        || scatter_style(&originals[g.template]) == scatter_style(&originals[*source]))
            })
            .unwrap_or_else(|| {
                groups.push(Group {
                    template: *source,
                    kind,
                    axis,
                    members: vec![],
                    received: true,
                });
                groups.len() - 1
            });
        groups[at].members.push(i);
        groups[at].received = true;
    }
    groups.sort_by_key(|g| g.template);
    let mut final_kinds: [Option<ChartKind>; 2] = [None, None];
    for group in &mut groups {
        if group.received {
            pay(work, group.members.len().saturating_mul(64))?;
            group.members.sort_by_key(|&i| {
                val(inputs[i].1.as_ref().unwrap(), "order")
                    .and_then(|s| s.parse::<u32>().ok())
                    .map(u64::from)
                    .unwrap_or(i as u64)
            });
        }
        if circular(group.kind) {
            continue;
        }
        let target = &mut final_kinds[group.axis];
        if let Some(kind) = *target {
            if horizontal(kind) != horizontal(group.kind) {
                return Err("Horizontal and vertical plots need separate axes".into());
            }
            if (kind == ChartKind::Scatter) != (group.kind == ChartKind::Scatter) {
                return Err("Numeric and category plots need separate axes".into());
            }
            if kind == ChartKind::Area {
                *target = Some(group.kind);
            }
        } else {
            *target = Some(group.kind);
        }
    }
    let used: BTreeSet<_> = axis_pairs
        .iter()
        .flatten()
        .filter_map(|a| val(a, "axId").map(str::to_owned))
        .collect();
    let mut used = used;
    let needed = if final_kinds[1].is_some() {
        2
    } else if final_kinds[0].is_some() {
        1
    } else {
        0
    };
    while axis_pairs.len() < needed {
        let index = axis_pairs.len();
        let kind = final_kinds[index].or(final_kinds[1]).unwrap();
        let mut ids = Vec::new();
        let mut candidate = 1u32;
        while ids.len() < 2 {
            pay(work, 64)?;
            let id = candidate.to_string();
            candidate = candidate.checked_add(1).ok_or(LIMIT)?;
            if used.insert(id.clone()) {
                ids.push(id);
            }
        }
        let mut x = default_axis(
            &ids[0],
            &ids[1],
            kind == ChartKind::Scatter,
            if horizontal(kind) { "l" } else { "b" },
            work,
        )?;
        let mut y = default_axis(
            &ids[1],
            &ids[0],
            true,
            if horizontal(kind) {
                if index == 0 { "b" } else { "t" }
            } else if index == 0 {
                "l"
            } else {
                "r"
            },
            work,
        )?;
        if index == 1 {
            value(&mut x, "delete", "1");
            value(&mut x, "tickLblPos", "none");
            x.children.retain(
                |n| !matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "crosses"),
            );
            value(&mut y, "crosses", "max");
        }
        axis(&mut x, true, kind, kind, work)?;
        axis(&mut y, false, kind, kind, work)?;
        axis_pairs.push([x, y]);
        axis_kinds.push(kind);
    }
    for (index, pair) in axis_pairs.iter_mut().enumerate() {
        let Some(kind) = final_kinds[index] else {
            continue;
        };
        let old = originals
            .iter()
            .find(|g| !circular(g.kind) && g.axis == index)
            .map_or(axis_kinds[index], |g| g.kind);
        if old != kind
            || horizontal(axis_kinds[index]) != horizontal(kind)
            || (axis_kinds[index] == ChartKind::Scatter) != (kind == ChartKind::Scatter)
        {
            for (i, a) in pair.iter_mut().enumerate() {
                axis(a, i == 0, old, kind, work)?;
            }
        }
    }
    let mut order = vec![0; inputs.len()];
    let mut ordinal = 0;
    let mut output = Vec::new();
    for group in groups {
        let original = &originals[group.template];
        pay(work, original.cost.saturating_mul(64))?;
        let mut plot = original.node.clone();
        let affected = group.received || group.members.len() != original.members.len();
        if affected {
            plot.children.retain(|n| !matches!(n, Node::Element(e) if e.namespace == CHART && matches!(local(e), "dLbls" | "marker" | "smooth")));
        }
        let mut members = Vec::new();
        for input in group.members {
            let (source, item) = &mut inputs[input];
            let mut e = item.take().unwrap();
            if affected {
                inherit(&mut e, &originals[*source], work)?;
            }
            if originals[*source].kind != group.kind {
                series(&mut e, originals[*source].kind, group.kind, work)?;
            }
            members.push(Node::Element(e));
            order[input] = ordinal;
            ordinal += 1;
        }
        let at = original.insertion.min(plot.children.len());
        plot.children.splice(at..at, members);
        let ids: Vec<_> = if circular(group.kind) {
            vec![]
        } else {
            axis_pairs[group.axis]
                .iter()
                .map(|a| val(a, "axId").unwrap().to_owned())
                .collect()
        };
        plot_type(&mut plot, original.kind, group.kind, &ids, work)?;
        output.push(Node::Element(plot));
    }
    let at = plot_position.unwrap().min(area_rest.len());
    area_rest.splice(at..at, output);
    let at = area_rest.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == CHART && matches!(local(e), "dTable" | "spPr" | "extLst"))).unwrap_or(area_rest.len());
    area_rest.splice(at..at, axis_pairs.into_iter().flatten().map(Node::Element));
    area.children = area_rest;
    Ok((serialize(&nodes, work)?, order))
}
