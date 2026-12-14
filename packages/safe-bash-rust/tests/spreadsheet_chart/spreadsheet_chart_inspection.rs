use safe_bash_rust::commands::spreadsheet::{
    ChartKind, ChartSourceRole, Spreadsheet, inspect_chart, map_chart_formulas, set_chart_title,
};
const LIMIT: usize = 64 * 1024 * 1024;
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

// Original XlsxWriter comparison files from 238e935a6980b648f7d7d09832f52e6b0565c2e8.
// BSD-2-Clause; see ../src/commands/spreadsheet/LICENSE.XlsxWriter.
#[test]
fn original_titles_and_series_references_have_meaningful_roles_in_formula_order() {
    let literal = source(include_bytes!("../fixtures/charts/chart_bar06.xlsx"));
    let info = inspect_chart(&literal, &mut { LIMIT }).unwrap();
    assert_eq!(info.kind, Some(ChartKind::Bar));
    assert_eq!(info.title.as_deref(), Some("Title"));
    assert_eq!(
        info.sources
            .iter()
            .map(|s| (s.series, s.role))
            .collect::<Vec<_>>(),
        vec![
            (Some(0), ChartSourceRole::Values),
            (Some(1), ChartSourceRole::Values),
            (Some(2), ChartSourceRole::Values),
        ]
    );
    let linked = source(include_bytes!("../fixtures/charts/chart_bar07.xlsx"));
    let info = inspect_chart(&linked, &mut { LIMIT }).unwrap();
    assert!(info.title.is_none());
    assert_eq!(
        info.sources.iter().map(|s| s.role).collect::<Vec<_>>(),
        vec![
            ChartSourceRole::Title,
            ChartSourceRole::Values,
            ChartSourceRole::Values,
            ChartSourceRole::Values,
            ChartSourceRole::AxisTitle,
            ChartSourceRole::AxisTitle,
        ]
    );
    let mut actual = Vec::new();
    assert_eq!(
        map_chart_formulas(&linked, &mut { LIMIT }, |f| {
            actual.push(f.to_owned());
            Ok(f.to_owned())
        })
        .unwrap(),
        linked
    );
    assert_eq!(
        info.sources
            .iter()
            .map(|s| s.formula.clone())
            .collect::<Vec<_>>(),
        actual
    );
}

#[test]
fn title_edits_leave_axes_series_and_other_chart_settings_intact() {
    let source = source(include_bytes!("../fixtures/charts/chart_bar06.xlsx"));
    assert_eq!(
        set_chart_title(&source, Some("Title"), &mut { LIMIT }).unwrap(),
        source
    );
    let updated =
        set_chart_title(&source, Some("Sales < 10 & costs\n2026"), &mut { LIMIT }).unwrap();
    let before = inspect_chart(&source, &mut { LIMIT }).unwrap();
    let after = inspect_chart(&updated, &mut { LIMIT }).unwrap();
    assert_eq!(after.title.as_deref(), Some("Sales < 10 & costs\n2026"));
    assert_eq!(before.sources, after.sources);
    assert!(updated.contains("Pear"));
    assert!(updated.contains("Apple"));
    let removed = set_chart_title(&updated, None, &mut { LIMIT }).unwrap();
    assert!(
        inspect_chart(&removed, &mut { LIMIT })
            .unwrap()
            .title
            .is_none()
    );
    assert!(removed.contains("Pear"));
    assert!(removed.contains("Apple"));
    assert_eq!(
        set_chart_title(&removed, None, &mut { LIMIT }).unwrap(),
        removed
    );
}

#[test]
fn original_plot_types_are_identified_without_changing_their_xml() {
    for (bytes, kind) in [
        (
            include_bytes!("../fixtures/charts/chart_bar01.xlsx").as_slice(),
            ChartKind::Bar,
        ),
        (
            include_bytes!("../fixtures/charts/chart_bar09.xlsx").as_slice(),
            ChartKind::StackedBar,
        ),
        (
            include_bytes!("../fixtures/charts/chart_bar10.xlsx").as_slice(),
            ChartKind::PercentStackedBar,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column01.xlsx").as_slice(),
            ChartKind::Column,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column02.xlsx").as_slice(),
            ChartKind::StackedColumn,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column03.xlsx").as_slice(),
            ChartKind::PercentStackedColumn,
        ),
        (
            include_bytes!("../fixtures/charts/chart_line01.xlsx").as_slice(),
            ChartKind::Line,
        ),
        (
            include_bytes!("../fixtures/charts/chart_area01.xlsx").as_slice(),
            ChartKind::Area,
        ),
        (
            include_bytes!("../fixtures/charts/chart_pie01.xlsx").as_slice(),
            ChartKind::Pie,
        ),
        (
            include_bytes!("../fixtures/charts/chart_doughnut01.xlsx").as_slice(),
            ChartKind::Doughnut,
        ),
        (
            include_bytes!("../fixtures/charts/chart_scatter01.xlsx").as_slice(),
            ChartKind::Scatter,
        ),
    ] {
        let source = source(bytes);
        let info = inspect_chart(&source, &mut { LIMIT }).unwrap();
        assert_eq!(info.kind, Some(kind));
        if kind == ChartKind::Scatter {
            assert_eq!(
                info.sources.iter().map(|s| s.role).collect::<Vec<_>>(),
                vec![
                    ChartSourceRole::XValues,
                    ChartSourceRole::YValues,
                    ChartSourceRole::XValues,
                    ChartSourceRole::YValues
                ]
            );
        }
        assert_eq!(
            set_chart_title(&source, None, &mut { LIMIT }).unwrap(),
            source
        );
    }
}

