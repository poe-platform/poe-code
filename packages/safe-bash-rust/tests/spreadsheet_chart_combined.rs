use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn original_xlsxwriter_combined_charts_render_all_series_and_keep_the_workbook() {
    // Original XlsxWriter comparison fixtures; BSD-2-Clause, LICENSE.XlsxWriter.
    for (source, count) in [
        (
            include_bytes!("fixtures/charts/chart_combined01.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined02.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined03.xlsx").as_slice(),
            3,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined04.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined05.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined06.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined07.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined08.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined09.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined10.xlsx").as_slice(),
            2,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined11.xlsx").as_slice(),
            2,
        ),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let before = book.to_json();
        let charts = book
            .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
            .unwrap();
        assert_eq!(charts.len(), 1);
        let svg = charts[0].svg.as_ref().unwrap();
        assert_eq!(svg.matches("data-series=").count(), count, "{svg}");
        assert!(!svg.contains("NaN"), "{svg}");
        assert!(!svg.contains("Infinity"), "{svg}");
        assert_eq!(book.to_json(), before);
    }
}

fn view(book: &Spreadsheet) -> String {
    book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap()
        .remove(0)
        .svg
        .unwrap()
}
fn series(svg: &str, index: usize) -> &str {
    svg.split_once(&format!("<g data-series=\"{index}\""))
        .unwrap()
        .1
        .split_once("</g>")
        .unwrap()
        .0
}
fn height(svg: &str) -> f64 {
    series(svg, 0)
        .split_once("height=\"")
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0
        .parse()
        .unwrap()
}

#[test]
fn shared_axes_include_every_group_and_secondary_axes_scale_independently() {
    for (source, secondary) in [
        (
            include_bytes!("fixtures/charts/chart_combined02.xlsx").as_slice(),
            false,
        ),
        (
            include_bytes!("fixtures/charts/chart_combined04.xlsx").as_slice(),
            true,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let before = view(&book);
        assert!(before.contains("data-series=\"1\""));
        book.edit(&[(0, 0, 1, "250")], LIMIT).unwrap();
        let after = view(&book);
        assert!(after.contains("Series 2: 250"), "{after}");
        if secondary {
            assert_eq!(
                series(&before, 0),
                series(&after, 0),
                "secondary data must not rescale primary columns"
            );
        } else {
            assert!(
                height(&after) < height(&before) / 5.,
                "both plots must use the larger shared domain"
            );
        }
        let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(view(&reopened), after);
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(view(&excel), after);
    }
}

#[test]
fn mixed_groups_keep_unique_series_colors_and_secondary_axis_labels() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_combined04.xlsx"),
        LIMIT,
    )
    .unwrap();
    let svg = view(&book);
    assert!(series(&svg, 0).contains("#4F81BD"), "{svg}");
    assert!(series(&svg, 1).contains("#C0504D"), "{svg}");
    // Both independently sized axes remain visible, with the secondary one on
    // the right. Its ticks must not overwrite the primary scale's labels.
    assert!(
        svg.contains("text-anchor=\"start\" fill=\"var(--chart-ink)\">25</text>"),
        "{svg}"
    );
    assert!(
        svg.contains("text-anchor=\"end\" fill=\"var(--chart-ink)\">7</text>"),
        "{svg}"
    );
}

#[test]
fn combined_axis_labels_keep_their_authored_number_formats() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_combined04.xlsx"),
        LIMIT,
    )
    .unwrap();
    let source = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap();
    *source = source.replace("formatCode=\"General\"", "formatCode=\"0.00&quot;%&quot;\"");
    // An authored literal percent sign must not turn 25 into 2500.
    let svg = view(&book);
    assert!(svg.contains(">25.00%</text>"), "{svg}");
    assert!(!svg.contains(">2500%</text>"), "{svg}");
}

#[test]
fn shared_category_axis_can_take_labels_from_another_plot() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_combined02.xlsx"),
        LIMIT,
    )
    .unwrap();
    let source = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap();
    let (before, line) = source.split_once("<c:lineChart>").unwrap();
    *source = format!("{before}<c:lineChart>{}", line.replacen("<c:val>", "<c:cat><c:strLit><c:ptCount val=\"5\"/><c:pt idx=\"0\"><c:v>January</c:v></c:pt></c:strLit></c:cat><c:val>", 1));
    assert!(view(&book).contains(">January</text>"));
}
