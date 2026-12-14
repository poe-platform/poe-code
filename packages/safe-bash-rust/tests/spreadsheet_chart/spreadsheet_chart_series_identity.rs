// Original XlsxWriter column fixture, BSD-2-Clause; see fixtures/charts/README.md.
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn book() -> Spreadsheet {
    Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_column01.xlsx"), LIMIT).unwrap()
}
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn series(xml: &str) -> Vec<String> {
    xml.split("<c:ser>")
        .skip(1)
        .map(|part| format!("<c:ser>{}</c:ser>", part.split("</c:ser>").next().unwrap()))
        .collect()
}
fn paint(svg: &str, series: usize) -> &str {
    svg.split(&format!("data-series=\"{series}\""))
        .nth(1)
        .unwrap()
        .split("fill=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap()
}
fn legend(svg: &str) -> &str {
    svg.rsplit_once("</g>").unwrap().1
}

#[test]
fn authored_series_identity_preserves_colors_and_legend_when_plot_order_changes() {
    let b = book();
    let xml = source(&b);
    let groups = series(xml);
    assert_eq!(groups.len(), 3);
    let reordered = xml.replace(
        &groups.concat(),
        &[groups[0].as_str(), groups[2].as_str(), groups[1].as_str()].concat(),
    );
    assert_ne!(reordered, xml);
    let original = b.render_chart(0, xml, [480., 288.], LIMIT).unwrap();
    let changed = b.render_chart(0, &reordered, [480., 288.], LIMIT).unwrap();
    for (now, before) in [0, 2, 1].into_iter().enumerate() {
        assert_eq!(paint(&changed, now), paint(&original, before));
    }
    assert_eq!(legend(&changed), legend(&original));
}

#[test]
fn missing_invalid_and_large_authored_ids_have_bounded_fallbacks() {
    let b = book();
    let xml = source(&b);
    let original = b.render_chart(0, xml, [480., 288.], LIMIT).unwrap();
    for value in ["-1", "invalid", "4294967296"] {
        let changed = xml
            .replace("<c:idx val=\"1\"/>", &format!("<c:idx val=\"{value}\"/>"))
            .replace(
                "<c:order val=\"1\"/>",
                &format!("<c:order val=\"{value}\"/>"),
            );
        assert_ne!(changed, xml);
        assert_eq!(
            b.render_chart(0, &changed, [480., 288.], LIMIT).unwrap(),
            original
        );
    }
    let missing = xml
        .replace("<c:idx val=\"1\"/>", "")
        .replace("<c:order val=\"1\"/>", "");
    assert_eq!(
        b.render_chart(0, &missing, [480., 288.], LIMIT).unwrap(),
        original
    );
    let large = xml.replace("<c:idx val=\"1\"/>", "<c:idx val=\"4294967295\"/>");
    assert!(
        b.render_chart(0, &large, [480., 288.], LIMIT)
            .unwrap()
            .contains("Series 4294967296")
    );
}
#[test]
fn authored_legend_order_is_independent_of_series_identity() {
    let b = book();
    let xml = source(&b);
    let changed = xml.replace("<c:order val=\"0\"/>", "<c:order val=\"3\"/>");
    let svg = b.render_chart(0, &changed, [480., 288.], LIMIT).unwrap();
    let entries = legend(&svg);
    assert!(entries.find("Series 2").unwrap() < entries.find("Series 3").unwrap());
    assert!(entries.find("Series 3").unwrap() < entries.find("Series 1").unwrap());
}

#[test]
fn assigning_input_identities_after_grouping_keeps_sources_and_excel_roundtrips() {
    use safe_bash_rust::commands::spreadsheet::{inspect_chart, set_chart_series_identities};
    let mut b = book();
    let xml = source(&b).to_owned();
    let changed = set_chart_series_identities(&xml, &[1, 2, 0], &mut { LIMIT }).unwrap();
    let original = b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap();
    let svg = b.render_chart(0, &changed, [480., 288.], LIMIT).unwrap();
    assert_eq!(paint(&svg, 0), paint(&original, 2));
    assert_eq!(paint(&svg, 1), paint(&original, 0));
    assert_eq!(paint(&svg, 2), paint(&original, 1));
    assert_eq!(legend(&svg), legend(&original));
    assert_eq!(
        inspect_chart(&xml, &mut { LIMIT }).unwrap().sources,
        inspect_chart(&changed, &mut { LIMIT }).unwrap().sources
    );
    assert_eq!(
        set_chart_series_identities(&changed, &[1, 2, 0], &mut { LIMIT }).unwrap(),
        changed
    );
    *b.options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = changed;
    let saved = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        saved
            .render_chart(0, source(&saved), [480., 288.], LIMIT)
            .unwrap(),
        svg
    );
    for invalid in [vec![], vec![0, 1], vec![0, 1, 1], vec![0, 1, 3]] {
        assert!(set_chart_series_identities(&xml, &invalid, &mut { LIMIT }).is_err());
    }
    assert!(set_chart_series_identities(&xml, &[1, 2, 0], &mut 1).is_err());
}
