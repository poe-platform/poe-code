use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
const BAR: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");

#[test]
fn original_xlsxwriter_charts_render_live_data_without_mutating_the_workbook() {
    for (source, kind, series) in [
        (BAR, "bar", 2),
        (
            include_bytes!("../fixtures/charts/chart_area01.xlsx").as_slice(),
            "area",
            2,
        ),
        (
            include_bytes!("../fixtures/charts/chart_doughnut01.xlsx").as_slice(),
            "doughnut",
            1,
        ),
        (
            include_bytes!("../fixtures/charts/chart_scatter01.xlsx").as_slice(),
            "scatter",
            2,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column02.xlsx").as_slice(),
            "column",
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column03.xlsx").as_slice(),
            "column",
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_column01.xlsx").as_slice(),
            "column",
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_line01.xlsx").as_slice(),
            "line",
            3,
        ),
        (
            include_bytes!("../fixtures/charts/chart_pie01.xlsx").as_slice(),
            "pie",
            1,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        book.edit(&[(0, 0, 1, "42")], LIMIT).unwrap();
        let before = book.to_json();
        let charts = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap();
        assert_eq!(charts.len(), 1);
        let view = &charts[0];
        assert_eq!(view.bounds, [256., 160., 480., 288.]);
        let svg = view.svg.as_ref().unwrap();
        assert!(svg.contains(&format!("data-chart=\"{kind}\"")), "{svg}");
        assert_eq!(svg.matches("data-series=").count(), series);
        assert!(svg.contains("42"), "live data missing: {svg}");
        assert!(!svg.contains("NaN") || svg.contains("<title>NaN"));
        assert!(!svg.contains("Infinity"));
        assert_eq!(book.to_json(), before);
        assert!(
            book.render_charts(0, [2000., 2000., 100., 100.], LIMIT)
                .unwrap()
                .is_empty()
        );
    }
}

#[test]
fn chart_render_limits_and_unavailable_views_are_explicit() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    assert!(book.render_charts(0, [0., 0., 2000., 2000.], 1).is_err());
    assert!(
        book.render_charts(9, [0., 0., 2000., 2000.], LIMIT)
            .is_err()
    );
    assert!(
        book.render_charts(0, [0., 0., f64::INFINITY, 1.], LIMIT)
            .is_err()
    );
    let drawing = book.options.drawings.get_mut(&0).unwrap();
    for source in drawing.charts.values_mut() {
        *source = source.replace("c:barChart", "c:surfaceChart");
    }
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    assert!(charts[0].svg.as_ref().unwrap_err().contains("surfaceChart"));
}

#[test]
fn invalid_chart_scales_and_hostile_labels_cannot_break_rendering() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let source = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .get_mut("rId1")
        .unwrap();
    *source = source.replace("<c:chart>", "<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>&lt;script&gt; &amp; sales</a:t></a:r></a:p></c:rich></c:tx></c:title>");
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    let svg = charts[0].svg.as_ref().unwrap();
    assert!(svg.contains("&lt;script&gt; &amp; sales"));
    assert!(!svg.contains("<script>"));
    let source = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .get_mut("rId1")
        .unwrap();
    *source = source.replace(
        "<c:scaling>",
        "<c:scaling><c:min val=\"100\"/><c:max val=\"1\"/>",
    );
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    assert!(charts[0].svg.as_ref().unwrap_err().contains("axis bounds"));
}

#[test]
fn scatter_axes_show_numeric_labels_and_honor_authored_x_bounds() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_scatter01.xlsx"),
        LIMIT,
    )
    .unwrap();
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    let svg = charts[0].svg.as_ref().unwrap();
    let has_label = |svg: &str, right: bool, value: &str| {
        use office_package_rust::xml::{self, Node};
        let doc = xml::parse(svg, None, None).unwrap();
        let Node::Element(root) = &doc.nodes[0] else {
            panic!()
        };
        let mut plot = root;
        for tag in ["defs", "clipPath", "rect"] {
            plot = plot
                .children
                .iter()
                .find_map(|node| match node {
                    Node::Element(element) if element.tag == tag => Some(element),
                    _ => None,
                })
                .unwrap();
        }
        let coordinate = |name| {
            plot.attrs
                .iter()
                .find(|(key, _)| key == name)
                .unwrap()
                .1
                .parse::<f64>()
                .unwrap()
        };
        let x = format!(
            "{:.3}",
            coordinate("x") + if right { coordinate("width") } else { 0. }
        );
        root.children.iter().any(|n| {
            matches!(n, Node::Element(e) if e.tag == "text"
            && [("x", x.as_str()), ("y", "267.000"), ("text-anchor", "middle")].iter()
                .all(|(key, value)| e.attrs.iter().any(|(k, v)| k == key && v == value))
            && e.children.iter().any(|n| matches!(n, Node::Text(s, _) if s == value)))
        })
    };
    // XlsxWriter's points run from 1 to 5. GOffice leaves space at both ends.
    assert!(has_label(svg, false, "0"), "{svg}");
    assert!(has_label(svg, true, "6"), "{svg}");
    let source = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .get_mut("rId1")
        .unwrap();
    *source = source.replacen("<c:scaling><c:orientation val=\"minMax\"/></c:scaling>", "<c:scaling><c:orientation val=\"maxMin\"/><c:min val=\"0\"/><c:max val=\"10\"/></c:scaling>", 1);
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    let svg = charts[0].svg.as_ref().unwrap();
    assert!(has_label(svg, true, "0"), "{svg}");
    assert!(has_label(svg, false, "10"), "{svg}");
}

#[test]
fn chart_anchors_follow_filtered_and_manually_hidden_rows_without_double_counting() {
    use safe_bash_rust::commands::spreadsheet::{Filter, FilterField};
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.sheets[0].rows.entry(2).or_default().hidden = true;
    book.sheets[0].filter = Some(Filter {
        column_visibility: true,
        area: [0, 0, 4, 2],
        show_buttons: true,
        fields: Some(
            [(
                0,
                FilterField {
                    color: None,
                    dynamic: None,
                    date_groups: vec![],
                    top: None,
                    hidden_rows: Some(vec![1, 2]),
                    custom: false,
                    conditions: vec![],
                    conjunction: false,
                },
            )]
            .into(),
        ),
    });
    assert_eq!(book.filtered_rows(0, LIMIT).unwrap(), [1, 2].into());
    let before = book.to_json();
    let charts = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    assert_eq!(charts[0].bounds, [256., 120., 480., 288.]);
    assert_eq!(book.to_json(), before);
}
