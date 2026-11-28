//! Bounded, self-contained SVG views of the preserved workbook chart parts.
//! Authored XML is parsed as data; no authored SVG, script or URL is emitted.
use super::*;
use crate::commands::spreadsheet::{DrawingAnchor, DrawingMarker, Sheet};
#[path = "drawing_render_svg.rs"]
mod svg;

#[derive(Debug)]
pub struct RenderedChart {
    pub id: String,
    pub label: String,
    /// CSS pixels in the worksheet, before scrolling: x, y, width, height.
    pub bounds: [f64; 4],
    /// Unsupported chart types retain their place and a display error.
    pub svg: Result<String, String>,
}

fn point(
    sheet: &Sheet<String>,
    filtered: &std::collections::BTreeSet<usize>,
    marker: DrawingMarker,
    work: &mut usize,
) -> Result<[f64; 2], String> {
    let default = sheet.default_row_height.unwrap_or(12.75);
    let mut hidden_height = 0.;
    for row in filtered.range(..marker.row) {
        pay(work, 32)?;
        let axis = sheet.rows.get(row);
        if axis.is_none_or(|a| !a.hidden) {
            hidden_height +=
                (axis.and_then(|a| a.size).unwrap_or(default) * 12700.).round() / 9525.;
        }
    }
    Ok([
        anchors::physical(
            &sheet.columns,
            sheet.default_column_width.unwrap_or(48.),
            (marker.column, marker.column_offset),
            work,
        )? as f64
            / 9525.,
        anchors::physical(
            &sheet.rows,
            sheet.default_row_height.unwrap_or(12.75),
            (marker.row, marker.row_offset),
            work,
        )? as f64
            / 9525.
            - hidden_height,
    ])
}

impl Spreadsheet {
    /// Preview one authored or draft chart using this workbook's live values.
    /// This does not add a drawing, recalculate volatile cells, or mutate XML.
    pub fn render_chart(
        &self,
        sheet: usize,
        source: &str,
        size: [f64; 2],
        limit: usize,
    ) -> Result<String, String> {
        self.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        if size.iter().any(|n| !n.is_finite() || *n <= 0.) {
            return Err("Invalid chart size".into());
        }
        let mut work = limit;
        let nodes = self.chart_nodes(sheet, source, limit / 4, &mut work)?;
        svg::render(
            &nodes,
            self.options.theme.as_deref(),
            size,
            "chart-preview",
            &mut work,
        )
    }

    /// Render intersecting charts using current calculated values. The source
    /// workbook is unchanged. The area and returned bounds are CSS pixels.
    pub fn render_charts(
        &self,
        sheet: usize,
        area: [f64; 4],
        limit: usize,
    ) -> Result<Vec<RenderedChart>, String> {
        let source = self.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        if area.iter().any(|n| !n.is_finite()) || area[2] <= 0. || area[3] <= 0. {
            return Err("Invalid chart viewport".into());
        }
        let Some(drawing) = self.options.drawings.get(&sheet) else {
            return Ok(Vec::new());
        };
        let mut work = limit;
        let filter_budget = work / 8;
        pay(&mut work, filter_budget)?;
        let filtered = self.filtered_rows(sheet, filter_budget)?;
        let positions = drawing.anchors(source, &mut work)?;
        let nodes = parse(&drawing.xml, &mut work)?;
        let root = root(&nodes)?;
        let anchors = root.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        });
        let query_budget = work / 4 / positions.len().max(1);
        let mut views = Vec::new();
        for (index, (anchor, position)) in anchors.zip(positions).enumerate() {
            let bounds = match position {
                DrawingAnchor::TwoCell { from, to } => {
                    let [x, y] = point(source, &filtered, from, &mut work)?;
                    let [right, bottom] = point(source, &filtered, to, &mut work)?;
                    [x, y, (right - x).max(0.), (bottom - y).max(0.)]
                }
                DrawingAnchor::OneCell {
                    from,
                    width,
                    height,
                } => {
                    let [x, y] = point(source, &filtered, from, &mut work)?;
                    [x, y, width as f64 / 9525., height as f64 / 9525.]
                }
                DrawingAnchor::Absolute {
                    x,
                    y,
                    width,
                    height,
                } => [
                    x as f64 / 9525.,
                    y as f64 / 9525.,
                    width as f64 / 9525.,
                    height as f64 / 9525.,
                ],
            };
            let [x, y, width, height] = bounds;
            if width <= 0.
                || height <= 0.
                || x + width <= area[0]
                || y + height <= area[1]
                || x >= area[0] + area[2]
                || y >= area[1] + area[3]
            {
                continue;
            }
            let frame = child(anchor, "graphicFrame").ok_or("Missing chart frame")?;
            let graphic = child(frame, "graphic").ok_or("Missing chart graphic")?;
            let data = child(graphic, "graphicData").ok_or("Missing chart data")?;
            let chart = child(data, "chart").ok_or("Missing chart reference")?;
            let (_, id) =
                relationship_attribute(chart, &[root, anchor, frame, graphic, data, chart])
                    .ok_or("Missing chart relationship")?;
            let xml = drawing.charts.get(id).ok_or("Missing chart definition")?;
            let nodes = self.chart_nodes(sheet, xml, query_budget, &mut work)?;
            let identifier = format!("chart-{sheet}-{index}");
            let svg = svg::render(
                &nodes,
                self.options.theme.as_deref(),
                [width, height],
                &identifier,
                &mut work,
            );
            if let Ok(svg) = &svg {
                pay(&mut work, svg.len())?;
            }
            if work == 0 {
                return Err(LIMIT.into());
            }
            let properties = child(frame, "nvGraphicFramePr").and_then(|n| child(n, "cNvPr"));
            let label = properties
                .and_then(|n| attribute(n, "descr").or_else(|| attribute(n, "name")))
                .unwrap_or("Spreadsheet chart")
                .to_owned();
            views.push(RenderedChart {
                id: format!("{id}:{index}"),
                label,
                bounds,
                svg,
            });
        }
        Ok(views)
    }
}
