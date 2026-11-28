//! Chart construction follows XlsxWriter chart.py and chart_{bar,column,line,
//! area,pie,doughnut,scatter}.py, revision 238e935a6980b648f7d7d09832f52e6b0565c2e8.
//! Copyright 2013–2026 John McNamara. BSD-2-Clause; see LICENSE.XlsxWriter.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChartKind {
    Bar,
    StackedBar,
    PercentStackedBar,
    Column,
    StackedColumn,
    PercentStackedColumn,
    Line,
    Area,
    Pie,
    Doughnut,
    Scatter,
}

#[derive(Clone, Debug)]
pub struct ChartSeries {
    pub name: Option<String>,
    /// A row or column reference. Required for scatter X values.
    pub categories: Option<String>,
    /// A row or column reference, including names and structured references.
    pub values: String,
}

#[derive(Clone, Debug)]
pub struct ChartDefinition {
    pub kind: ChartKind,
    pub title: Option<String>,
    pub series: Vec<ChartSeries>,
}

fn marker_xml(name: &str, point: DrawingMarker, xml: &mut String) {
    write!(xml, "<xdr:{name}><xdr:col>{}</xdr:col><xdr:colOff>{}</xdr:colOff><xdr:row>{}</xdr:row><xdr:rowOff>{}</xdr:rowOff></xdr:{name}>", point.column, point.column_offset, point.row, point.row_offset).unwrap();
}

