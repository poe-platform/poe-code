use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
const INPUT: &[u8] = include_bytes!("../../xlsx-ast/src/fixtures/receipts-chartsheet.xlsx");

#[test]
fn chartsheets_retain_their_type_drawing_and_properties_after_worksheet_edits() {
    for with_drawing in [true, false] {
        let mut parts = parse_zip_archive(INPUT).unwrap();
        let sheet = parts
            .iter_mut()
            .find(|p| p.name == "xl/chartsheets/sheet1.xml")
            .unwrap();
        let xml = String::from_utf8(sheet.content.clone())
            .unwrap()
            .replace(
                "<sheetPr/>",
                "<sheetPr><tabColor rgb=\"FFFF0000\"/></sheetPr>",
            )
            .replace(
                "<pageMargins",
                "<sheetProtection content=\"1\"/><pageMargins",
            );
        sheet.content = if with_drawing {
            xml
        } else {
            xml.replace("<drawing r:id=\"rId1\"/>", "")
        }
        .into_bytes();
        let bytes = serialize_zip_archive(&parts);
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 0, 0, "Edited data")], LIMIT).unwrap();
        let chart = book
            .sheets
            .iter()
            .position(|s| s.name == "Management report")
            .unwrap();
        book.rename_sheet(chart, "Report", LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&output).unwrap();
        let sheets: Vec<_> = parts
            .iter()
            .filter(|p| {
                p.name.ends_with(".xml")
                    && String::from_utf8_lossy(&p.content).contains("<chartsheet ")
            })
            .collect();
        assert_eq!(sheets.len(), 1);
        let xml = String::from_utf8_lossy(&sheets[0].content);
        assert!(
            xml.contains("FFFF0000") && xml.contains("sheetProtection"),
            "{xml}"
        );
        assert_eq!(xml.contains("<drawing "), with_drawing);
        assert!(!xml.contains("sheetData"));
        for name in ["[Content_Types].xml", "xl/_rels/workbook.xml.rels"] {
            let part = parts.iter().find(|p| p.name == name).unwrap();
            assert!(String::from_utf8_lossy(&part.content).contains("chartsheet"));
        }
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(reopened.sheets[chart].name, "Report");
        assert_eq!(reopened.sheets[chart].drawing.is_some(), with_drawing);
        assert_eq!(reopened.display(0, 0, 0, LIMIT).unwrap(), "Edited data");
    }
}

#[test]
fn cell_edits_on_chartsheets_fail_atomically() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let chart = book
        .sheets
        .iter()
        .position(|s| s.name == "Management report")
        .unwrap();
    let before = book.to_json();
    let error = book
        .edit(
            &[
                (0, 0, 0, "must not apply"),
                (chart, 0, 0, "cannot save here"),
            ],
            LIMIT,
        )
        .unwrap_err();
    assert!(error.contains("chart sheet"), "{error}");
    assert_eq!(book.to_json(), before);
    let cell = book.sheets[0].cells.values().next().unwrap().to_json();
    let cell = book.cell_from_json(&cell).unwrap();
    book.sheets[chart].cells.insert((0, 0), cell);
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
    assert!(book.export_xlsx(LIMIT).is_err());
}

#[test]
fn unsupported_chart_relationships_and_wrong_tab_types_fail_before_import() {
    for (before, after) in [
        (
            "<sheetPr/>",
            "<sheetPr/><pageSetup r:id=\"missingPrinter\"/>",
        ),
        (
            "<sheetPr/>",
            "<sheetPr/><legacyDrawingHF r:id=\"missingImage\"/>",
        ),
        ("chartsheet", "worksheet"),
    ] {
        let mut parts = parse_zip_archive(INPUT).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/chartsheets/sheet1.xml")
            .unwrap();
        part.content = String::from_utf8(part.content.clone())
            .unwrap()
            .replace(before, after)
            .into_bytes();
        assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    }
}

#[test]
fn chart_tabs_do_not_accept_cell_layout_operations() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let chart = book
        .sheets
        .iter()
        .position(|s| s.name == "Management report")
        .unwrap();
    let before = book.to_json();
    assert!(
        book.replace_cells(vec![(chart, 0, 0, None)], LIMIT)
            .is_err()
    );
    assert!(book.set_frozen(chart, 1, 0).is_err());
    assert!(book.edit_axis(chart, false, 0, 1, LIMIT).is_err());
    assert!(
        book.merge_cells(chart, &[[0, 0, 2, 2]], false, LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn chart_page_settings_are_authored_xml_and_do_not_silently_discard_worksheet_edits() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let chart = book.sheets.iter().position(|s| s.name == "Management report").unwrap();
    book.sheets[chart].print.margins = Some([Some(12.); 4]);
    assert!(book.export_xlsx(LIMIT).is_err());
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
}

#[test]
fn a_table_cannot_be_silently_saved_on_a_chart_tab() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    book.add_table(0, "Sample", [0, 0, 4, 1], LIMIT).unwrap();
    let chart = book.sheets.iter().position(|s| s.name == "Management report").unwrap();
    book.options.tables[0].sheet = chart;
    assert!(book.export_xlsx(LIMIT).is_err());
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
}
