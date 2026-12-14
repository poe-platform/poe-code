use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;
// Reduced Excel-authored ClosedXML DataTableFormula-Excel-Input.xlsx forecast.
const SOURCE: &[u8] = include_bytes!("../../../xlsx-ast/src/fixtures/what-if-forecast.xlsx");

#[test]
fn what_if_table_survives_saving_recalculation_and_input_edits() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for cycle in 0..3 {
        assert_eq!(
            book.display(0, 3, 2, LIMIT).unwrap(),
            if cycle == 0 { "10" } else { "70" }
        );
        assert_eq!(book.display(0, 4, 2, LIMIT).unwrap(), "20");
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "0.5");
        assert_eq!(book.display(0, 2, 2, LIMIT).unwrap(), "5");
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let xml = parse_zip_archive(&bytes)
            .unwrap()
            .into_iter()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        let xml = String::from_utf8(xml.content).unwrap();
        assert!(xml.contains("t=\"dataTable\""), "{xml}");
        assert!(xml.contains("ref=\"C4:C5\""), "{xml}");
        assert!(xml.contains("r1=\"A1\""), "{xml}");
        book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        book.edit(&[(0, 3, 1, "7")], LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    }
}

fn worksheet(rows: &str) -> Vec<u8> {
    let mut entries = parse_zip_archive(SOURCE).unwrap();
    entries.iter_mut().find(|p| p.name == "xl/worksheets/sheet1.xml").unwrap().content = format!(
        "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>{rows}</sheetData></worksheet>"
    ).into_bytes();
    safe_bash_rust::commands::codecs::serialize_zip_archive(&entries)
}

#[test]
fn horizontal_table_recalculates_formula_dependencies_without_changing_model_caches() {
    let bytes = worksheet(
        r#"
      <row r="1"><c r="A1"><v>0.5</v></c><c r="B1"><f>A1*10</f><v>5</v></c></row>
      <row r="3"><c r="C3"><v>1</v></c><c r="D3"><v>2</v></c></row>
      <row r="4"><c r="B4"><f>B1</f><v>5</v></c><c r="C4"><f t="dataTable" ref="C4:D4" dtr="1" r1="A1"/><v>10</v></c><c r="D4"><v>20</v></c></row>
    "#,
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    book.edit(&[(0, 2, 2, "7")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 2, LIMIT).unwrap(), "70");
    assert_eq!(book.display(0, 3, 3, LIMIT).unwrap(), "20");
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "5");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "5");
}

#[test]
fn two_input_table_retains_both_bindings_and_calculates_missing_followers() {
    let bytes = worksheet(
        r#"
      <row r="1"><c r="A1"><v>3</v></c><c r="A2"><v>4</v></c></row>
      <row r="3"><c r="B3"><f>A1*A2</f><v>12</v></c><c r="C3"><v>1</v></c><c r="D3"><v>2</v></c></row>
      <row r="4"><c r="B4"><v>10</v></c><c r="C4"><f t="dataTable" ref="C4:D5" dt2D="true" r1="A1" r2="A2"/></c></row>
      <row r="5"><c r="B5"><v>20</v></c></row>
    "#,
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    book.edit(&[(0, 2, 2, "7")], LIMIT).unwrap();
    for (row, col, expected) in [
        (3, 2, "70"),
        (3, 3, "20"),
        (4, 2, "140"),
        (4, 3, "40"),
        (2, 1, "12"),
    ] {
        assert_eq!(book.display(0, row, col, LIMIT).unwrap(), expected);
    }
}

#[test]
fn deleted_inputs_remain_deleted_after_saving() {
    let bytes = worksheet(
        r#"
      <row r="3"><c r="C3"><f>1</f><v>1</v></c></row>
      <row r="4"><c r="B4"><v>1</v></c><c r="C4"><f t="dataTable" ref="C4:C5" del1="1"/><v>10</v></c></row>
      <row r="5"><c r="B5"><v>2</v></c><c r="C5"><v>20</v></c></row>
    "#,
    );
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 2, LIMIT).unwrap(), "#REF!");
    assert_eq!(book.display(0, 4, 2, LIMIT).unwrap(), "#REF!");
}

#[test]
fn invalid_descriptors_and_unbounded_ranges_are_rejected() {
    for descriptor in [
        "r1=\"A1\"",
        "ref=\"A1:C5\" r1=\"A1\"",
        "ref=\"C4:C5\" r1=\"XFE1\"",
        "ref=\"C4:D5\" dt2D=\"1\" r1=\"A1\"",
        "ref=\"C4:XFD1048576\" r1=\"A1\"",
    ] {
        let bytes = worksheet(&format!(
            "<row r=\"4\"><c r=\"C4\"><f t=\"dataTable\" {descriptor}/><v>10</v></c></row>"
        ));
        assert!(
            Spreadsheet::import_xlsx(&bytes, LIMIT).is_err(),
            "{descriptor}"
        );
    }
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    assert!(book.export_xlsx(100).is_err());
}

fn table_with_input(input: &str) -> Spreadsheet {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.add_sheet("Other").unwrap();
    book.edit(&[(1, 0, 0, "99")], LIMIT).unwrap();
    let formula = format!("TABLE(,{input})");
    let array = &mut book.sheets[0].arrays[0];
    array.expression = formula.clone();
    array.openformula = None;
    array.formula_display = None;
    let cell = book.sheets[0].cells.get_mut(&(3, 2)).unwrap();
    cell.formula = Some(formula);
    cell.openformula = None;
    cell.formula_display = None;
    Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
}

#[test]
fn data_table_does_not_substitute_a_foreign_sheet_input_into_the_local_sheet() {
    let local = table_with_input("Forecast!A1");
    assert_eq!(local.display(0, 3, 2, LIMIT).unwrap(), "10");
    let foreign = table_with_input("Other!A1");
    assert_eq!(foreign.display(0, 3, 2, LIMIT).unwrap(), "#REF!");
    assert_eq!(foreign.display(0, 0, 0, LIMIT).unwrap(), "0.5");
    assert_eq!(foreign.display(1, 0, 0, LIMIT).unwrap(), "99");
}

#[test]
fn data_table_export_does_not_silently_drop_the_input_worksheet() {
    let local = table_with_input("Forecast!A1");
    let reopened = Spreadsheet::import_xlsx(&local.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 3, 2, LIMIT).unwrap(), "10");
    let foreign = table_with_input("Other!A1");
    assert!(foreign.export_xlsx(LIMIT).is_err());
    let reopened = Spreadsheet::from_json(&foreign.to_json(), LIMIT).unwrap();
    assert_eq!(reopened.input(0, 3, 2), "=TABLE(,Other!A1)");
}
