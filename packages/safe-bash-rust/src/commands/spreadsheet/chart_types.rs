//! Convert existing plot XML using XlsxWriter's plot/series element order and
//! axis defaults (chart.py and chart_{bar,line,area,pie,doughnut,scatter}.py,
//! 238e935a6980b648f7d7d09832f52e6b0565c2e8; see LICENSE.XlsxWriter).
//! Keep authored data, titles, styles and extensions; replace only properties
//! whose meaning or schema changes with the selected plot type.
use super::inspection::chart_child;
use super::*;

pub(super) fn child_mut<'a>(parent: &'a mut Element, name: &str) -> Option<&'a mut Element> {
    parent.children.iter_mut().find_map(|node| match node {
        Node::Element(e) if e.namespace == CHART && local(e) == name => Some(e),
        _ => None,
    })
}
fn prefix(e: &Element) -> String {
    e.tag
        .rsplit_once(':')
        .map_or(String::new(), |(p, _)| format!("{p}:"))
}
fn rename(e: &mut Element, name: &str) {
    e.tag = format!("{}{name}", prefix(e));
}
fn attr(e: &mut Element, key: &str, value: &str) {
    if let Some((_, old)) = e.attrs.iter_mut().find(|(k, _)| k == key) {
        *old = value.into();
    } else {
        e.attrs.push((key.into(), value.into()));
    }
}
pub(super) fn value(e: &mut Element, name: &str, value: &str) {
    if let Some(child) = child_mut(e, name) {
        attr(child, "val", value);
    } else {
        e.children.push(node(
            &prefix(e),
            name,
            vec![("val".into(), value.into())],
            vec![],
        ));
        e.self_closing = false;
    }
}
fn remove(e: &mut Element, names: &[&str]) {
    e.children.retain(
        |n| !matches!(n,Node::Element(e) if e.namespace == CHART && names.contains(&local(e))),
    );
}
fn order(
    e: &mut Element,
    known: &[&str],
    allowed: &[&str],
    work: &mut usize,
) -> Result<(), String> {
    pay(work, e.children.len().saturating_mul(64))?;
    e.children.retain(|n| !matches!(n, Node::Element(e) if e.namespace == CHART && known.contains(&local(e)) && !allowed.contains(&local(e))));
    e.children.sort_by_key(|node| match node {
        Node::Element(e) if e.namespace == CHART => allowed
            .iter()
            .position(|name| *name == local(e))
            .unwrap_or(allowed.len().saturating_sub(1)),
        _ => allowed.len().saturating_sub(1),
    });
    Ok(())
}
pub(super) fn horizontal(kind: ChartKind) -> bool {
    matches!(
        kind,
        ChartKind::Bar | ChartKind::StackedBar | ChartKind::PercentStackedBar
    )
}
pub(super) fn circular(kind: ChartKind) -> bool {
    matches!(kind, ChartKind::Pie | ChartKind::Doughnut)
}
fn percent(kind: ChartKind) -> bool {
    matches!(
        kind,
        ChartKind::PercentStackedBar | ChartKind::PercentStackedColumn
    )
}
fn grouping(kind: ChartKind) -> &'static str {
    match kind {
        ChartKind::PercentStackedBar | ChartKind::PercentStackedColumn => "percentStacked",
        ChartKind::StackedBar | ChartKind::StackedColumn => "stacked",
        ChartKind::Bar | ChartKind::Column => "clustered",
        _ => "standard",
    }
}
fn group_name(kind: ChartKind) -> &'static str {
    match kind {
        ChartKind::Line => "lineChart",
        ChartKind::Area => "areaChart",
        ChartKind::Pie => "pieChart",
        ChartKind::Doughnut => "doughnutChart",
        ChartKind::Scatter => "scatterChart",
        _ => "barChart",
    }
}
fn numeric_categories(source: &mut Element, work: &mut usize) -> Result<(), String> {
    if chart_child(source, "multiLvlStrRef").is_some() {
        return Err("Choose a single category range before converting to a scatter chart".into());
    }
    visit(&mut source.children, |e| {
        if e.namespace != CHART {
            return Ok(());
        }
        let name = local(e);
        let new = match name {
            "strRef" => "numRef",
            "strCache" => "numCache",
            "strLit" => "numLit",
            _ => return Ok(()),
        };
        rename(e, new);
        if matches!(new, "numCache" | "numLit") {
            let p = prefix(e);
            if chart_child(e, "formatCode").is_none() {
                e.children.insert(
                    0,
                    node(
                        &p,
                        "formatCode",
                        vec![],
                        vec![Node::Text("General".into(), None)],
                    ),
                );
            }
            for child in &mut e.children {
                if let Node::Element(point) = child
                    && point.namespace == CHART
                    && local(point) == "pt"
                    && let Some(value) = child_mut(point, "v")
                {
                    let text = text(value);
                    pay(work, text.len().saturating_mul(8).saturating_add(64))?;
                    // Match XlsxWriter's numeric caches; nonnumeric source text
                    // becomes zero, while absent points remain absent.
                    let number = super::super::decimal(&text).unwrap_or(0.);
                    value.children = vec![Node::Text(number.to_string(), None)];
                    value.self_closing = false;
                }
            }
        }
        Ok(())
    })
}
fn labels(e: &mut Element, kind: ChartKind) {
    let allowed = match kind {
        ChartKind::Pie | ChartKind::Doughnut => &["bestFit", "ctr", "inEnd", "outEnd"][..],
        ChartKind::Bar | ChartKind::Column => &["ctr", "inBase", "inEnd", "outEnd"][..],
        ChartKind::StackedBar
        | ChartKind::StackedColumn
        | ChartKind::PercentStackedBar
        | ChartKind::PercentStackedColumn => &["ctr", "inBase", "inEnd"][..],
        ChartKind::Area => &["ctr"][..],
        _ => &["ctr", "l", "r", "t", "b"][..],
    };
    for child in &mut e.children {
        if let Node::Element(label) = child
            && label.namespace == CHART
            && local(label) == "dLbl"
        {
            labels(label, kind);
        }
    }
    if chart_child(e, "dLblPos")
        .and_then(|p| attribute(p, "val"))
        .is_some_and(|p| !allowed.contains(&p))
    {
        remove(e, &["dLblPos"]);
    }
    if !circular(kind) {
        remove(e, &["showLeaderLines", "leaderLines"]);
    }
}
pub(super) fn series(
    e: &mut Element,
    old: ChartKind,
    kind: ChartKind,
    work: &mut usize,
) -> Result<(), String> {
    let to_line = matches!(kind, ChartKind::Line | ChartKind::Scatter);
    if matches!(old, ChartKind::Line | ChartKind::Scatter) != to_line {
        super::colors::convert_paint(e, to_line)?;
    }
    if (old == ChartKind::Scatter) != (kind == ChartKind::Scatter) {
        let fields = if kind == ChartKind::Scatter {
            [("cat", "xVal"), ("val", "yVal")]
        } else {
            [("xVal", "cat"), ("yVal", "val")]
        };
        for (old, new) in fields {
            if let Some(source) = child_mut(e, old) {
                rename(source, new);
                if new == "xVal" {
                    numeric_categories(source, work)?;
                }
            }
        }
    }
    if kind == ChartKind::Line && chart_child(e, "marker").is_none() {
        let p = prefix(e);
        e.children.push(node(
            &p,
            "marker",
            vec![],
            vec![node(
                &p,
                "symbol",
                vec![("val".into(), "none".into())],
                vec![],
            )],
        ));
    }
    if let Some(labels_node) = child_mut(e, "dLbls") {
        labels(labels_node, kind);
    }
    if old == ChartKind::Scatter && kind != ChartKind::Scatter {
        e.children.retain(|n| !matches!(n,Node::Element(e) if e.namespace == CHART && local(e) == "errBars" && chart_child(e,"errDir").and_then(|d| attribute(d,"val")) == Some("x")));
    }
    for child in &mut e.children {
        if let Node::Element(error) = child
            && error.namespace == CHART
            && local(error) == "errBars"
            && (kind != ChartKind::Scatter || horizontal(old))
        {
            value(error, "errDir", if horizontal(kind) { "x" } else { "y" });
        }
    }
    let known = [
        "idx",
        "order",
        "tx",
        "spPr",
        "marker",
        "invertIfNegative",
        "pictureOptions",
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
        "shape",
        "extLst",
    ];
    let allowed = match kind {
        ChartKind::Line => &[
            "idx",
            "order",
            "tx",
            "spPr",
            "marker",
            "dPt",
            "dLbls",
            "trendline",
            "errBars",
            "cat",
            "val",
            "smooth",
            "extLst",
        ][..],
        ChartKind::Area => &[
            "idx",
            "order",
            "tx",
            "spPr",
            "pictureOptions",
            "dPt",
            "dLbls",
            "trendline",
            "errBars",
            "cat",
            "val",
            "extLst",
        ][..],
        ChartKind::Scatter => &[
            "idx",
            "order",
            "tx",
            "spPr",
            "marker",
            "dPt",
            "dLbls",
            "trendline",
            "errBars",
            "xVal",
            "yVal",
            "smooth",
            "extLst",
        ][..],
        ChartKind::Pie | ChartKind::Doughnut => &[
            "idx",
            "order",
            "tx",
            "spPr",
            "explosion",
            "dPt",
            "dLbls",
            "cat",
            "val",
            "extLst",
        ][..],
        _ => &[
            "idx",
            "order",
            "tx",
            "spPr",
            "invertIfNegative",
            "pictureOptions",
            "dPt",
            "dLbls",
            "trendline",
            "errBars",
            "cat",
            "val",
            "shape",
            "extLst",
        ][..],
    };
    order(e, &known, allowed, work)
}
pub(super) fn default_axis(
    id: &str,
    other: &str,
    numeric: bool,
    position: &str,
    work: &mut usize,
) -> Result<Element, String> {
    let tag = if numeric { "valAx" } else { "catAx" };
    let xml = format!(
        r#"<c:{tag} xmlns:c="{CHART}"><c:axId val="{id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="{position}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:tickLblPos val="nextTo"/><c:crossAx val="{other}"/><c:crosses val="autoZero"/></c:{tag}>"#
    );
    let Node::Element(axis) = parse(&xml, work)?.remove(0) else {
        unreachable!()
    };
    Ok(axis)
}
pub(super) fn axis(
    e: &mut Element,
    category: bool,
    old: ChartKind,
    kind: ChartKind,
    work: &mut usize,
) -> Result<(), String> {
    let numeric = !category || kind == ChartKind::Scatter;
    if category {
        if kind == ChartKind::Scatter {
            rename(e, "valAx");
        } else if old == ChartKind::Scatter {
            rename(e, "catAx");
            if let Some(scaling) = child_mut(e, "scaling") {
                remove(scaling, &["min", "max", "logBase"]);
            }
        }
    }
    if horizontal(old) != horizontal(kind) && !circular(old) {
        let position = chart_child(e, "axPos")
            .and_then(|p| attribute(p, "val"))
            .unwrap_or(if category { "b" } else { "l" });
        let next = match position {
            "b" => "l",
            "t" => "r",
            "l" => "b",
            _ => "t",
        };
        value(e, "axPos", next);
    }
    if numeric {
        value(
            e,
            "crossBetween",
            if matches!(kind, ChartKind::Scatter | ChartKind::Area) {
                "midCat"
            } else {
                "between"
            },
        );
    } else if local(e) == "catAx" && chart_child(e, "auto").is_none() {
        value(e, "auto", "1");
        value(e, "lblAlgn", "ctr");
        value(e, "lblOffset", "100");
    }
    if !category {
        let format = chart_child(e, "numFmt").and_then(|f| attribute(f, "formatCode"));
        let linked =
            chart_child(e, "numFmt").and_then(|f| attribute(f, "sourceLinked")) != Some("0");
        let next = if percent(kind) && linked && format.is_none_or(|f| f == "General") {
            Some("0%")
        } else if percent(old) && !percent(kind) && linked && format == Some("0%") {
            Some("General")
        } else {
            None
        };
        if let Some(next) = next {
            if let Some(f) = child_mut(e, "numFmt") {
                attr(f, "formatCode", next);
            } else {
                e.children.push(node(
                    &prefix(e),
                    "numFmt",
                    vec![
                        ("formatCode".into(), next.into()),
                        ("sourceLinked".into(), "1".into()),
                    ],
                    vec![],
                ));
            }
        }
    }
    let known = [
        "axId",
        "scaling",
        "delete",
        "axPos",
        "majorGridlines",
        "minorGridlines",
        "title",
        "numFmt",
        "majorTickMark",
        "minorTickMark",
        "tickLblPos",
        "spPr",
        "txPr",
        "crossAx",
        "crosses",
        "crossesAt",
        "auto",
        "lblAlgn",
        "lblOffset",
        "tickLblSkip",
        "tickMarkSkip",
        "noMultiLvlLbl",
        "crossBetween",
        "majorUnit",
        "minorUnit",
        "dispUnits",
        "baseTimeUnit",
        "majorTimeUnit",
        "minorTimeUnit",
        "extLst",
    ];
    let allowed = if numeric {
        &[
            "axId",
            "scaling",
            "delete",
            "axPos",
            "majorGridlines",
            "minorGridlines",
            "title",
            "numFmt",
            "majorTickMark",
            "minorTickMark",
            "tickLblPos",
            "spPr",
            "txPr",
            "crossAx",
            "crosses",
            "crossesAt",
            "crossBetween",
            "majorUnit",
            "minorUnit",
            "dispUnits",
            "extLst",
        ][..]
    } else if local(e) == "dateAx" {
        &[
            "axId",
            "scaling",
            "delete",
            "axPos",
            "majorGridlines",
            "minorGridlines",
            "title",
            "numFmt",
            "majorTickMark",
            "minorTickMark",
            "tickLblPos",
            "spPr",
            "txPr",
            "crossAx",
            "crosses",
            "crossesAt",
            "auto",
            "lblOffset",
            "baseTimeUnit",
            "majorUnit",
            "majorTimeUnit",
            "minorUnit",
            "minorTimeUnit",
            "extLst",
        ][..]
    } else {
        &[
            "axId",
            "scaling",
            "delete",
            "axPos",
            "majorGridlines",
            "minorGridlines",
            "title",
            "numFmt",
            "majorTickMark",
            "minorTickMark",
            "tickLblPos",
            "spPr",
            "txPr",
            "crossAx",
            "crosses",
            "crossesAt",
            "auto",
            "lblAlgn",
            "lblOffset",
            "tickLblSkip",
            "tickMarkSkip",
            "noMultiLvlLbl",
            "extLst",
        ][..]
    };
    order(e, &known, allowed, work)
}

