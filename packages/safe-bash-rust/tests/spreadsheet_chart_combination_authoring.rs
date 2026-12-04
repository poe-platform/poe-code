// Series and axis cases from XlsxWriter test_chart_combined02/04/05/06.py,
// revision 238e935a6980b648f7d7d09832f52e6b0565c2e8; BSD-2-Clause.
// See src/commands/spreadsheet/LICENSE.XlsxWriter.
use safe_bash_rust::commands::spreadsheet::{ChartKind, ChartPlot, ChartSeries, Spreadsheet};
#[path = "support/chart_svg.rs"]
mod chart_svg;
const LIMIT: usize = 64 * 1024 * 1024;

fn plot(kind: ChartKind, column: char, secondary_axis: bool) -> ChartPlot {
    ChartPlot {
        kind,
        secondary_axis,
        series: vec![ChartSeries {
            name: None,
            categories: None,
            values: format!("Sheet1!${column}$1:${column}$5"),
        }],
    }
}

#[test]
fn authored_combinations_match_upstream_live_plots_and_excel_roundtrips() {
    for (bytes, kinds, secondary) in [
        (
            include_bytes!("fixtures/charts/chart_combined02.xlsx").as_slice(),
            [ChartKind::Column, ChartKind::Line],
            false,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined04.xlsx").as_slice(),
            [ChartKind::Column, ChartKind::Line],
            true,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined05.xlsx").as_slice(),
            [ChartKind::Bar, ChartKind::Line],
            true,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined06.xlsx").as_slice(),
            [ChartKind::Area, ChartKind::Column],
            false,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let before = book.to_json();
        let original = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()
            .remove(0)
            .svg
            .unwrap();
        let anchor = book.options.drawings[&0]
            .anchors(&book.sheets[0], &mut { LIMIT })
            .unwrap()
            .remove(0);
        let plots = [plot(kinds[0], 'A', false), plot(kinds[1], 'B', secondary)];
        let drawing = book
            .create_combination_chart(0, None, &plots, anchor, LIMIT)
            .unwrap();
        assert_eq!(book.to_json(), before, "authoring is read-only");
        let xml = &drawing.charts["rId1"];
        for i in 0..2 {
            assert_eq!(xml.matches(&format!("<c:idx val=\"{i}\"")).count(), 1);
        }
        book.options.drawings.insert(0, drawing);
        let view = |book: &Spreadsheet| {
            book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap()
                .remove(0)
                .svg
                .unwrap()
        };
        assert_eq!(chart_svg::axis_ids(&view(&book)), chart_svg::axis_ids(&original), "{kinds:?}, secondary={secondary}");
        book.edit(&[(0, 0, 1, "250")], LIMIT).unwrap();
        let edited = view(&book);
        assert!(edited.contains("Series 2: 250"));
        let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(view(&reopened), edited);
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(view(&excel), edited);
    }
}

#[test]
fn combination_validation_is_bounded_and_never_changes_the_workbook() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_combined04.xlsx"),
        LIMIT,
    )
    .unwrap();
    let before = book.to_json();
    let anchor = book.options.drawings[&0]
        .anchors(&book.sheets[0], &mut { LIMIT })
        .unwrap()
        .remove(0);
    let invalid = [
        vec![],
        vec![plot(ChartKind::Line, 'A', true)],
        vec![
            plot(ChartKind::Column, 'A', false),
            plot(ChartKind::Bar, 'B', false),
        ],
        vec![
            plot(ChartKind::Column, 'A', false),
            plot(ChartKind::Pie, 'B', true),
        ],
    ];
    for plots in invalid {
        assert!(
            book.create_combination_chart(0, None, &plots, anchor.clone(), LIMIT)
                .is_err()
        );
    }
    let plots = [
        plot(ChartKind::Column, 'A', false),
        plot(ChartKind::Line, 'B', true),
    ];
    assert!(
        book.create_combination_chart(0, None, &plots, anchor, 256)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn multiple_series_scatter_and_reused_secondary_axes_keep_unique_identities() {
    for (bytes, secondary) in [
        (
            include_bytes!("fixtures/charts/chart_combined07.xlsx").as_slice(),
            false,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined08.xlsx").as_slice(),
            true,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let anchor = book.options.drawings[&0]
            .anchors(&book.sheets[0], &mut { LIMIT })
            .unwrap()
            .remove(0);
        let mut plots = [
            plot(ChartKind::Column, 'B', false),
            plot(ChartKind::Scatter, 'C', secondary),
        ];
        for plot in &mut plots {
            plot.series[0].categories = Some("Sheet1!$A$1:$A$5".into());
        }
        let drawing = book
            .create_combination_chart(0, Some("<Mixed & live>"), &plots, anchor.clone(), LIMIT)
            .unwrap();
        book.options.drawings.insert(0, drawing);
        let svg = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()
            .remove(0)
            .svg
            .unwrap();
        assert_eq!(svg.matches("data-series=").count(), 2);
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            reopened
                .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                .unwrap()[0]
                .svg
                .as_ref(),
            Ok(&svg)
        );
        plots[1].series[0].categories = None;
        assert!(
            book.create_combination_chart(0, None, &plots, anchor, LIMIT)
                .err()
                .unwrap()
                .contains("X reference")
        );
    }
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_combined03.xlsx"),
        LIMIT,
    )
    .unwrap();
    let anchor = book.options.drawings[&0]
        .anchors(&book.sheets[0], &mut { LIMIT })
        .unwrap()
        .remove(0);
    let mut columns = plot(ChartKind::Column, 'A', false);
    columns
        .series
        .extend(plot(ChartKind::Column, 'B', false).series);
    let original = book
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()[0]
        .svg
        .clone();
    let drawing = book
        .create_combination_chart(
            0,
            None,
            &[columns, plot(ChartKind::Line, 'C', false)],
            anchor.clone(),
            LIMIT,
        )
        .unwrap();
    book.options.drawings.insert(0, drawing);
    assert_eq!(
        book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()[0]
            .svg.as_ref().map(|svg|chart_svg::axis_ids(svg)),
        original.as_ref().map(|svg|chart_svg::axis_ids(svg))
    );
    let plots = [
        plot(ChartKind::Column, 'A', false),
        plot(ChartKind::Line, 'B', true),
        plot(ChartKind::Area, 'C', true),
    ];
    let drawing = book
        .create_combination_chart(0, None, &plots, anchor, LIMIT)
        .unwrap();
    let xml = &drawing.charts["rId1"];
    assert_eq!(xml.matches("<c:catAx>").count(), 2);
    assert_eq!(xml.matches("<c:valAx>").count(), 2);
    for i in 0..3 {
        assert_eq!(xml.matches(&format!("<c:idx val=\"{i}\"")).count(), 1);
    }
    book.options.drawings.insert(0, drawing);
    assert_eq!(
        book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap()[0]
            .svg
            .as_ref()
            .unwrap()
            .matches("data-series=")
            .count(),
        3
    );
}
