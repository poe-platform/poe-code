//! Axis-pair ordering and defaults follow XlsxWriter chart.py at revision
//! 238e935a6980b648f7d7d09832f52e6b0565c2e8; see LICENSE.XlsxWriter.
//! Keep unused authored pairs so moving back retains their titles and styles.
use super::inspection::{chart_child, plot_kind, plots};
use super::types::{axis, child_mut, default_axis, horizontal, value};
use super::*;

fn val<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    chart_child(element, name).and_then(|e| attribute(e, "val"))
}
pub(super) fn pairs(area: &Element) -> Result<Vec<[&Element; 2]>, String> {
    let axes: Vec<_> = area
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e)
                if e.namespace == CHART
                    && matches!(local(e), "catAx" | "dateAx" | "valAx" | "serAx") =>
            {
                Some(e)
            }
            _ => None,
        })
        .take(5)
        .collect();
    if axes.len() > 4 || axes.len() % 2 != 0 {
        return Err("Expected primary and secondary axis pairs".into());
    }
    let mut ids = BTreeSet::new();
    for a in &axes {
        if !ids.insert(val(a, "axId").ok_or("Missing chart axis ID")?) {
            return Err("Duplicate chart axis ID".into());
        }
    }
    let mut pairs = Vec::new();
    for a in &axes {
        let id = val(a, "axId").unwrap();
        if !ids.remove(id) {
            continue;
        }
        let other = val(a, "crossAx").ok_or("Missing crossing axis")?;
        let b = axes
            .iter()
            .find(|b| val(b, "axId") == Some(other))
            .ok_or("Missing crossing axis")?;
        if !ids.remove(other) || val(b, "crossAx") != Some(id) {
            return Err("Chart axes must cross each other".into());
        }
        pairs.push([*a, *b]);
    }
    Ok(pairs)
}
pub(super) fn group(plot: &Element, pairs: &[[&Element; 2]]) -> Option<usize> {
    let ids: Vec<_> = plot
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "axId" => attribute(e, "val"),
            _ => None,
        })
        .take(3)
        .collect();
    if ids.len() != 2 || ids[0] == ids[1] {
        return None;
    }
    pairs.iter().position(|pair| {
        pair.iter()
            .all(|a| val(a, "axId").is_some_and(|id| ids.contains(&id)))
    })
}
pub(super) fn ordered(pair: [&Element; 2]) -> Result<([&Element; 2], ChartKind), String> {
    let mut pair = pair;
    let numeric = pair.iter().all(|a| local(a) == "valAx");
    if numeric {
        if matches!(val(pair[1], "axPos"), Some("b" | "t")) {
            pair.swap(0, 1);
        }
        if !matches!(val(pair[0], "axPos"), Some("b" | "t"))
            || !matches!(val(pair[1], "axPos"), Some("l" | "r"))
        {
            return Err("Invalid numeric chart axes".into());
        }
        return Ok((pair, ChartKind::Scatter));
    }
    if local(pair[0]) == "valAx" {
        pair.swap(0, 1);
    }
    if !matches!(local(pair[0]), "catAx" | "dateAx") || local(pair[1]) != "valAx" {
        return Err("Unsupported chart axis pair".into());
    }
    let kind = match (val(pair[0], "axPos"), val(pair[1], "axPos")) {
        (Some("b" | "t"), Some("l" | "r")) => ChartKind::Column,
        (Some("l" | "r"), Some("b" | "t")) => ChartKind::Bar,
        _ => return Err("Invalid chart axis orientation".into()),
    };
    Ok((pair, kind))
}

