use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;

fn assert_saved_total(book: &Spreadsheet, formula: &str, expected: &str) {
    assert_eq!(book.input(0, 0, 1), format!("={formula}"));
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected);
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let sheet = entries
        .iter()
        .find(|e| e.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = std::str::from_utf8(&sheet.content).unwrap();
    assert!(xml.contains(&format!(">{formula}</f>")), "{xml}");
    assert!(xml.contains(&format!("<v>{expected}</v>")), "{xml}");
    for restored in [
        Spreadsheet::import_xlsx(&saved, LIMIT).unwrap(),
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.input(0, 0, 1), format!("={formula}"));
        assert_eq!(restored.display(0, 0, 1, LIMIT).unwrap(), expected);
    }
}

#[test]
fn quoted_starting_sheet_imports_and_recalculates() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/sheet-span-opening-month.xlsx"),
        LIMIT,
    )
    .unwrap();
    let formula = "SUM('January Orders:Feb'!A1)";
    assert_saved_total(&book, formula, "4250");
    book.edit(&[(1, 0, 0, "5000")], LIMIT).unwrap();
    assert_saved_total(&book, formula, "5250");
}

#[test]
fn renaming_sheet_span_endpoints_preserves_quotes_and_recalculation() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/sheet-span-quarter.xlsx"), LIMIT)
            .unwrap();
    assert_saved_total(&book, "SUM(Jan:Feb!A1)", "4250");
    for (sheet, name, formula) in [
        (1, "January Orders", "SUM('January Orders:Feb'!A1)"),
        (
            2,
            "February Orders",
            "SUM('January Orders:February Orders'!A1)",
        ),
        (1, "Jan", "SUM('Jan:February Orders'!A1)"),
        (2, "Feb", "SUM(Jan:Feb!A1)"),
        (1, "O'Brien", "SUM('O''Brien:Feb'!A1)"),
    ] {
        book.rename_sheet(sheet, name, LIMIT).unwrap();
        assert_saved_total(&book, formula, "4250");
    }
    book.edit(&[(2, 0, 0, "500")], LIMIT).unwrap();
    assert_saved_total(&book, "SUM('O''Brien:Feb'!A1)", "4500");
}
