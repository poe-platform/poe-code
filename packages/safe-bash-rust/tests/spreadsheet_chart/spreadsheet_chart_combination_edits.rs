// Original XlsxWriter combined chart fixtures, revision
// 238e935a6980b648f7d7d09832f52e6b0565c2e8; BSD-2-Clause, LICENSE.XlsxWriter.
use safe_bash_rust::commands::spreadsheet::{
    ChartColor, ChartLabelEdit, ChartLabelProperty as P, Spreadsheet, inspect_chart,
    set_chart_labels, set_chart_series_colors,
};
const LIMIT: usize = 64 * 1024 * 1024;
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn fragment<'a>(source: &'a str, tag: &str) -> &'a str {
    let start = source.find(&format!("<c:{tag}>")).unwrap();
    let end = source[start..].find(&format!("</c:{tag}>")).unwrap() + tag.len() + 5;
    &source[start..start + end]
}

#[test]
fn colors_target_global_series_ordinals_and_preserve_the_other_plot_and_axes() {
    for bytes in [
        include_bytes!("../fixtures/charts/chart_combined02.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_combined04.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_combined10.xlsx").as_slice(),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let original = source(&book).to_owned();
        let info = inspect_chart(&original, &mut { LIMIT }).unwrap();
        assert_eq!(info.series_colors.len(), 2);
        let changed =
            set_chart_series_colors(&original, &[(1, Some("#aB34ef"))], &mut { LIMIT }).unwrap();
        let after = inspect_chart(&changed, &mut { LIMIT }).unwrap();
        assert_eq!(after.series_colors[0], info.series_colors[0]);
        assert_eq!(after.series_colors[1], ChartColor::Rgb("#AB34EF".into()));
        assert_eq!(after.sources, info.sources);
        let first = if original.contains("<c:barChart>") {
            "barChart"
        } else {
            "doughnutChart"
        };
        assert_eq!(fragment(&original, first), fragment(&changed, first));
        assert_eq!(
            set_chart_series_colors(&changed, &[(1, Some("#AB34EF"))], &mut { LIMIT }).unwrap(),
            changed
        );
        *book
            .options
            .drawings
            .get_mut(&0)
            .unwrap()
            .charts
            .values_mut()
            .next()
            .unwrap() = changed;
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            inspect_chart(source(&excel), &mut { LIMIT })
                .unwrap()
                .series_colors,
            after.series_colors
        );
        let reset = set_chart_series_colors(source(&excel), &[(1, None)], &mut { LIMIT }).unwrap();
        assert_eq!(
            inspect_chart(&reset, &mut { LIMIT }).unwrap().series_colors[1],
            ChartColor::Automatic
        );
        assert!(set_chart_series_colors(&original, &[(2, None)], &mut { LIMIT }).is_err());
    }
}

#[test]
fn labels_keep_plot_specific_validation_inheritance_and_point_overrides() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_combined04.xlsx"),
        LIMIT,
    )
    .unwrap();
    let original = source(&book).to_owned();
    let info = inspect_chart(&original, &mut { LIMIT }).unwrap();
    assert_eq!(info.series_labels.len(), 2);
    let edits = [
        ChartLabelEdit {
            series: 0,
            point: None,
            properties: vec![P::Value(true), P::Position(Some("inBase".into()))],
        },
        ChartLabelEdit {
            series: 1,
            point: None,
            properties: vec![
                P::Value(true),
                P::Position(Some("t".into())),
                P::NumberFormat(Some("0.00".into())),
            ],
        },
        ChartLabelEdit {
            series: 1,
            point: Some(0),
            properties: vec![P::Hidden(true)],
        },
    ];
    let changed = set_chart_labels(&original, &edits, &mut { LIMIT }).unwrap();
    let after = inspect_chart(&changed, &mut { LIMIT }).unwrap();
    assert_eq!(after.sources, info.sources);
    assert_eq!(
        after.series_labels[0].defaults.position.as_deref(),
        Some("inBase")
    );
    assert_eq!(
        after.series_labels[1].defaults.position.as_deref(),
        Some("t")
    );
    assert_eq!(
        after.series_labels[1].defaults.number_format.as_deref(),
        Some("0.00")
    );
    assert!(after.series_labels[1].points[0].1.hidden);
    assert_eq!(
        set_chart_labels(&changed, &edits, &mut { LIMIT }).unwrap(),
        changed
    );
    let invalid = [ChartLabelEdit {
        series: 1,
        point: None,
        properties: vec![P::Position(Some("inBase".into()))],
    }];
    assert!(set_chart_labels(&changed, &invalid, &mut { LIMIT }).is_err());
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = changed;
    let svg = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()[0]
        .svg
        .clone()
        .unwrap();
    assert!(svg.contains("data-label="));
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        inspect_chart(source(&excel), &mut { LIMIT })
            .unwrap()
            .series_labels,
        after.series_labels
    );
}
