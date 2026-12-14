use safe_bash_rust::commands::spreadsheet::{
    ChartKind, Spreadsheet, inspect_chart, set_chart_kind, set_chart_plot_kind,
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
fn changing_one_combined_plot_preserves_other_plots_shared_axes_and_sources() {
    // Original XlsxWriter combined02/04 fixtures (BSD-2-Clause), revision
    // 238e935a6980b648f7d7d09832f52e6b0565c2e8. See LICENSE.XlsxWriter.
    for bytes in [
        include_bytes!("../fixtures/charts/chart_combined02.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_combined04.xlsx").as_slice(),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let original = source(&book).to_owned();
        let before = inspect_chart(&original, &mut { LIMIT }).unwrap();
        assert_eq!(before.plots.len(), 2);
        assert_eq!(before.plots[0].kind, Some(ChartKind::Column));
        assert_eq!(before.plots[1].kind, Some(ChartKind::Line));
        assert_eq!(before.plots[1].series, 1);
        assert_eq!(
            set_chart_plot_kind(&original, 1, ChartKind::Line, &mut { LIMIT }).unwrap(),
            original
        );
        let changed = set_chart_plot_kind(&original, 1, ChartKind::Area, &mut { LIMIT }).unwrap();
        assert_eq!(
            fragment(&changed, "barChart"),
            fragment(&original, "barChart")
        );
        assert_eq!(fragment(&changed, "catAx"), fragment(&original, "catAx"));
        assert_eq!(fragment(&changed, "valAx"), fragment(&original, "valAx"));
        let after = inspect_chart(&changed, &mut { LIMIT }).unwrap();
        assert_eq!(after.plots[1].kind, Some(ChartKind::Area));
        assert_eq!(after.sources, before.sources);
        assert!(set_chart_kind(&changed, ChartKind::Line, &mut { LIMIT }).is_err());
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
        assert_eq!(svg.matches("data-series=").count(), 2);
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            inspect_chart(source(&excel), &mut { LIMIT }).unwrap().plots,
            after.plots
        );
        assert_eq!(
            excel
                .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap()[0]
                .svg
                .as_ref()
                .unwrap(),
            &svg
        );
    }
}

#[test]
fn invalid_plot_changes_leave_chart_data_and_shared_axes_intact() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_combined03.xlsx"),
        LIMIT,
    )
    .unwrap();
    let original = source(&book);
    assert!(set_chart_plot_kind(original, 2, ChartKind::Line, &mut { LIMIT }).is_err());
    assert!(set_chart_plot_kind(original, 0, ChartKind::Pie, &mut { LIMIT }).is_err());
    assert!(set_chart_plot_kind(original, 0, ChartKind::Bar, &mut { LIMIT }).is_err());
    assert!(set_chart_plot_kind(original, 1, ChartKind::Area, &mut 128).is_err());
    assert_eq!(
        inspect_chart(original, &mut { LIMIT }).unwrap().plots[0].series,
        2
    );
}

#[test]
fn changing_circular_plots_allocates_unique_axes_and_retains_the_other_plot() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_combined10.xlsx"),
        LIMIT,
    )
    .unwrap();
    let original = source(&book).to_owned();
    let first = set_chart_plot_kind(&original, 0, ChartKind::Column, &mut { LIMIT }).unwrap();
    assert_eq!(
        fragment(&first, "pieChart"),
        fragment(&original, "pieChart")
    );
    let second = set_chart_plot_kind(&first, 1, ChartKind::Line, &mut { LIMIT }).unwrap();
    assert_eq!(fragment(&first, "barChart"), fragment(&second, "barChart"));
    assert_eq!(second.matches("<c:catAx").count(), 2);
    assert_eq!(second.matches("<c:valAx").count(), 2);
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = second;
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let plots = inspect_chart(source(&excel), &mut { LIMIT }).unwrap().plots;
    assert_eq!(plots[0].kind, Some(ChartKind::Column));
    assert_eq!(plots[1].kind, Some(ChartKind::Line));
    let svg = excel
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()[0]
        .svg
        .clone()
        .unwrap();
    assert_eq!(svg.matches("data-series=").count(), 2);
    assert!(!svg.contains("NaN"));
}
