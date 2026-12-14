// Basic series cases ported from XlsxWriter's test/comparison/test_chart_*.py,
// revision 238e935a6980b648f7d7d09832f52e6b0565c2e8. Copyright 2013–2026
// John McNamara. BSD-2-Clause; see src/commands/spreadsheet/LICENSE.XlsxWriter.
use safe_bash_rust::commands::spreadsheet::{ChartDefinition, ChartKind, ChartSeries, Spreadsheet};
use super::chart_svg;
const LIMIT: usize = 64 * 1024 * 1024;

// Compare the authored Office XML with Excel's own fixtures. Caches are derived;
// printing and default legend text properties are optional for a new chart.
fn structure(xml: &str) -> Vec<String> {
    use office_package_rust::xml::{Node, parse};
    fn walk(nodes: &[Node], axes: &mut Vec<String>, result: &mut Vec<String>) {
        for node in nodes {
            match node {
                Node::Element(e) => {
                    let name = e.tag.rsplit(':').next().unwrap();
                    if ["numCache", "strCache", "printSettings", "txPr"].contains(&name) {
                        continue;
                    }
                    let mut attributes = e
                        .attrs
                        .iter()
                        .filter(|(k, _)| !k.starts_with("xmlns"))
                        .cloned()
                        .collect::<Vec<_>>();
                    if ["axId", "crossAx"].contains(&name) {
                        for (key, value) in &mut attributes {
                            if key == "val" {
                                let index =
                                    axes.iter().position(|v| v == value).unwrap_or_else(|| {
                                        axes.push(value.clone());
                                        axes.len() - 1
                                    });
                                *value = (index + 1).to_string();
                            }
                        }
                    }
                    attributes.sort();
                    result.push(format!("{}:{name}:{attributes:?}", e.namespace));
                    walk(&e.children, axes, result);
                    result.push(format!("/{name}"));
                }
                Node::Text(text, _) | Node::Cdata(text) if !text.trim().is_empty() => {
                    result.push(text.clone())
                }
                _ => {}
            }
        }
    }
    let mut result = Vec::new();
    walk(
        &parse(xml, None, None).unwrap().nodes,
        &mut Vec::new(),
        &mut result,
    );
    result
}

#[test]
fn authored_charts_match_original_excel_comparison_workbooks() {
    for (bytes, kind, sources, category, end) in [
        (
            include_bytes!("../fixtures/charts/chart_bar01.xlsx").as_slice(),
            ChartKind::Bar,
            "BC",
            true,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_bar09.xlsx").as_slice(),
            ChartKind::StackedBar,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_bar10.xlsx").as_slice(),
            ChartKind::PercentStackedBar,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column01.xlsx").as_slice(),
            ChartKind::Column,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column02.xlsx").as_slice(),
            ChartKind::StackedColumn,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column03.xlsx").as_slice(),
            ChartKind::PercentStackedColumn,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_line01.xlsx").as_slice(),
            ChartKind::Line,
            "ABC",
            false,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_area01.xlsx").as_slice(),
            ChartKind::Area,
            "BC",
            true,
            5,
        ),
        (
            include_bytes!("../fixtures/charts/chart_pie01.xlsx").as_slice(),
            ChartKind::Pie,
            "B",
            true,
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_doughnut01.xlsx").as_slice(),
            ChartKind::Doughnut,
            "B",
            true,
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_scatter01.xlsx").as_slice(),
            ChartKind::Scatter,
            "BC",
            true,
            5,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let original = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()
            .remove(0);
        let position = book.options.drawings[&0]
            .anchors(&book.sheets[0], &mut { LIMIT })
            .unwrap()
            .remove(0);
        let definition = ChartDefinition {
            kind,
            title: None,
            series: sources
                .chars()
                .map(|column| ChartSeries {
                    name: None,
                    categories: category.then(|| format!("=Sheet1!$A$1:$A${end}")),
                    values: format!("=Sheet1!${column}$1:${column}${end}"),
                })
                .collect(),
        };
        let before = book.to_json();
        let drawing = book
            .create_chart(0, &definition, position.clone(), LIMIT)
            .unwrap();
        assert_eq!(book.to_json(), before);
        assert_eq!(
            structure(&drawing.charts["rId1"]),
            structure(&book.options.drawings[&0].charts["rId1"]),
            "{kind:?}"
        );
        assert_eq!(
            drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap(),
            [position]
        );
        book.options.drawings.insert(0, drawing);
        let rendered = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()
            .remove(0);
        assert_eq!(rendered.bounds, original.bounds);
        // Producer-specific axis IDs also appear in the SVG inspection metadata.
        // Compare every path, paint, label and layout attribute after mapping IDs.
        assert_eq!(chart_svg::axis_ids(&rendered.svg.unwrap()), chart_svg::axis_ids(&original.svg.unwrap()), "{kind:?}");
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            reopened
                .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap()[0]
                .svg,
            book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap()[0]
                .svg
        );
    }
}

