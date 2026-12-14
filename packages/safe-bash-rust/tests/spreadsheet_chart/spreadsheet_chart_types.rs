use safe_bash_rust::commands::spreadsheet::{
    ChartKind, ChartSourceRole, Spreadsheet, inspect_chart, set_chart_kind,
};
const LIMIT: usize = 64 * 1024 * 1024;
const KINDS: &[ChartKind] = &[
    ChartKind::Bar,
    ChartKind::StackedBar,
    ChartKind::PercentStackedBar,
    ChartKind::Column,
    ChartKind::StackedColumn,
    ChartKind::PercentStackedColumn,
    ChartKind::Line,
    ChartKind::Area,
    ChartKind::Pie,
    ChartKind::Doughnut,
    ChartKind::Scatter,
];
// Unchanged XlsxWriter comparison cases at 238e935a6980b648f7d7d09832f52e6b0565c2e8.
// BSD-2-Clause; see src/commands/spreadsheet/LICENSE.XlsxWriter.
const FIXTURES: &[&[u8]] = &[
    include_bytes!("../fixtures/charts/chart_bar01.xlsx"),
    include_bytes!("../fixtures/charts/chart_bar06.xlsx"),
    include_bytes!("../fixtures/charts/chart_bar07.xlsx"),
    include_bytes!("../fixtures/charts/chart_bar09.xlsx"),
    include_bytes!("../fixtures/charts/chart_bar10.xlsx"),
    include_bytes!("../fixtures/charts/chart_column01.xlsx"),
    include_bytes!("../fixtures/charts/chart_column02.xlsx"),
    include_bytes!("../fixtures/charts/chart_column03.xlsx"),
    include_bytes!("../fixtures/charts/chart_line01.xlsx"),
    include_bytes!("../fixtures/charts/chart_area01.xlsx"),
    include_bytes!("../fixtures/charts/chart_pie01.xlsx"),
    include_bytes!("../fixtures/charts/chart_doughnut01.xlsx"),
    include_bytes!("../fixtures/charts/chart_scatter01.xlsx"),
];
fn values(xml: &str) -> Vec<String> {
    inspect_chart(xml, &mut { LIMIT })
        .unwrap()
        .sources
        .into_iter()
        .filter(|s| matches!(s.role, ChartSourceRole::Values | ChartSourceRole::YValues))
        .map(|s| s.formula)
        .collect()
}
#[test]
fn original_xlsxwriter_plots_change_type_without_losing_series_or_excel_roundtrips() {
    for (fixture_index, fixture) in FIXTURES.iter().enumerate() {
        let base = Spreadsheet::import_xlsx(fixture, LIMIT).unwrap();
        let source = base.options.drawings[&0].charts.values().next().unwrap();
        let info = inspect_chart(source, &mut { LIMIT }).unwrap();
        assert_eq!(
            set_chart_kind(source, info.kind.unwrap(), &mut { LIMIT }).unwrap(),
            *source
        );
        for &kind in KINDS {
            if kind == ChartKind::Pie && values(source).len() != 1 {
                assert!(
                    set_chart_kind(source, kind, &mut { LIMIT })
                        .unwrap_err()
                        .contains("one series")
                );
                continue;
            }
            let changed = set_chart_kind(source, kind, &mut { LIMIT })
                .unwrap_or_else(|e| panic!("fixture {fixture_index}, {kind:?}: {e}"));
            assert_eq!(
                inspect_chart(&changed, &mut { LIMIT }).unwrap().kind,
                Some(kind)
            );
            assert_eq!(values(&changed), values(source));
            assert_eq!(
                inspect_chart(&changed, &mut { LIMIT }).unwrap().title,
                info.title
            );
            let mut book = Spreadsheet::import_xlsx(fixture, LIMIT).unwrap();
            let drawing = book.options.drawings.get_mut(&0).unwrap();
            *drawing.charts.values_mut().next().unwrap() = changed;
            let rendered = book
                .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap();
            assert!(rendered[0].svg.is_ok(), "{kind:?}: {:?}", rendered[0].svg);
            let exported = book.export_xlsx(LIMIT).unwrap();
            let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
            let saved = reopened.options.drawings[&0]
                .charts
                .values()
                .next()
                .unwrap();
            assert_eq!(
                inspect_chart(saved, &mut { LIMIT }).unwrap().kind,
                Some(kind)
            );
            assert_eq!(values(saved), values(source));
            assert_eq!(
                reopened.options.drawings[&0].xml,
                base.options.drawings[&0].xml
            );
        }
    }
}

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