/// Convert group metadata independently of its series, so mixed-source series
/// can each use their own original type before being assembled into a plot.
pub(super) fn plot_type(
    group: &mut Element,
    old: ChartKind,
    kind: ChartKind,
    ids: &[String],
    work: &mut usize,
) -> Result<(), String> {
    let count = group
        .children
        .iter()
        .filter(|n| matches!(n, Node::Element(e) if e.namespace == CHART && local(e) == "ser"))
        .count();
    if count == 0 {
        return Err("A chart needs at least one series".into());
    }
    if kind == ChartKind::Pie && count != 1 {
        return Err("A pie chart needs exactly one series".into());
    }
    if old != kind {
        rename(group, group_name(kind));
        if group_name(kind) == "barChart" {
            value(
                group,
                "barDir",
                if horizontal(kind) { "bar" } else { "col" },
            );
            if grouping(kind) != "clustered" {
                value(group, "overlap", "100");
            } else if matches!(grouping(old), "stacked" | "percentStacked") {
                remove(group, &["overlap"]);
            }
        }
        if !circular(kind) && kind != ChartKind::Scatter {
            value(group, "grouping", grouping(kind));
        }
        if kind == ChartKind::Scatter {
            value(group, "scatterStyle", "lineMarker");
        }
        if circular(kind) {
            if chart_child(group, "varyColors").is_none() {
                value(group, "varyColors", "1");
            }
            if chart_child(group, "firstSliceAng").is_none() {
                value(group, "firstSliceAng", "0");
            }
            if kind == ChartKind::Doughnut && chart_child(group, "holeSize").is_none() {
                value(group, "holeSize", "50");
            }
        }
        if kind == ChartKind::Line && chart_child(group, "marker").is_none() {
            value(group, "marker", "1");
        }
        if let Some(e) = child_mut(group, "dLbls") {
            labels(e, kind);
        }
    }
    remove(group, &["axId"]);
    if !circular(kind) {
        for id in ids {
            group.children.push(node(
                &prefix(group),
                "axId",
                vec![("val".into(), id.clone())],
                vec![],
            ));
        }
    }
    let known = [
        "barDir",
        "grouping",
        "scatterStyle",
        "varyColors",
        "ser",
        "dLbls",
        "gapWidth",
        "overlap",
        "serLines",
        "dropLines",
        "hiLowLines",
        "upDownBars",
        "marker",
        "smooth",
        "firstSliceAng",
        "holeSize",
        "axId",
        "extLst",
    ];
    let allowed = match kind {
        ChartKind::Line => &[
            "grouping",
            "varyColors",
            "ser",
            "dLbls",
            "dropLines",
            "hiLowLines",
            "upDownBars",
            "marker",
            "smooth",
            "axId",
            "extLst",
        ][..],
        ChartKind::Area => &[
            "grouping",
            "varyColors",
            "ser",
            "dLbls",
            "dropLines",
            "axId",
            "extLst",
        ][..],
        ChartKind::Pie => &["varyColors", "ser", "dLbls", "firstSliceAng", "extLst"][..],
        ChartKind::Doughnut => &[
            "varyColors",
            "ser",
            "dLbls",
            "firstSliceAng",
            "holeSize",
            "extLst",
        ][..],
        ChartKind::Scatter => &[
            "scatterStyle",
            "varyColors",
            "ser",
            "dLbls",
            "axId",
            "extLst",
        ][..],
        _ => &[
            "barDir",
            "grouping",
            "varyColors",
            "ser",
            "dLbls",
            "gapWidth",
            "overlap",
            "serLines",
            "axId",
            "extLst",
        ][..],
    };
    order(group, &known, allowed, work)?;
    Ok(())
}

