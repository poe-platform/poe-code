use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{NamedExpression, Spreadsheet},
};
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn authored_print_titles_export_both_repeated_axes() {
    for scope in [None, Some(0)] {
        for prefix in ["", "msoxl:="] {
            let mut book = Spreadsheet::new();
            book.options.names.push(NamedExpression {
                name: "_xlnm.Print_Titles".into(),
                expression: format!("{prefix}Sheet1!$1:$1,Sheet1!$A:$A"),
                sheet: scope,
                openformula: None,
                position: (0, 0, 0),
                compiled: None,
            });
            let bytes = book.export_xlsx(LIMIT).unwrap();
            let parts = parse_zip_archive(&bytes).unwrap();
            let xml = String::from_utf8(
                parts
                    .into_iter()
                    .find(|p| p.name == "xl/workbook.xml")
                    .unwrap()
                    .content,
            )
            .unwrap();
            assert!(xml.contains("Sheet1!$1:$1,Sheet1!$A:$A"), "{xml}");
            let imported = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
            assert!(
                imported
                    .options
                    .names
                    .iter()
                    .any(|n| n.name == "_xlnm.Print_Titles" && n.sheet == scope)
            );
        }
    }
}

#[test]
fn excel_cell_unions_use_commas_and_literal_tildes_remain_text() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 0, 1, "=SUM((A1,A2))"),
            (0, 1, 1, "=\"~\""),
        ],
        LIMIT,
    )
    .unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&bytes).unwrap();
    let sheet = String::from_utf8(
        parts
            .into_iter()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(sheet.contains("SUM((A1,A2))"), "{sheet}");
    assert!(
        sheet.contains("&quot;~&quot;") || sheet.contains("\"~\""),
        "{sheet}"
    );
    let imported = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(imported.display(0, 0, 1, LIMIT).unwrap(), "3");
    assert_eq!(imported.display(0, 1, 1, LIMIT).unwrap(), "~");
}
