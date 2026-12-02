//! Editable label contents follow XlsxWriter's chart.py writers and element
//! order (238e935a6980b648f7d7d09832f52e6b0565c2e8; see LICENSE.XlsxWriter).
use super::inspection::{chart_child, plot_kind, plots};
use super::*;

/// Effective settings after chart, series, and point inheritance. Custom text
/// and linked labels remain authored XML and are not replaced by these settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartLabelOptions {
    pub hidden: bool,
    pub value: bool,
    pub category: bool,
    pub series_name: bool,
    pub percentage: bool,
    pub legend_key: bool,
    pub position: Option<String>,
    pub separator: String,
    /// None uses the cell's number format (percentages default to 0%).
    pub number_format: Option<String>,
}
impl Default for ChartLabelOptions {
    fn default() -> Self {
        Self {
            hidden: false,
            value: false,
            category: false,
            series_name: false,
            percentage: false,
            legend_key: false,
            position: None,
            separator: "\n".into(),
            number_format: None,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartLabels {
    pub defaults: ChartLabelOptions,
    /// Only authored point overrides, in point-index order. Other points inherit defaults.
    pub points: Vec<(usize, ChartLabelOptions)>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChartLabelProperty {
    Hidden(bool),
    Value(bool),
    Category(bool),
    SeriesName(bool),
    Percentage(bool),
    LegendKey(bool),
    /// None removes this target's override and inherits the parent position.
    Position(Option<String>),
    /// None removes this target's override and inherits the parent separator.
    Separator(Option<String>),
    /// None explicitly restores cell-linked formatting, including under a custom parent format.
    NumberFormat(Option<String>),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChartLabelEdit {
    pub series: usize,
    /// None edits series defaults. Point overrides, custom text, and links are retained.
    pub point: Option<usize>,
    pub properties: Vec<ChartLabelProperty>,
}
const FIELDS: &[&str] = &[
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
fn children<'a>(element: &'a Element, name: &'a str) -> impl Iterator<Item = &'a Element> {
    element.children.iter().filter_map(move |n| match n {
        Node::Element(e) if e.namespace == CHART && local(e) == name => Some(e),
        _ => None,
    })
}
fn enabled(e: &Element) -> bool {
    !matches!(attribute(e, "val"), Some("0" | "false" | "off"))
}
fn apply(node: &Element, options: &mut ChartLabelOptions, work: &mut usize) -> Result<(), String> {
    for child in &node.children {
        let Node::Element(e) = child else { continue };
        if e.namespace != CHART {
            continue;
        }
        let size = match local(e) {
            "dLblPos" => attribute(e, "val").map_or(0, str::len),
            "numFmt" => attribute(e, "formatCode").map_or(0, str::len),
            "separator" => e
                .children
                .iter()
                .map(|n| match n {
                    Node::Text(s, _) | Node::Cdata(s) => s.len(),
                    _ => 0,
                })
                .sum(),
            _ => 0,
        };
        pay(work, size.saturating_add(64))?;
        match local(e) {
            "delete" => options.hidden = enabled(e),
            "showVal" => options.value = enabled(e),
            "showCatName" => options.category = enabled(e),
            "showSerName" => options.series_name = enabled(e),
            "showPercent" => options.percentage = enabled(e),
            "showLegendKey" => options.legend_key = enabled(e),
            "dLblPos" => options.position = attribute(e, "val").map(str::to_owned),
            "separator" => options.separator = text(e),
            "numFmt" => {
                options.number_format =
                    if matches!(attribute(e, "sourceLinked"), Some("1" | "true")) {
                        None
                    } else {
                        attribute(e, "formatCode").map(str::to_owned)
                    }
            }
            _ => (),
        }
    }
    Ok(())
}
fn index(point: &Element) -> Result<usize, String> {
    chart_child(point, "idx")
        .and_then(|e| attribute(e, "val"))
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "Invalid data label index".into())
}
pub(super) fn series_labels(chart: &Element, work: &mut usize) -> Result<Vec<ChartLabels>, String> {
    let mut result = Vec::new();
    for group in plots(chart) {
        if plot_kind(group).is_none() {
            return Ok(vec![]);
        }
        for series in children(group, "ser") {
            pay(work, 256)?;
            let mut defaults = ChartLabelOptions::default();
            let mut points: BTreeMap<usize, Vec<&Element>> = BTreeMap::new();
            for parent in [group, series] {
                for labels in children(parent, "dLbls") {
                    apply(labels, &mut defaults, work)?;
                    for point in children(labels, "dLbl") {
                        pay(work, 128)?;
                        points.entry(index(point)?).or_default().push(point);
                    }
                }
            }
            let points = points
                .into_iter()
                .map(|(index, nodes)| {
                    pay(
                        work,
                        defaults
                            .separator
                            .len()
                            .saturating_add(defaults.position.as_ref().map_or(0, String::len))
                            .saturating_add(defaults.number_format.as_ref().map_or(0, String::len))
                            .saturating_add(128),
                    )?;
                    let mut options = defaults.clone();
                    for node in nodes {
                        apply(node, &mut options, work)?;
                    }
                    Ok((index, options))
                })
                .collect::<Result<Vec<_>, String>>()?;
            result.push(ChartLabels { defaults, points });
        }
    }
    Ok(result)
}
impl ChartLabelProperty {
    fn name(&self) -> &'static str {
        match self {
            Self::Hidden(_) => "delete",
            Self::Value(_) => "showVal",
            Self::Category(_) => "showCatName",
            Self::SeriesName(_) => "showSerName",
            Self::Percentage(_) => "showPercent",
            Self::LegendKey(_) => "showLegendKey",
            Self::Position(_) => "dLblPos",
            Self::Separator(_) => "separator",
            Self::NumberFormat(_) => "numFmt",
        }
    }
    fn unchanged(&self, target: Option<&Element>) -> bool {
        let property = target.and_then(|target| {
            target.children.iter().rev().find_map(|n| match n {
                Node::Element(e) if e.namespace == CHART && local(e) == self.name() => Some(e),
                _ => None,
            })
        });
        if matches!(self, Self::Position(None) | Self::Separator(None)) {
            return property.is_none();
        }
        let Some(property) = property else {
            return false;
        };
        match self {
            Self::Hidden(v)
            | Self::Value(v)
            | Self::Category(v)
            | Self::SeriesName(v)
            | Self::Percentage(v)
            | Self::LegendKey(v) => *v == enabled(property),
            Self::Position(Some(v)) => attribute(property, "val") == Some(v.as_str()),
            Self::Separator(Some(v)) => v == &text(property),
            Self::NumberFormat(v) => {
                if let Some(v) = v {
                    !matches!(attribute(property, "sourceLinked"), Some("1" | "true"))
                        && attribute(property, "formatCode") == Some(v.as_str())
                } else {
                    matches!(attribute(property, "sourceLinked"), Some("1" | "true"))
                }
            }
            _ => unreachable!(),
        }
    }
    fn validate(&self, kind: ChartKind, work: &mut usize) -> Result<(), String> {
        if let Self::Percentage(true) = self
            && !matches!(kind, ChartKind::Pie | ChartKind::Doughnut)
        {
            return Err("Percentage labels require a pie or doughnut chart".into());
        }
        if let Self::Position(Some(position)) = self {
            let allowed = match kind {
                ChartKind::Pie | ChartKind::Doughnut => &["bestFit", "ctr", "inEnd", "outEnd"][..],
                ChartKind::Bar | ChartKind::Column => &["ctr", "inBase", "inEnd", "outEnd"][..],
                ChartKind::StackedBar
                | ChartKind::PercentStackedBar
                | ChartKind::StackedColumn
                | ChartKind::PercentStackedColumn => &["ctr", "inBase", "inEnd"][..],
                ChartKind::Area => &["ctr"][..],
                _ => &["ctr", "l", "r", "t", "b"][..],
            };
            if !allowed.contains(&position.as_str()) {
                return Err("Invalid data label position for this chart type".into());
            }
        }
        if let Self::Separator(Some(text)) | Self::NumberFormat(Some(text)) = self {
            pay(work, text.len().saturating_mul(16))?;
            if text
                .chars()
                .any(|c| c < ' ' && !matches!(c, '\n' | '\r' | '\t'))
            {
                return Err("Invalid data label text".into());
            }
        }
        Ok(())
    }
}
fn attribute_mut(e: &mut Element, name: &str, value: &str) {
    if let Some((_, old)) = e.attrs.iter_mut().find(|(key, _)| key == name) {
        *old = value.into()
    } else {
        e.attrs.push((name.into(), value.into()));
    }
}
fn write_property(target: &mut Element, property: &ChartLabelProperty) {
    let name = property.name();
    let remove = matches!(
        property,
        ChartLabelProperty::Position(None) | ChartLabelProperty::Separator(None)
    );
    let mut found = false;
    target.children.retain(|n| {
        if matches!(n,Node::Element(e) if e.namespace==CHART&&local(e)==name) {
            let keep = !remove && !found;
            found = true;
            keep
        } else {
            true
        }
    });
    if remove {
        return;
    }
    let order = FIELDS.iter().position(|field| *field == name).unwrap();
    let node = ensure_child(target, CHART, name, &FIELDS[order + 1..]);
    match property {
        ChartLabelProperty::Hidden(v)
        | ChartLabelProperty::Value(v)
        | ChartLabelProperty::Category(v)
        | ChartLabelProperty::SeriesName(v)
        | ChartLabelProperty::Percentage(v)
        | ChartLabelProperty::LegendKey(v) => {
            attribute_mut(node, "val", if *v { "1" } else { "0" })
        }
        ChartLabelProperty::Position(Some(v)) => attribute_mut(node, "val", v),
        ChartLabelProperty::Separator(Some(v)) => {
            node.children = vec![Node::Text(v.clone(), None)];
            node.self_closing = false;
        }
        ChartLabelProperty::NumberFormat(v) => {
            attribute_mut(node, "formatCode", v.as_deref().unwrap_or("General"));
            attribute_mut(node, "sourceLinked", if v.is_some() { "0" } else { "1" });
        }
        _ => unreachable!(),
    }
}
/// Apply sparse edits in one parse/serialize pass. Series defaults and individual
/// points retain custom labels, formulas, fonts, fills, borders and extensions.
/// Duplicate targets/properties and unsupported positions fail atomically.
/// Unchanged local properties return the original XML verbatim. Setting an
/// inherited property explicitly creates a local override, even if it currently
/// has the same value; this preserves intent when a parent changes in the batch.
pub fn set_chart_labels(
    source: &str,
    edits: &[ChartLabelEdit],
    work: &mut usize,
) -> Result<String, String> {
    pay(work, edits.len().saturating_mul(128))?;
    let mut nodes = parse(source, work)?;
    let space = root(&nodes)?;
    if space.namespace != CHART || local(space) != "chartSpace" {
        return Err("Unsupported chart definition".into());
    }
    let chart = chart_child(space, "chart").ok_or("Missing chart definition")?;
    if edits.is_empty() {
        pay(work, source.len())?;
        return Ok(source.into());
    }
    let infos = series_labels(chart, work)?;
    let mut series = Vec::new();
    for group in plots(chart) {
        let kind = plot_kind(group).ok_or("Unsupported chart data labels")?;
        for s in children(group, "ser") {
            pay(work, 64)?;
            series.push((kind, s));
        }
    }
    let mut requested = BTreeMap::new();
    for edit in edits {
        infos.get(edit.series).ok_or("Invalid data label series")?;
        if edit.point.is_some_and(|i| i >= 1_048_576) {
            return Err("Invalid data label point".into());
        }
        if requested.contains_key(&(edit.series, edit.point)) {
            return Err("Duplicate data label target".into());
        }
        let (kind, series) = series[edit.series];
        let labels = chart_child(series, "dLbls");
        let target = if let Some(point) = edit.point {
            labels.and_then(|labels| {
                children(labels, "dLbl").find(|e| e.namespace == CHART && index(e) == Ok(point))
            })
        } else {
            labels
        };
        let mut names = BTreeSet::new();
        let mut updates = Vec::new();
        for property in &edit.properties {
            pay(work, 128)?;
            if !names.insert(property.name()) {
                return Err("Duplicate data label property".into());
            }
            property.validate(kind, work)?;
            if !property.unchanged(target) {
                updates.push(property);
            }
        }
        requested.insert((edit.series, edit.point), updates);
    }
    requested.retain(|_, properties| !properties.is_empty());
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
    for (ordinal, series) in area
        .children
        .iter_mut()
        .filter_map(|n| match n {
            Node::Element(e) if e.namespace == CHART && local(e).ends_with("Chart") => Some(e),
            _ => None,
        })
        .flat_map(|group| {
            group.children.iter_mut().filter_map(|n| match n {
                Node::Element(e) if e.namespace == CHART && local(e) == "ser" => Some(e),
                _ => None,
            })
        })
        .enumerate()
    {
        for ((_, point), properties) in
            requested.range((ordinal, None)..=(ordinal, Some(usize::MAX)))
        {
            let labels = ensure_child(
                series,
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
                    "extLst",
                ],
            );
            let target = if let Some(point) = point {
                let at=labels.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==CHART&&local(e)=="dLbl"&&index(e)==Ok(*point))).unwrap_or_else(||{
                    let at=labels.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==CHART&&local(e)!="dLbl")).unwrap_or(labels.children.len());
                    labels.children.insert(at,node("c:","dLbl",vec![("xmlns:c".into(),CHART.into())],vec![node("c:","idx",vec![("val".into(),point.to_string())],vec![])]));labels.self_closing=false;at
                });
                let Node::Element(target) = &mut labels.children[at] else {
                    unreachable!()
                };
                target
            } else {
                labels
            };
            for property in properties {
                write_property(target, property);
            }
        }
    }
    serialize(&nodes, work)
}