/// Change one supported plot's type while retaining its series, compatible
/// formatting and chart-level metadata. Pie conversion requires one series.
/// Combined/unsupported plots fail explicitly. A no-op returns the original XML.
pub fn set_chart_kind(source: &str, kind: ChartKind, work: &mut usize) -> Result<String, String> {
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let old = super::inspection::chart_kind(chart)
        .ok_or("Changing combined or unsupported chart types is not available yet")?;
    if old == kind {
        pay(work, source.len())?;
        return Ok(source.to_owned());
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
    let plot = child_mut(child_mut(space, "chart").unwrap(), "plotArea")
        .ok_or("Missing chart plot area")?;
    let position = plot
        .children
        .iter()
        .position(
            |n| matches!(n,Node::Element(e) if e.namespace==CHART && local(e).ends_with("Chart")),
        )
        .ok_or("Missing chart plot")?;
    let Node::Element(mut group) = plot.children.remove(position) else {
        unreachable!()
    };
    let count = group
        .children
        .iter()
        .filter(|n| matches!(n,Node::Element(e) if e.namespace==CHART && local(e)=="ser"))
        .count();
    if count == 0 {
        return Err("A chart needs at least one series".into());
    }
    if kind == ChartKind::Pie && count != 1 {
        return Err("A pie chart needs exactly one series".into());
    }
    let mut ids = group
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "axId" => {
                attribute(e, "val").map(str::to_owned)
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut axes = Vec::new();
    if !circular(old) {
        if ids.len() != 2 || ids[0] == ids[1] {
            return Err("Expected two chart axes".into());
        }
        for id in &ids {
            let index = plot.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==CHART && matches!(local(e),"catAx"|"dateAx"|"valAx") && chart_child(e,"axId").and_then(|a|attribute(a,"val"))==Some(id.as_str()))).ok_or("Missing chart axis")?;
            let Node::Element(axis) = plot.children.remove(index) else {
                unreachable!()
            };
            axes.push(axis);
        }
        if old != ChartKind::Scatter && local(&axes[0]) == "valAx" {
            axes.swap(0, 1);
            ids.swap(0, 1);
        }
    } else if !circular(kind) {
        let used = walk(&plot.children)
            .filter(|e| e.namespace == CHART && local(e) == "axId")
            .filter_map(|e| attribute(e, "val").map(str::to_owned))
            .collect::<BTreeSet<_>>();
        ids.clear();
        let mut next = 1usize;
        while ids.len() < 2 {
            pay(work, 64)?;
            let id = next.to_string();
            next += 1;
            if !used.contains(&id) {
                ids.push(id);
            }
        }
        axes.push(default_axis(
            &ids[0],
            &ids[1],
            kind == ChartKind::Scatter,
            if horizontal(kind) { "l" } else { "b" },
            work,
        )?);
        axes.push(default_axis(
            &ids[1],
            &ids[0],
            true,
            if horizontal(kind) { "b" } else { "l" },
            work,
        )?);
    }
    for child in &mut group.children {
        if let Node::Element(e) = child
            && e.namespace == CHART
            && local(e) == "ser"
        {
            series(e, old, kind, work)?;
        }
    }
    plot_type(&mut group, old, kind, &ids, work)?;
    if circular(kind) {
        axes.clear();
    } else {
        for (i, e) in axes.iter_mut().enumerate() {
            axis(e, i == 0, old, kind, work)?;
        }
    }
    plot.children
        .insert(position.min(plot.children.len()), Node::Element(group));
    let axis_position=plot.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==CHART && matches!(local(e),"dTable"|"spPr"|"extLst"))).unwrap_or(plot.children.len());
    plot.children.splice(
        axis_position..axis_position,
        axes.into_iter().map(Node::Element),
    );
    serialize(&nodes, work)
}

