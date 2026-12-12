#[path = "support/xlsx_cells.rs"]
mod xlsx_cells;

use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 50_000_000;

#[test]
fn imported_table_heading_line_break_preserves_invoice_total() {
    let bytes =
        include_bytes!("../src/commands/spreadsheet/fixtures/table-heading-line-break.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    assert_eq!(book.display(1, 0, 1, LIMIT).unwrap(), "110");
    let saved = book.export_xlsx(LIMIT).unwrap();
    let report = safe_bash_rust::commands::codecs::parse_zip_archive(&saved)
        .unwrap()
        .into_iter()
        .find(|part| part.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let report = String::from_utf8(report.content).unwrap();
    xlsx_cells::assert_cells(&report, &[("B1", "n", "110")]);
    assert!(!report.contains("#REF!"), "{report}");
    let mut reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(reopened.input(1, 0, 1), "=SUM(InvoiceLines[Line\nAmount])");
    assert_eq!(reopened.display(1, 0, 1, LIMIT).unwrap(), "110");
    reopened
        .edit(
            &[
                (0, 1, 0, "50"),
                (1, 1, 1, "=SUBTOTAL(109,InvoiceLines[Line\nAmount])"),
            ],
            LIMIT,
        )
        .unwrap();
    for row in [0, 1] {
        assert_eq!(reopened.display(1, row, 1, LIMIT).unwrap(), "120");
    }
}

#[test]
fn table_heading_literal_escape_is_not_decoded_twice() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Line_x000a_Amount"),
            (0, 1, 0, "40"),
            (0, 2, 0, "70"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "InvoiceLines", [0, 0, 2, 0], LIMIT)
        .unwrap();
    book.edit(&[(0, 0, 1, "=SUM(InvoiceLines[Line_x000a_Amount])")], LIMIT)
        .unwrap();
    for _ in 0..2 {
        let saved = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "Line_x000a_Amount");
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "110");
    }
}
