use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
const LIMIT: usize = 64 * 1024 * 1024;
const IMAGE: &[u8] = include_bytes!("fixtures/drawings/image01.xlsx");

#[test]
fn original_xlsxwriter_drawings_survive_json_and_edited_exports() {
    for source in [
        IMAGE,
        include_bytes!("fixtures/drawings/textbox01.xlsx"),
        include_bytes!("fixtures/drawings/image02.xlsx"),
        include_bytes!("fixtures/drawings/image03.xlsx"),
        include_bytes!("fixtures/drawings/image04.xlsx"),
        include_bytes!("fixtures/drawings/image05.xlsx"),
        include_bytes!("fixtures/drawings/image06.xlsx"),
        include_bytes!("fixtures/drawings/image10.xlsx"),
        include_bytes!("fixtures/drawings/image15.xlsx"),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
        let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 30, 8, "Edited value")], LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        let original = parse_zip_archive(source).unwrap();
        let exported = parse_zip_archive(&output).unwrap();
        for part in original.iter().filter(|p| {
            (p.name.starts_with("xl/media/") || p.name.starts_with("xl/theme/"))
                || p.name.starts_with("xl/drawings/") && p.name.ends_with(".xml")
        }) {
            assert!(
                exported.iter().any(|p| p.content == part.content),
                "lost {}",
                part.name
            );
        }
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(reopened.input(0, 30, 8), "Edited value");
        assert_eq!(reopened.export_xlsx(LIMIT).unwrap(), output);
    }
}

fn drawing(bytes: &[u8]) -> String {
    parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .find_map(|part| {
            let source = String::from_utf8(part.content).ok()?;
            source.contains("<xdr:wsDr ").then_some(source)
        })
        .unwrap()
}

#[test]
fn image_anchors_follow_rows_and_columns_without_changing_distant_drawings() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    let original = drawing(IMAGE);
    book.edit_axis(0, false, 100, 1, LIMIT).unwrap();
    assert_eq!(drawing(&book.export_xlsx(LIMIT).unwrap()), original);
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    let moved = drawing(&book.export_xlsx(LIMIT).unwrap());
    assert!(moved.contains("<xdr:row>10</xdr:row>"), "{moved}");
    assert!(moved.contains("<xdr:col>5</xdr:col>"), "{moved}");
    book.edit_axis(0, false, 0, -2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, -1, LIMIT).unwrap();
    let restored = drawing(&book.export_xlsx(LIMIT).unwrap());
    assert!(restored.contains("<xdr:row>8</xdr:row>"), "{restored}");
    assert!(restored.contains("<xdr:col>4</xdr:col>"), "{restored}");
}

#[test]
fn removing_an_image_sheet_removes_its_owned_assets() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    book.add_sheet("Keep").unwrap();
    book.delete_sheet(0, LIMIT).unwrap();
    assert!(
        !parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
            .unwrap()
            .iter()
            .any(|p| p.name.contains("/drawings/") || p.name.contains("/media/"))
    );
}

#[test]
fn mixed_image_charts_refresh_values_and_rewrite_formula_references() {
    const MIXED: &[u8] = include_bytes!("fixtures/drawings/image06.xlsx");
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    book.rename_sheet(0, "Renamed", LIMIT).unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    let chart = parts
        .iter()
        .find_map(|p| {
            let source = std::str::from_utf8(&p.content).ok()?;
            source.contains("<c:chartSpace ").then_some(source)
        })
        .unwrap();
    assert!(chart.contains("Renamed!$A$2:$A$6"), "{chart}");
    assert!(chart.contains("<c:v>42</c:v>"), "{chart}");
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(reopened.input(0, 1, 0), "42");
}

#[test]
fn missing_image_dependency_and_invalid_saved_graph_are_rejected() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut parts = parse_zip_archive(IMAGE).unwrap();
    parts.retain(|p| !p.name.starts_with("xl/media/"));
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    let book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    let source = mcp_protocol_rust::json::stringify(&book.to_json());
    let broken = source.replace("xl/media/image1.png", "xl/media/missing.png");
    assert_ne!(source, broken);
    let document = mcp_protocol_rust::json::parse(broken.as_bytes(), Default::default()).unwrap();
    assert!(Spreadsheet::from_json(&document, LIMIT).is_err());
}

#[test]
fn resizing_image_rows_keeps_fixed_size_and_failure_is_atomic() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    book.resize_axis(0, false, 8, 1, Some(40.), LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let xml = drawing(&output);
    assert!(xml.contains("<xdr:rowOff>304800</xdr:rowOff>"), "{xml}");
    assert!(!xml.contains("<xdr:row>9</xdr:row>"), "{xml}");
    let before = book.to_json();
    assert!(book.resize_axis(0, false, 8, 1, Some(80.), 1024).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn image_anchor_modes_and_coordinates_are_validated() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    for (before, after) in [
        ("<xdr:row>8</xdr:row>", "<xdr:row>1048576</xdr:row>"),
        ("editAs=\"oneCell\"", "editAs=\"invalid\""),
        ("<xdr:col>4</xdr:col>", "<xdr:col>-1</xdr:col>"),
    ] {
        let mut parts = parse_zip_archive(IMAGE).unwrap();
        let part = parts.iter_mut().find(|p| p.name == "xl/drawings/drawing1.xml").unwrap();
        let source = String::from_utf8(part.content.clone()).unwrap();
        assert!(source.contains(before));
        part.content = source.replace(before, after).into_bytes();
        assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    }
}
