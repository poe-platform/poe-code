// Original XlsxWriter combined-chart fixtures, revision
// 238e935a6980b648f7d7d09832f52e6b0565c2e8; see LICENSE.XlsxWriter.
use safe_bash_rust::commands::spreadsheet::{
    ChartKind, Spreadsheet, inspect_chart, set_chart_plot_axis, set_chart_plot_kind,
};
const LIMIT: usize = 64 * 1024 * 1024;
const SHARED: &[u8] = include_bytes!("../fixtures/charts/chart_combined02.xlsx");
const SECONDARY: &[u8] = include_bytes!("../fixtures/charts/chart_combined04.xlsx");
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn apply(book: &mut Spreadsheet, plot: usize, secondary: bool) {
    let changed = set_chart_plot_axis(source(book), plot, secondary, &mut { LIMIT }).unwrap();
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = changed;
}
fn view(book: &Spreadsheet) -> String {
    book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()
        .remove(0)
        .svg
        .unwrap()
}
fn axes(book: &Spreadsheet) -> Vec<Option<bool>> {
    inspect_chart(source(book), &mut { LIMIT })
        .unwrap()
        .plots
        .iter()
        .map(|p| p.secondary_axis)
        .collect()
}

#[test]
fn moving_a_shared_plot_to_secondary_matches_the_original_upstream_chart() {
    let mut shared = Spreadsheet::import_xlsx(SHARED, LIMIT).unwrap();
    let secondary = Spreadsheet::import_xlsx(SECONDARY, LIMIT).unwrap();
    let original = view(&shared);
    let before = inspect_chart(source(&shared), &mut { LIMIT }).unwrap();
    assert_eq!(axes(&shared), vec![Some(false), Some(false)]);
    assert_eq!(axes(&secondary), vec![Some(false), Some(true)]);
    assert_eq!(
        set_chart_plot_axis(source(&shared), 1, false, &mut { LIMIT }).unwrap(),
        source(&shared)
    );
    apply(&mut shared, 1, true);
    assert_eq!(axes(&shared), vec![Some(false), Some(true)]);
    // The newly allocated axis ID differs from XlsxWriter's ID; its rendered
    // geometry, paint and every other SVG attribute must still match exactly.
    let secondary_view = view(&secondary)
        .replace(r#"data-axis-line="60010002""#, r#"data-axis-line="2""#);
    assert_eq!(view(&shared), secondary_view);
    let after = inspect_chart(source(&shared), &mut { LIMIT }).unwrap();
    assert_eq!(before.sources, after.sources);
    assert_eq!(before.series_colors, after.series_colors);
    assert_eq!(before.series_labels, after.series_labels);
    let reopened = Spreadsheet::from_json(&shared.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&shared.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(axes(&excel), axes(&shared));
    assert_eq!(view(&reopened), view(&shared));
    assert_eq!(view(&excel), view(&shared));
    apply(&mut shared, 1, false);
    assert_eq!(view(&shared), original);
    assert_eq!(axes(&shared), vec![Some(false), Some(false)]);
    apply(&mut shared, 1, true);
    assert_eq!(view(&shared), secondary_view);
}

#[test]
fn existing_axis_styles_survive_moves_even_when_every_plot_moves_to_one_axis() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_combined09.xlsx"),
        LIMIT,
    )
    .unwrap();
    let original = source(&book).to_owned();
    let before = view(&book);
    apply(&mut book, 0, true);
    assert_eq!(axes(&book), vec![Some(true), Some(true)]);
    // Axis definitions (including the original font overrides) are untouched.
    assert_eq!(
        source(&book).split_once("<c:catAx>").unwrap().1,
        original.split_once("<c:catAx>").unwrap().1
    );
    apply(&mut book, 0, false);
    assert_eq!(view(&book), before);
    apply(&mut book, 1, false);
    assert_eq!(axes(&book), vec![Some(false), Some(false)]);
    apply(&mut book, 1, true);
    assert_eq!(view(&book), before);
}

#[test]
fn incompatible_axes_circular_plots_and_invalid_references_fail_without_mutation() {
    for bytes in [
        include_bytes!("../fixtures/charts/chart_combined05.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_combined08.xlsx").as_slice(),
    ] {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let before = book.to_json();
        assert!(set_chart_plot_axis(source(&book), 1, false, &mut { LIMIT }).is_err());
        assert_eq!(book.to_json(), before);
    }
    let pie = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_combined10.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(axes(&pie), vec![None, None]);
    assert!(set_chart_plot_axis(source(&pie), 0, true, &mut { LIMIT }).is_err());
    let book = Spreadsheet::import_xlsx(SHARED, LIMIT).unwrap();
    assert!(set_chart_plot_axis(source(&book), 8, true, &mut { LIMIT }).is_err());
    assert!(set_chart_plot_axis(source(&book), 1, true, &mut 128).is_err());
    let broken = source(&book).replace("<c:crossAx val=\"50010001\"/>", "<c:crossAx val=\"99\"/>");
    assert!(set_chart_plot_axis(&broken, 1, true, &mut { LIMIT }).is_err());
}

#[test]
fn an_unused_pair_adapts_when_its_plot_type_changes() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_column01.xlsx"), LIMIT)
            .unwrap();
    apply(&mut book, 0, true);
    apply(&mut book, 0, false);
    let bar = set_chart_plot_kind(source(&book), 0, ChartKind::Bar, &mut { LIMIT }).unwrap();
    *book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = bar;
    apply(&mut book, 0, true);
    assert_eq!(axes(&book), vec![Some(true)]);
    let rendered = view(&book);
    assert!(!rendered.contains("NaN"));
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(view(&excel), rendered);
    apply(&mut book, 0, false);
    assert_eq!(axes(&book), vec![Some(false)]);
}

#[test]
fn numeric_plots_can_create_and_reuse_a_secondary_numeric_pair() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_scatter01.xlsx"),
        LIMIT,
    )
    .unwrap();
    let before = view(&book);
    apply(&mut book, 0, true);
    assert_eq!(axes(&book), vec![Some(true)]);
    assert_eq!(source(&book).matches("<c:valAx").count(), 4);
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(view(&excel), view(&book));
    apply(&mut book, 0, false);
    assert_eq!(view(&book), before);
}