fn without_main_title(source: &str) -> String {
    use office_package_rust::xml::{Node, parse};
    let mut nodes = parse(source, None, None).unwrap().nodes;
    let root = nodes
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let chart = root
        .children
        .iter_mut()
        .find_map(|n| match n {
            Node::Element(e) if e.tag.ends_with(":chart") => Some(e),
            _ => None,
        })
        .unwrap();
    chart.children.retain(|n|!matches!(n,Node::Element(e) if e.tag.ends_with(":title")||e.tag.ends_with(":autoTitleDeleted")));
    format!("{root:?}")
}
#[test]
fn title_changes_preserve_all_other_xml_and_do_not_confuse_namespace_prefixes() {
    for bytes in [
        include_bytes!("../fixtures/charts/chart_bar06.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar07.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar01.xlsx").as_slice(),
    ] {
        let original = source(bytes)
            .replace("xmlns:c=", "xmlns:q=")
            .replace("<c:", "<q:")
            .replace("</c:", "</q:");
        for title in [Some("A & B < \"C\"\n日本語"), None] {
            let updated = set_chart_title(&original, title, &mut { LIMIT }).unwrap();
            assert_eq!(
                inspect_chart(&updated, &mut { LIMIT })
                    .unwrap()
                    .title
                    .as_deref(),
                title
            );
            assert_eq!(without_main_title(&updated), without_main_title(&original));
        }
    }
}
#[test]
fn unsupported_combined_charts_keep_source_roles_and_title_edits() {
    let source = r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:x="urn:extension"><c:chart><c:plotArea><c:bubbleChart><c:ser><c:idx val="42"/><c:tx><c:strRef><c:f>Sheet1!A1</c:f></c:strRef></c:tx><c:xVal><c:numRef><c:f>Sheet1!A2:A3</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>Sheet1!B2:B3</c:f></c:numRef></c:yVal><c:bubbleSize><c:numRef><c:f>Sheet1!C2:C3</c:f></c:numRef></c:bubbleSize></c:ser></c:bubbleChart><c:lineChart><c:ser><c:idx val="7"/><c:val><c:numRef><c:f>Sheet1!D2:D3</c:f></c:numRef></c:val></c:ser></c:lineChart></c:plotArea><x:plotArea><x:lineChart><x:f>not a formula</x:f></x:lineChart></x:plotArea></c:chart></c:chartSpace>"#;
    let info = inspect_chart(source, &mut { LIMIT }).unwrap();
    assert!(info.kind.is_none());
    assert_eq!(info.sources.len(), 5);
    assert_eq!(info.sources[0].role, ChartSourceRole::SeriesName);
    assert_eq!(info.sources[3].role, ChartSourceRole::BubbleSize);
    assert_eq!(info.sources[3].series, Some(0));
    assert_eq!(info.sources[4].series, Some(1));
    let changed = set_chart_title(source, Some("Combined"), &mut { LIMIT }).unwrap();
    assert_eq!(without_main_title(&changed), without_main_title(source));
}
#[test]
fn malformed_and_over_budget_chart_operations_fail_without_partial_results() {
    let source = source(include_bytes!("../fixtures/charts/chart_bar06.xlsx"));
    assert!(inspect_chart(&source, &mut 0).is_err());
    assert!(set_chart_title(&source, Some("New"), &mut 0).is_err());
    assert!(set_chart_title(&source, Some("Bad\u{1}"), &mut { LIMIT }).is_err());
    for input in [
        "<chart/>",
        "<x:chartSpace xmlns:x='foreign'><x:chart/></x:chartSpace>",
        "<broken",
    ] {
        assert!(inspect_chart(input, &mut { LIMIT }).is_err());
        assert!(set_chart_title(input, Some("New"), &mut { LIMIT }).is_err());
    }
    assert_eq!(
        inspect_chart(&source, &mut { LIMIT })
            .unwrap()
            .title
            .as_deref(),
        Some("Title")
    );
}

#[test]
fn isolated_chart_previews_use_live_values_without_changing_the_workbook() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_bar06.xlsx"), LIMIT)
            .unwrap();
    book.edit(&[(0, 0, 1, "42")], LIMIT).unwrap();
    let before = book.to_json();
    let source = book.options.drawings[&0].charts.values().next().unwrap();
    let draft = set_chart_title(source, Some("Draft title"), &mut { LIMIT }).unwrap();
    let preview = book.render_chart(0, &draft, [480., 288.], LIMIT).unwrap();
    assert!(preview.contains("Draft title"));
    assert!(preview.contains("42"));
    assert_eq!(book.to_json(), before);
    for size in [
        [0., 288.],
        [-1., 288.],
        [f64::NAN, 288.],
        [480., f64::INFINITY],
    ] {
        assert!(book.render_chart(0, &draft, size, LIMIT).is_err());
    }
    assert!(book.render_chart(999, &draft, [480., 288.], LIMIT).is_err());
    assert!(book.render_chart(0, &draft, [480., 288.], 0).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn linked_point_labels_are_not_series_names_and_keep_formula_order() {
    let original = source(include_bytes!("../fixtures/charts/chart_data_labels27.xlsx"));
    let info = inspect_chart(&original, &mut { LIMIT }).unwrap();
    let mut formulas = Vec::new();
    map_chart_formulas(&original, &mut { LIMIT }, |f| {
        formulas.push(f.to_owned());
        Ok(f.to_owned())
    })
    .unwrap();
    assert_eq!(
        info.sources
            .iter()
            .map(|s| s.formula.clone())
            .collect::<Vec<_>>(),
        formulas
    );
    let linked: Vec<_> = info
        .sources
        .iter()
        .filter(|s| s.formula == "Sheet1!$D$1")
        .collect();
    assert_eq!(linked.len(), 1);
    for label in linked {
        assert_eq!(label.series, Some(0));
        assert_eq!(label.role, ChartSourceRole::DataLabel);
    }
}
