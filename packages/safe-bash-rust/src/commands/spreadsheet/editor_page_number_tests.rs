use super::Spreadsheet;
use crate::commands::structured::xml;
use crate::commands::structured::{read_office_archive, write_zip_stored};

const LIMIT: usize = 50_000_000;

#[test]
fn imported_first_page_number_survives_edit_json_and_repeated_saves() {
    for (setup, expected_number, expected_flag) in [
        (
            r#"firstPageNumber="38" useFirstPageNumber="1""#,
            Some("38"),
            "1",
        ),
        (
            r#"firstPageNumber="38" useFirstPageNumber="true""#,
            Some("38"),
            "1",
        ),
        (
            r#"firstPageNumber="38" useFirstPageNumber="0""#,
            Some("38"),
            "0",
        ),
        (
            r#"firstPageNumber="38" useFirstPageNumber="false""#,
            Some("38"),
            "0",
        ),
        (r#"firstPageNumber="38""#, Some("38"), "0"),
        (r#"useFirstPageNumber="1""#, None, "1"),
        ("", None, "0"),
    ] {
        let worksheet = format!(
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="str"><v>INVOICE-101</v></c></row><row r="2"><c r="A2" t="str"><v>INVOICE-202</v></c></row></sheetData><pageSetup {setup}/><headerFooter><oddFooter>&amp;CPage &amp;P</oddFooter></headerFooter></worksheet>"#
        );
        let mut parts = read_office_archive(&Spreadsheet::new().export_xlsx(LIMIT).unwrap());
        parts.insert("xl/worksheets/sheet1.xml".into(), worksheet.into_bytes());
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(name, data)| (name.as_str(), data.as_slice()))
                .collect::<Vec<_>>(),
        );
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        book.edit(&[(0, 1, 0, "INVOICE-203")], LIMIT).unwrap();
        for _ in 0..2 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            let saved = book.export_xlsx(LIMIT).unwrap();
            let parts = read_office_archive(&saved);
            let source = std::str::from_utf8(&parts["xl/worksheets/sheet1.xml"]).unwrap();
            let document = xml::parse(source, None, None).unwrap();
            let pages = super::xml_elements(&document.nodes, "pageSetup");
            let page = pages[0];
            assert_eq!(
                super::xml_attribute(page, "firstPageNumber"),
                expected_number,
                "{setup}"
            );
            assert_eq!(
                super::xml_attribute(page, "useFirstPageNumber"),
                Some(expected_flag),
                "{setup}"
            );
            book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "INVOICE-101");
            assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "INVOICE-203");
        }
    }
}

#[test]
fn legacy_json_without_page_number_settings_keeps_automatic_numbering() {
    use mcp_protocol_rust::json::Value as Json;

    let mut document = Spreadsheet::new().to_json();
    let Json::Object(fields) = &mut document else {
        panic!()
    };
    let sheets = fields
        .iter_mut()
        .find(|(key, _)| String::from_utf16_lossy(key) == "sheets")
        .unwrap();
    let Json::Array(sheets) = &mut sheets.1 else {
        panic!()
    };
    let Json::Object(sheet) = &mut sheets[0] else {
        panic!()
    };
    let print = sheet
        .iter_mut()
        .find(|(key, _)| String::from_utf16_lossy(key) == "print")
        .unwrap();
    print.1 = Json::Object(Vec::new());
    let book = Spreadsheet::from_json(&document, LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let parts = read_office_archive(&saved);
    let source = std::str::from_utf8(&parts["xl/worksheets/sheet1.xml"]).unwrap();
    let document = xml::parse(source, None, None).unwrap();
    let pages = super::xml_elements(&document.nodes, "pageSetup");
    assert_eq!(super::xml_attribute(pages[0], "firstPageNumber"), None);
    assert_eq!(
        super::xml_attribute(pages[0], "useFirstPageNumber"),
        Some("0")
    );
}