fn fixed_anchor() -> safe_bash_rust::commands::spreadsheet::DrawingAnchor {
    safe_bash_rust::commands::spreadsheet::DrawingAnchor::Absolute {
        x: 0,
        y: 0,
        width: 4572000,
        height: 2743200,
    }
}

#[test]
fn chart_creation_uses_the_reference_ast_and_escapes_authored_text() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Category"),
            (0, 0, 1, "Value"),
            (0, 1, 0, "<North & South>"),
            (0, 1, 1, "=21*2"),
            (0, 2, 0, "East"),
            (0, 2, 1, "7"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Sales", [0, 0, 2, 1], LIMIT).unwrap();
    let definition = ChartDefinition {
        kind: ChartKind::Column,
        title: Some("Sales <2026> & profits".into()),
        series: vec![ChartSeries {
            name: Some("Revenue & <cost>".into()),
            categories: Some("Sales[Category]".into()),
            values: "OFFSET(Sheet1!$B$2,0,0,2,1)".into(),
        }],
    };
    let before = book.to_json();
    let drawing = book
        .create_chart(0, &definition, fixed_anchor(), LIMIT)
        .unwrap();
    assert_eq!(book.to_json(), before);
    assert!(drawing.charts["rId1"].contains("<c:strRef>"));
    assert!(drawing.charts["rId1"].contains("Sales &lt;2026&gt; &amp; profits"));
    book.options.drawings.insert(0, drawing);
    let svg = book
        .render_charts(0, [0., 0., 1000., 1000.], LIMIT)
        .unwrap()
        .remove(0)
        .svg
        .unwrap();
    assert!(svg.contains("&lt;North &amp; South&gt;"));
    assert!(svg.contains("Revenue &amp; &lt;cost&gt;: 42"));
    let exported = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
    assert_eq!(
        reopened
            .render_charts(0, [0., 0., 1000., 1000.], LIMIT)
            .unwrap()[0]
            .svg,
        Ok(svg)
    );
}

#[test]
fn chart_creation_rejects_invalid_sources_anchors_and_exhausted_budgets_without_mutation() {
    use safe_bash_rust::commands::spreadsheet::DrawingAnchor;
    let book = Spreadsheet::new();
    let mut definition = ChartDefinition {
        kind: ChartKind::Column,
        title: None,
        series: vec![ChartSeries {
            name: None,
            categories: None,
            values: "Sheet1!A1:A5".into(),
        }],
    };
    let before = book.to_json();
    assert!(
        book.create_chart(0, &definition, fixed_anchor(), 1)
            .is_err()
    );
    assert!(
        book.create_chart(99, &definition, fixed_anchor(), LIMIT)
            .is_err()
    );
    assert!(
        book.create_chart(
            0,
            &definition,
            DrawingAnchor::Absolute {
                x: 0,
                y: 0,
                width: -1,
                height: 1
            },
            LIMIT
        )
        .is_err()
    );
    for source in [
        "SUM(A1:A5)",
        "Missing!A1:A5",
        "#REF!",
        "A1:B5",
        "A1,A3",
        "Sheet1!A0",
    ] {
        definition.series[0].values = source.into();
        assert!(
            book.create_chart(0, &definition, fixed_anchor(), LIMIT)
                .is_err(),
            "{source}"
        );
    }
    definition.series[0].values = "Sheet1!A1:A5".into();
    definition.kind = ChartKind::Scatter;
    assert!(
        book.create_chart(0, &definition, fixed_anchor(), LIMIT)
            .is_err()
    );
    definition.kind = ChartKind::Pie;
    definition.series.push(definition.series[0].clone());
    assert!(
        book.create_chart(0, &definition, fixed_anchor(), LIMIT)
            .is_err()
    );
    definition.series.clear();
    assert!(
        book.create_chart(0, &definition, fixed_anchor(), LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn new_one_cell_charts_keep_their_destination_and_cross_sheet_sources() {
    use safe_bash_rust::commands::spreadsheet::{DrawingAnchor, DrawingMarker};
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    book.add_sheet("Charts").unwrap();
    let anchor = DrawingAnchor::OneCell {
        from: DrawingMarker {
            row: 3,
            column: 2,
            row_offset: 12700,
            column_offset: 25400,
        },
        width: 4572000,
        height: 2743200,
    };
    let definition = ChartDefinition {
        kind: ChartKind::Column,
        title: None,
        series: vec![ChartSeries {
            name: None,
            categories: None,
            values: "Sheet1!$A$1".into(),
        }],
    };
    let drawing = book
        .create_chart(1, &definition, anchor.clone(), LIMIT)
        .unwrap();
    book.options.drawings.insert(1, drawing);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(!reopened.options.drawings.contains_key(&0));
    assert_eq!(
        reopened.options.drawings[&1]
            .anchors(&reopened.sheets[1], &mut { LIMIT })
            .unwrap(),
        [anchor]
    );
    assert!(
        reopened
            .render_charts(1, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Series 1: 42")
    );
}
