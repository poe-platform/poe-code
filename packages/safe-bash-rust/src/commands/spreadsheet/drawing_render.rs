//! Bounded, self-contained SVG views of the preserved workbook chart parts.
//! Authored XML is parsed as data; no authored SVG, script or URL is emitted.
use super::*;
#[path = "drawing_render_svg.rs"]
pub(in crate::commands::spreadsheet) mod svg;

#[derive(Debug)]
pub struct RenderedDrawing {
    pub id: String,
    pub label: String,
    /// CSS pixels in the worksheet, before scrolling: x, y, width, height.
    pub bounds: [f64; 4],
    /// Unsupported objects retain their place and a display error.
    pub svg: Result<String, String>,
}

/// Backwards-compatible name for the chart-only rendering API.
pub type RenderedChart = RenderedDrawing;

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
        let nodes = self.chart_nodes(sheet, source, true, limit / 4, &mut work)?;
        svg::render(
            &nodes,
            self.options.theme.as_deref(),
            self.options.date1904,
            size,
            "chart-preview",
            &mut work,
        )
    }

    /// Render intersecting charts using stored worksheet sizes and live values.
    pub fn render_charts(
        &self,
        sheet: usize,
        area: [f64; 4],
        limit: usize,
    ) -> Result<Vec<RenderedChart>, String> {
        self.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        if area.iter().any(|n| !n.is_finite()) || area[2] <= 0. || area[3] <= 0. {
            return Err("Invalid chart viewport".into());
        }
        if !self.options.drawings.contains_key(&sheet) {
            return Ok(Vec::new());
        }
        let mut work = limit;
        let coordinates = self.drawing_coordinates(sheet, &mut work)?;
        coordinates.render_charts(self, sheet, area, false, work)
    }
}

impl DrawingCoordinates {
    /// Render intersecting charts using current calculated values. The source
    /// workbook is unchanged. The area and returned bounds are CSS pixels.
    /// Printing skips nonprinting anchors before refreshing chart values.
    pub fn render_charts(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        area: [f64; 4],
        printing: bool,
        limit: usize,
    ) -> Result<Vec<RenderedChart>, String> {
        let source = book.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        if area.iter().any(|n| !n.is_finite()) || area[2] <= 0. || area[3] <= 0. {
            return Err("Invalid chart viewport".into());
        }
        let Some(drawing) = book.options.drawings.get(&sheet) else {
            return Ok(Vec::new());
        };
        let mut work = limit;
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
            if anchor_api::hidden(anchor) || (printing && !anchor_api::prints_with_sheet(anchor)) {
                continue;
            }
            let bounds = self.bounds(&position)?;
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
            let nodes = book.chart_nodes(sheet, xml, true, query_budget, &mut work)?;
            let identifier = format!("chart-{sheet}-{index}");
            let svg = svg::render(
                &nodes,
                book.options.theme.as_deref(),
                book.options.date1904,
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
