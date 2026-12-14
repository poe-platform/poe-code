use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{inspect_chart, set_chart_title},
};
const LIMIT: usize = 16 * 1024 * 1024;

#[test]
fn original_excel_pivot_source_is_available_without_becoming_a_cell_formula() {
    // Formulon e49de9e5 (Apache-2.0), original chart_formats.xlsx.
    let parts =
        parse_zip_archive(include_bytes!("../fixtures/formulon-pivot-chart-formats.xlsx")).unwrap();
    let source = std::str::from_utf8(
        &parts
            .iter()
            .find(|p| p.name == "xl/charts/chart1.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let info = inspect_chart(source, &mut LIMIT.clone()).unwrap();
    assert_eq!(
        info.pivot_source.as_deref(),
        Some("[chart_formats.xlsx]Sheet2!PivotTable1")
    );
    assert!(
        !info
            .sources
            .iter()
            .any(|s| s.formula.contains("PivotTable1"))
    );
    let changed = set_chart_title(source, Some("Current totals"), &mut LIMIT.clone()).unwrap();
    assert_eq!(
        inspect_chart(&changed, &mut LIMIT.clone())
            .unwrap()
            .pivot_source,
        info.pivot_source
    );
}

#[test]
fn pivot_source_respects_xml_namespaces_and_is_root_metadata() {
    for (metadata, expected) in [
        (
            "<pivotSource><name>[Sales.xlsx]Sales &amp; costs!Summary</name></pivotSource>",
            Some("[Sales.xlsx]Sales & costs!Summary"),
        ),
        (
            "<other:pivotSource xmlns:other=\"urn:other\"><other:name>Other!Summary</other:name></other:pivotSource>",
            None,
        ),
        (
            "<extLst><pivotSource><name>Other!Summary</name></pivotSource></extLst>",
            None,
        ),
        ("", None),
    ] {
        let source = format!(
            r#"<chartSpace xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart">{metadata}<chart><plotArea/></chart></chartSpace>"#
        );
        assert_eq!(
            inspect_chart(&source, &mut LIMIT.clone())
                .unwrap()
                .pivot_source
                .as_deref(),
            expected
        );
    }
}