/// Change one plot in a combination, retaining every other plot and any axes
/// they share. Series ordinals stay stable. Rotating a shared axis requires a
/// separate axis; changing a circular plot creates axes without reusing IDs.
pub fn set_chart_plot_kind(
    source: &str,
    plot_index: usize,
    kind: ChartKind,
    work: &mut usize,
) -> Result<String, String> {
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    let group = super::inspection::plots(chart)
        .nth(plot_index)
        .ok_or("Unknown chart plot")?;
    let old = super::inspection::plot_kind(group).ok_or("Unsupported chart plot type")?;
    if old == kind {
        pay(work, source.len())?;
        return Ok(source.into());
    }
    let ids: BTreeSet<_> = group
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "axId" => {
                attribute(e, "val").map(str::to_owned)
            }
            _ => None,
        })
        .collect();
    let others: BTreeSet<_> = super::inspection::plots(chart)
        .enumerate()
        .filter(|(i, _)| *i != plot_index)
        .flat_map(|(_, p)| p.children.iter())
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e) == "axId" => {
                attribute(e, "val").map(str::to_owned)
            }
            _ => None,
        })
        .collect();
    if !circular(kind) && horizontal(old) != horizontal(kind) && !ids.is_disjoint(&others) {
        return Err("Plots sharing an axis must keep the same orientation".into());
    }
    // Reuse the existing conversion on a bounded, isolated plot. Chart-level
    // metadata stays in the original tree; only the converted plot/axes return.
    let mut isolated = parse(source, work)?;
    let space = isolated
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
    let mut ordinal = 0;
    area.children.retain(|n| match n {
        Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => {
            let keep = ordinal == plot_index;
            ordinal += 1;
            keep
        }
        Node::Element(e)
            if e.namespace == CHART
                && matches!(local(e), "catAx" | "dateAx" | "valAx" | "serAx") =>
        {
            chart_child(e, "axId")
                .and_then(|e| attribute(e, "val"))
                .is_some_and(|id| ids.contains(id))
        }
        _ => true,
    });
    let converted_xml = set_chart_kind(&serialize(&isolated, work)?, kind, work)?;
    drop(isolated);
    let mut converted = parse(&converted_xml, work)?;
    drop(converted_xml);
    let space = converted
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
    let mut replacement = None;
    let mut axes = Vec::new();
    for node in std::mem::take(&mut area.children) {
        if let Node::Element(e) = node {
            if e.namespace == CHART && local(&e).ends_with("Chart") {
                replacement = Some(e);
            } else if e.namespace == CHART && matches!(local(&e), "catAx" | "dateAx" | "valAx") {
                axes.push(e);
            }
        }
    }
    drop(converted);
    let mut replacement = replacement.ok_or("Missing converted chart plot")?;
    let space = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let area = child_mut(child_mut(space, "chart").unwrap(), "plotArea").unwrap();
    if circular(old) && !circular(kind) {
        let used: BTreeSet<_> = walk(&area.children)
            .filter(|e| e.namespace == CHART && local(e) == "axId")
            .filter_map(|e| attribute(e, "val").map(str::to_owned))
            .collect();
        if used.len() > 2 {
            return Err("This chart already uses primary and secondary axes".into());
        }
        let previous: Vec<_> = replacement
            .children
            .iter()
            .filter_map(|n| match n {
                Node::Element(e) if e.namespace == CHART && local(e) == "axId" => {
                    attribute(e, "val").map(str::to_owned)
                }
                _ => None,
            })
            .collect();
        let mut next = Vec::new();
        let mut candidate = 1usize;
        while next.len() < previous.len() {
            pay(work, 64)?;
            let id = candidate.to_string();
            candidate += 1;
            if !used.contains(&id) {
                next.push(id);
            }
        }
        let mapping: BTreeMap<_, _> = previous.into_iter().zip(next).collect();
        for node in &mut replacement.children {
            if let Node::Element(e) = node
                && e.namespace == CHART
                && local(e) == "axId"
                && let Some(id) = attribute(e, "val").and_then(|id| mapping.get(id))
            {
                attr(e, "val", id);
            }
        }
        for (index, axis) in axes.iter_mut().enumerate() {
            for name in ["axId", "crossAx"] {
                if let Some(e) = child_mut(axis, name)
                    && let Some(id) = attribute(e, "val").and_then(|id| mapping.get(id))
                {
                    attr(e, "val", id);
                }
            }
            if !used.is_empty() {
                if index == 0 {
                    axis.children.insert(
                        2,
                        node(
                            &prefix(axis),
                            "delete",
                            vec![("val".into(), "1".into())],
                            vec![],
                        ),
                    );
                    value(axis, "tickLblPos", "none");
                    remove(axis, &["crosses"]);
                } else {
                    value(axis, "axPos", if horizontal(kind) { "t" } else { "r" });
                    value(axis, "crosses", "max");
                    remove(axis, &["majorGridlines"]);
                }
            }
        }
    }
    let position = area.children.iter().enumerate().filter(|(_,n)| matches!(n, Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart")))
        .nth(plot_index).map(|(i,_)|i).unwrap();
    area.children[position] = Node::Element(replacement);
    area.children.retain_mut(|node| {
        let Node::Element(e) = node else {
            return true;
        };
        if e.namespace != CHART || !matches!(local(e), "catAx" | "dateAx" | "valAx") {
            return true;
        }
        let Some(id) = chart_child(e, "axId").and_then(|e| attribute(e, "val")) else {
            return true;
        };
        if !ids.contains(id) {
            return true;
        }
        let replacement = axes
            .iter()
            .position(|e| chart_child(e, "axId").and_then(|e| attribute(e, "val")) == Some(id))
            .map(|i| axes.remove(i));
        if others.contains(id) {
            return true;
        }
        if let Some(replacement) = replacement {
            *e = replacement;
            true
        } else {
            false
        }
    });
    let position = area.children.iter().position(|n| matches!(n, Node::Element(e) if e.namespace == CHART && matches!(local(e), "dTable" | "spPr" | "extLst"))).unwrap_or(area.children.len());
    area.children
        .splice(position..position, axes.into_iter().map(Node::Element));
    serialize(&nodes, work)
}