impl Spreadsheet {
    /// Construct one independent chart without changing this workbook. Sources
    /// are validated together through the formula AST; no cells are recalculated.
    /// The result can be composed with other objects using `from_chart_objects`.
    pub fn create_chart(
        &self,
        sheet: usize,
        definition: &ChartDefinition,
        anchor: DrawingAnchor,
        limit: usize,
    ) -> Result<WorksheetDrawing, String> {
        self.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        let mut work = limit;
        let ChartDefinition {
            kind,
            title,
            series,
        } = definition;
        if series.is_empty() {
            return Err("A chart needs at least one series".into());
        }
        if *kind == ChartKind::Pie && series.len() != 1 {
            return Err("A pie chart needs exactly one series".into());
        }
        pay(
            &mut work,
            title.as_ref().map_or(0, String::len).saturating_mul(8),
        )?;
        let mut requests = Vec::new();
        for series in series {
            pay(&mut work, 2048)?;
            for text in [
                series.name.as_deref(),
                series.categories.as_deref(),
                Some(series.values.as_str()),
            ]
            .into_iter()
            .flatten()
            {
                pay(&mut work, text.len().saturating_mul(8))?;
            }
            if *kind == ChartKind::Scatter && series.categories.is_none() {
                return Err("Scatter charts need an X reference for every series".into());
            }
            requests.push((series.values.as_str(), (sheet, 0, 0)));
            if let Some(categories) = &series.categories {
                requests.push((categories.as_str(), (sheet, 0, 0)));
            }
        }
        let budget = work / 3;
        pay(&mut work, budget)?;
        let ranges = self.resolve_ranges(&requests, budget)?;
        if ranges
            .iter()
            .any(|(_, [top, left, bottom, right])| top != bottom && left != right)
        {
            return Err("Chart series must use one row or one column".into());
        }
        let mut ranges = ranges.into_iter();
        let horizontal = matches!(
            kind,
            ChartKind::Bar | ChartKind::StackedBar | ChartKind::PercentStackedBar
        );
        let columns = matches!(
            kind,
            ChartKind::Column | ChartKind::StackedColumn | ChartKind::PercentStackedColumn
        );
        let circular = matches!(kind, ChartKind::Pie | ChartKind::Doughnut);
        let scatter = *kind == ChartKind::Scatter;
        let stacked = matches!(kind, ChartKind::StackedBar | ChartKind::StackedColumn);
        let percent = matches!(
            kind,
            ChartKind::PercentStackedBar | ChartKind::PercentStackedColumn
        );
        let group = match kind {
            ChartKind::Line => "lineChart",
            ChartKind::Area => "areaChart",
            ChartKind::Pie => "pieChart",
            ChartKind::Doughnut => "doughnutChart",
            ChartKind::Scatter => "scatterChart",
            _ => "barChart",
        };
        let escape = xml::Escaping::Unicode;
        let mut chart = format!(
            r#"<c:chartSpace xmlns:c="{CHART}" xmlns:a="{MAIN}"><c:lang val="en-US"/><c:chart>"#
        );
        if let Some(title) = title {
            write!(chart, "<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:r><a:rPr lang=\"en-US\"/><a:t>{}</a:t></a:r></a:p></c:rich></c:tx><c:layout/></c:title>", escape.escape(title, false)).unwrap();
        }
        write!(chart, "<c:plotArea><c:layout/><c:{group}>").unwrap();
        if horizontal || columns {
            write!(
                chart,
                "<c:barDir val=\"{}\"/>",
                if horizontal { "bar" } else { "col" }
            )
            .unwrap();
        }
        if circular {
            chart.push_str("<c:varyColors val=\"1\"/>");
        } else if scatter {
            chart.push_str("<c:scatterStyle val=\"lineMarker\"/>");
        } else {
            let grouping = if percent {
                "percentStacked"
            } else if stacked {
                "stacked"
            } else if horizontal || columns {
                "clustered"
            } else {
                "standard"
            };
            write!(chart, "<c:grouping val=\"{grouping}\"/>").unwrap();
        }
        for (index, series) in series.iter().enumerate() {
            ranges.next().ok_or("Missing chart value reference")?;
            write!(
                chart,
                "<c:ser><c:idx val=\"{index}\"/><c:order val=\"{index}\"/>"
            )
            .unwrap();
            if let Some(name) = &series.name {
                write!(
                    chart,
                    "<c:tx><c:v>{}</c:v></c:tx>",
                    escape.escape(name, false)
                )
                .unwrap();
            }
            if scatter {
                chart.push_str("<c:spPr><a:ln w=\"28575\"><a:noFill/></a:ln></c:spPr>");
            } else if *kind == ChartKind::Line {
                chart.push_str("<c:marker><c:symbol val=\"none\"/></c:marker>");
            }
            if let Some(categories) = &series.categories {
                let (s, [top, left, bottom, right]) =
                    ranges.next().ok_or("Missing chart category reference")?;
                pay(
                    &mut work,
                    (bottom - top + 1)
                        .saturating_mul(right - left + 1)
                        .saturating_mul(64),
                )?;
                let strings = !scatter
                    && (top..=bottom).any(|row| {
                        (left..=right).any(|column| {
                            self.cell(s, row, column)
                                .is_some_and(|cell| matches!(cell.value, Some(Value::Text(_))))
                        })
                    });
                let element = if scatter { "xVal" } else { "cat" };
                let reference = if strings { "strRef" } else { "numRef" };
                write!(
                    chart,
                    "<c:{element}><c:{reference}><c:f>{}</c:f></c:{reference}></c:{element}>",
                    escape.escape(categories.strip_prefix('=').unwrap_or(categories), false)
                )
                .unwrap();
            }
            let element = if scatter { "yVal" } else { "val" };
            write!(
                chart,
                "<c:{element}><c:numRef><c:f>{}</c:f></c:numRef></c:{element}></c:ser>",
                escape.escape(
                    series.values.strip_prefix('=').unwrap_or(&series.values),
                    false
                )
            )
            .unwrap();
        }
        if circular {
            chart.push_str("<c:firstSliceAng val=\"0\"/>");
            if *kind == ChartKind::Doughnut {
                chart.push_str("<c:holeSize val=\"50\"/>");
            }
        } else {
            if stacked || percent {
                chart.push_str("<c:overlap val=\"100\"/>");
            }
            if *kind == ChartKind::Line {
                chart.push_str("<c:marker val=\"1\"/>");
            }
            chart.push_str("<c:axId val=\"1\"/><c:axId val=\"2\"/>");
        }
        write!(chart, "</c:{group}>").unwrap();
        if !circular {
            for axis in 0..2 {
                let numeric = scatter || axis == 1;
                let tag = if numeric { "valAx" } else { "catAx" };
                let id = axis + 1;
                let other = 2 - axis;
                let position = if (axis == 0) != horizontal { "b" } else { "l" };
                write!(chart, "<c:{tag}><c:axId val=\"{id}\"/><c:scaling><c:orientation val=\"minMax\"/></c:scaling><c:axPos val=\"{position}\"/>").unwrap();
                if axis == 1 {
                    chart.push_str("<c:majorGridlines/>");
                }
                if numeric || series.iter().any(|s| s.categories.is_some()) {
                    let format = if percent && axis == 1 {
                        "0%"
                    } else {
                        "General"
                    };
                    write!(
                        chart,
                        "<c:numFmt formatCode=\"{format}\" sourceLinked=\"1\"/>"
                    )
                    .unwrap();
                }
                write!(chart, "<c:tickLblPos val=\"nextTo\"/><c:crossAx val=\"{other}\"/><c:crosses val=\"autoZero\"/>").unwrap();
                if numeric {
                    let between = if scatter || *kind == ChartKind::Area {
                        "midCat"
                    } else {
                        "between"
                    };
                    write!(chart, "<c:crossBetween val=\"{between}\"/>").unwrap();
                } else {
                    chart.push_str(
                        "<c:auto val=\"1\"/><c:lblAlgn val=\"ctr\"/><c:lblOffset val=\"100\"/>",
                    );
                }
                write!(chart, "</c:{tag}>").unwrap();
            }
        }
        chart.push_str("</c:plotArea><c:legend><c:legendPos val=\"r\"/><c:layout/></c:legend><c:plotVisOnly val=\"1\"/></c:chart></c:chartSpace>");
        let mut xml = format!(
            r#"<xdr:wsDr xmlns:xdr="{DRAWING}" xmlns:a="{MAIN}" xmlns:c="{CHART}" xmlns:r="{REL}">"#
        );
        let tag = match anchor {
            DrawingAnchor::TwoCell { from, to } => {
                xml.push_str("<xdr:twoCellAnchor>");
                marker_xml("from", from, &mut xml);
                marker_xml("to", to, &mut xml);
                "twoCellAnchor"
            }
            DrawingAnchor::OneCell {
                from,
                width,
                height,
            } => {
                xml.push_str("<xdr:oneCellAnchor>");
                marker_xml("from", from, &mut xml);
                write!(xml, "<xdr:ext cx=\"{width}\" cy=\"{height}\"/>").unwrap();
                "oneCellAnchor"
            }
            DrawingAnchor::Absolute {
                x,
                y,
                width,
                height,
            } => {
                write!(xml, "<xdr:absoluteAnchor><xdr:pos x=\"{x}\" y=\"{y}\"/><xdr:ext cx=\"{width}\" cy=\"{height}\"/>").unwrap();
                "absoluteAnchor"
            }
        };
        write!(xml, "<xdr:graphicFrame macro=\"\"><xdr:nvGraphicFramePr><xdr:cNvPr id=\"1\" name=\"Chart 1\"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/></xdr:xfrm><a:graphic><a:graphicData uri=\"{CHART}\"><c:chart r:id=\"rId1\"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:{tag}></xdr:wsDr>").unwrap();
        let drawing = WorksheetDrawing {
            xml,
            charts: [("rId1".into(), chart)].into(),
        };
        drawing.validate(&mut work)?;
        Ok(drawing)
    }
}