/// Move one Cartesian plot to the primary (first authored) or secondary axis
/// pair. Other plots and used axes remain unchanged. New pairs use ordinary
/// Excel defaults; unused pairs retain their authored settings for later moves.
pub fn set_chart_plot_axis(
    source: &str,
    plot_index: usize,
    secondary: bool,
    work: &mut usize,
) -> Result<String, String> {
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let plot = plots(chart).nth(plot_index).ok_or("Unknown chart plot")?;
    let kind = plot_kind(plot).ok_or("Unsupported chart plot type")?;
    if matches!(kind, ChartKind::Pie | ChartKind::Doughnut) {
        return Err("Pie and doughnut plots do not use axes".into());
    }
    let area = chart_child(chart, "plotArea").unwrap();
    let pairs = pairs(area)?;
    let old = group(plot, &pairs).ok_or("Invalid chart axis references")?;
    let target = usize::from(secondary);
    if old == target {
        pay(work, source.len())?;
        return Ok(source.into());
    }
    let mut replacements = Vec::new();
    let ids;
    if let Some(pair) = pairs.get(target) {
        let (pair, axis_kind) = ordered(*pair)?;
        ids = [
            val(pair[0], "axId").unwrap().to_owned(),
            val(pair[1], "axId").unwrap().to_owned(),
        ];
        let mut used = false;
        for other in plots(chart) {
            pay(work, 64)?;
            if group(other, &pairs) != Some(target) {
                continue;
            }
            used = true;
            let other_kind = plot_kind(other).ok_or("Unsupported plot uses the target axes")?;
            if horizontal(other_kind) != horizontal(kind) {
                return Err("Horizontal and vertical plots need separate axes".into());
            }
            if (other_kind == ChartKind::Scatter) != (kind == ChartKind::Scatter) {
                return Err("Numeric and category plots need separate axes".into());
            }
        }
        if used {
            if horizontal(axis_kind) != horizontal(kind)
                || (axis_kind == ChartKind::Scatter) != (kind == ChartKind::Scatter)
            {
                return Err("The target axes are incompatible with this plot".into());
            }
        } else {
            pay(work, source.len())?;
            replacements = pair.into_iter().cloned().collect();
            for (index, a) in replacements.iter_mut().enumerate() {
                axis(a, index == 0, axis_kind, kind, work)?;
            }
        }
    } else {
        let used: BTreeSet<_> = pairs
            .iter()
            .flatten()
            .filter_map(|a| val(a, "axId"))
            .collect();
        let mut next = Vec::new();
        let mut candidate = 1usize;
        while next.len() < 2 {
            pay(work, 64)?;
            let id = candidate.to_string();
            candidate += 1;
            if !used.contains(id.as_str()) {
                next.push(id);
            }
        }
        ids = [next.remove(0), next.remove(0)];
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
            if horizontal(kind) { "t" } else { "r" },
            work,
        )?;
        value(&mut x, "delete", "1");
        value(&mut x, "tickLblPos", "none");
        x.children.retain(
            |n| !matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "crosses"),
        );
        value(&mut y, "crosses", "max");
        axis(&mut x, true, kind, kind, work)?;
        axis(&mut y, false, kind, kind, work)?;
        replacements = vec![y, x];
    }
    let space = nodes
        .iter_mut()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .unwrap();
    let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
    let plot = area
        .children
        .iter_mut()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
        .nth(plot_index)
        .unwrap();
    for (a, id) in plot
        .children
        .iter_mut()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "axId" => Some(e),
            _ => None,
        })
        .zip(&ids)
    {
        a.attrs.iter_mut().find(|(key, _)| key == "val").unwrap().1 = id.clone();
    }
    for n in &mut area.children {
        if let Node::Element(e) = n
            && e.namespace == CHART
            && matches!(local(e), "catAx" | "dateAx" | "valAx")
            && let Some(index) = replacements
                .iter()
                .position(|a| val(a, "axId") == val(e, "axId"))
        {
            *e = replacements.remove(index);
        }
    }
    let position = area.children.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == CHART && matches!(local(e), "dTable" | "spPr" | "extLst"))).unwrap_or(area.children.len());
    area.children.splice(
        position..position,
        replacements.into_iter().map(Node::Element),
    );
    serialize(&nodes, work)
}
