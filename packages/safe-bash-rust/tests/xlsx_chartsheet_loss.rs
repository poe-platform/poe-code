use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

#[test]
fn editable_import_rejects_chartsheets_instead_of_changing_the_tab_type() {
    let input = include_bytes!("../../xlsx-ast/src/fixtures/receipts-chartsheet.xlsx");
    for with_drawing in [true, false] {
        let mut parts = parse_zip_archive(input).unwrap();
        if !with_drawing {
            let sheet = parts
                .iter_mut()
                .find(|part| part.name == "xl/chartsheets/sheet1.xml")
                .unwrap();
            sheet.content = String::from_utf8(sheet.content.clone())
                .unwrap()
                .replace("<drawing r:id=\"rId1\"/>", "")
                .into_bytes();
        }
        match Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), 50_000_000) {
            Ok(_) => panic!("editable import would turn the chart sheet into a worksheet"),
            Err(error) => {
                assert!(error.contains("unsupported chart sheet"), "{error}");
                assert!(error.contains("Management report"), "{error}");
            }
        }
    }
}