fn source(bytes: &[u8]) -> String {
    Spreadsheet::import_xlsx(bytes, LIMIT)
        .unwrap()
        .options
        .drawings[&0]
        .charts
        .values()
        .next()
        .unwrap()
        .clone()
}
#[test]
fn converted_stacking_orientation_and_axes_match_original_excel_files() {
    let original = source(include_bytes!("../fixtures/charts/chart_column01.xlsx"));
    for fixture in [
        include_bytes!("../fixtures/charts/chart_column02.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_column03.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar09.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar10.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_line01.xlsx").as_slice(),
    ] {
        let expected = source(fixture);
        let kind = inspect_chart(&expected, &mut { LIMIT })
            .unwrap()
            .kind
            .unwrap();
        let actual = set_chart_kind(&original, kind, &mut { LIMIT }).unwrap();
        assert_eq!(structure(&actual), structure(&expected), "{kind:?}");
        let restored = set_chart_kind(&actual, ChartKind::Column, &mut { LIMIT }).unwrap();
        assert_eq!(structure(&restored), structure(&original));
    }
}
#[test]
fn implicit_scatter_indices_draw_the_same_points_as_explicit_indices() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_column01.xlsx"), LIMIT)
            .unwrap();
    let xml = book.options.drawings[&0].charts.values().next().unwrap();
    let implicit = set_chart_kind(xml, ChartKind::Scatter, &mut { LIMIT }).unwrap();
    assert!(!implicit.contains("<c:xVal>"));
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = implicit.clone();
    let before = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()[0]
        .svg
        .clone()
        .unwrap();
    // The source workbook contains five points per series. Excel's default X
    // values are 1..5, so explicitly supplying them must give identical geometry.
    let points = (1..=5)
        .map(|i| format!("<c:pt idx=\"{}\"><c:v>{i}</c:v></c:pt>", i - 1))
        .collect::<String>();
    let explicit = implicit.replace("<c:yVal>", &format!("<c:xVal><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val=\"5\"/>{points}</c:numLit></c:xVal><c:yVal>"));
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = explicit;
    assert_eq!(
        book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()[0]
            .svg
            .as_ref()
            .unwrap(),
        &before
    );
    assert!(!before.contains("d=\"\""));
}
#[test]
fn namespaces_styles_extensions_and_custom_axis_formats_survive_conversion() {
    let xml = source(include_bytes!("../fixtures/charts/chart_bar06.xlsx"))
        .replace("xmlns:c=", "xmlns:q=").replace("c:", "q:")
        .replace("<q:chartSpace ", "<q:chartSpace xmlns:x=\"urn:extension\" ")
        .replace("<q:val>", "<q:spPr><a:solidFill><a:srgbClr val=\"123456\"/></a:solidFill></q:spPr><q:val>")
        .replace("formatCode=\"General\" sourceLinked=\"1\"", "formatCode=\"0.00%\" sourceLinked=\"0\"")
        .replace("</q:barChart>", "<q:extLst><q:ext uri=\"test\"><x:barChart><x:grouping val=\"keep\"/></x:barChart></q:ext></q:extLst></q:barChart>");
    let converted = set_chart_kind(&xml, ChartKind::PercentStackedColumn, &mut { LIMIT }).unwrap();
    assert!(converted.contains("<x:barChart><x:grouping val=\"keep\"/></x:barChart>"));
    assert_eq!(converted.matches("<a:srgbClr val=\"123456\"/>").count(), 3);
    assert!(converted.contains("formatCode=\"0.00%\" sourceLinked=\"0\""));
    assert_eq!(
        inspect_chart(&converted, &mut { LIMIT }).unwrap().title,
        Some("Title".into())
    );
    assert_eq!(values(&converted), values(&xml));
    assert!(converted.contains("<q:axPos val=\"b\"/>"));
    let foreign = xml.replace("<q:plotArea>", "<q:plotArea><x:lineChart/>");
    assert!(
        set_chart_kind(&foreign, ChartKind::Area, &mut { LIMIT })
            .unwrap()
            .contains("<x:lineChart/>")
    );
}
#[test]
fn literal_categories_convert_to_numeric_scatter_caches_and_back() {
    let xml = source(include_bytes!("../fixtures/charts/chart_pie01.xlsx"));
    let start = xml.find("<c:cat>").unwrap();
    let end = xml.find("</c:cat>").unwrap() + "</c:cat>".len();
    let mut xml = xml;
    xml.replace_range(start..end, "<c:cat><c:strLit><c:ptCount val=\"3\"/><c:pt idx=\"0\"><c:v>12.5</c:v></c:pt><c:pt idx=\"1\"><c:v>text</c:v></c:pt><c:pt idx=\"2\"><c:v>-2</c:v></c:pt></c:strLit></c:cat>");
    let changed = set_chart_kind(&xml, ChartKind::Scatter, &mut { LIMIT }).unwrap();
    assert!(changed.contains("<c:xVal><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val=\"3\"/><c:pt idx=\"0\"><c:v>12.5</c:v></c:pt><c:pt idx=\"1\"><c:v>0</c:v></c:pt><c:pt idx=\"2\"><c:v>-2</c:v></c:pt></c:numLit></c:xVal>"));
    assert_eq!(changed.matches("<c:valAx").count(), 2);
    assert!(
        changed.contains("<c:crossAx val=\"1\"/>") && changed.contains("<c:crossAx val=\"2\"/>")
    );
    let restored = set_chart_kind(&changed, ChartKind::Pie, &mut { LIMIT }).unwrap();
    assert!(restored.contains("<c:cat><c:numLit>"));
    assert!(!restored.contains("<c:axId") && !restored.contains("<c:valAx"));
    assert_eq!(values(&xml), values(&restored));
}
#[test]
fn invalid_definitions_and_exhausted_budgets_fail_without_partial_results() {
    let xml = source(include_bytes!("../fixtures/charts/chart_column01.xlsx"));
    for budget in [0, 1, xml.len()] {
        assert!(set_chart_kind(&xml, ChartKind::Line, &mut { budget }).is_err());
    }
    for invalid in [
        "<broken>".to_string(),
        xml.replace("<c:plotArea>", "<c:plotArea><c:lineChart/>"),
        xml.replace("<c:valAx>", "<c:unknown>")
            .replace("</c:valAx>", "</c:unknown>"),
        xml.replace("<c:barChart>", "<c:bubbleChart>")
            .replace("</c:barChart>", "</c:bubbleChart>"),
    ] {
        assert!(set_chart_kind(&invalid, ChartKind::Area, &mut { LIMIT }).is_err());
    }
}

#[test]
fn horizontal_value_error_bars_follow_values_when_converting_to_scatter() {
    let xml = source(include_bytes!("../fixtures/charts/chart_bar01.xlsx")).replace(
        "<c:cat>",
        "<c:errBars><c:errDir val=\"x\"/><c:errBarType val=\"both\"/><c:errValType val=\"fixedVal\"/><c:val val=\"2\"/></c:errBars><c:cat>",
    );
    assert_eq!(xml.matches("<c:errDir val=\"x\"/>").count(), 2);
    let converted = set_chart_kind(&xml, ChartKind::Scatter, &mut { LIMIT }).unwrap();
    // The original horizontal value axis becomes the scatter Y axis, while
    // categories become X. Errors must stay attached to the measured values.
    assert_eq!(converted.matches("<c:errDir val=\"y\"/>").count(), 2);
    assert!(!converted.contains("<c:errDir val=\"x\"/>"));
    assert_eq!(
        structure(&set_chart_kind(&converted, ChartKind::Bar, &mut { LIMIT }).unwrap()),
        structure(&xml)
    );
}
