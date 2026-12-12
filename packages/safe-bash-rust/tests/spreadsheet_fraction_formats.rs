#[path = "support/xlsx_cells.rs"]
mod xlsx_cells;

use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{Spreadsheet, Value},
};

const LIMIT: usize = 50_000_000;

#[test]
fn fraction_order_quantity_survives_xlsx_save() {
    let book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/fraction-carton-order.xlsx"), LIMIT)
            .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    xlsx_cells::assert_cells(
        xml,
        &[("B1", "str", "1/8"), ("B2", "n", "10"), ("B3", "n", "10")],
    );
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    for (row, expected) in [(0, "1/8"), (1, "10"), (2, "10")] {
        assert_eq!(reopened.display(1, row, 1, LIMIT).unwrap(), expected);
    }
}

#[test]
fn fraction_masks_handle_mixed_improper_fixed_and_rounded_values() {
    let mut book = Spreadsheet::new();
    // Recorded Gnumeric 1.12.62 TEXT results, including denominator right padding.
    for (value, mask, expected) in [
        (0.125, "?/?", "1/8"),
        (1.25, "?/?", "5/4"),
        (-0.125, "?/?", "-1/8"),
        (0.2, "?/?", "1/5"),
        (0.1, "?/?", "1/9"),
        (0.3, "?/?", "1/3"),
        (0.9, "?/?", "1/1"),
        (0.3333333333333333, "??/??", " 1/3 "),
        (2.125, "# ?/?", "2 1/8"),
        (0.125, "# ?/?", "1/8"),
        (2.999, "# ?/?", "3    "),
        (0.25, "?/8", "2/8"),
        (1.25, "# ?/8", "1 2/8"),
        (0.125, "00/00", "01/08"),
        (0., "0/0", "0/1"),
        (-0.125, "?/?;(?/?)", "(1/8)"),
        (0.125, "?/?\" units\"", "1/8 units"),
        (12., "0\\/0", "1/2"),
        (12., "0\"/\"0", "1/2"),
        (80., "0", "80"),
        (0.125, "0.000", "0.125"),
        (0.125, "0.0%", "12.5%"),
        (0.125, "?/???????????????", "1/8              "),
    ] {
        let formula = format!("=TEXT({value},\"{}\")", mask.replace('"', "\"\""));
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn builtin_fraction_cell_formats_survive_import_and_save() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    for (id, expected) in [(12, "1/8"), (13, " 1/8 ")] {
        let mut entries =
            parse_zip_archive(include_bytes!("fixtures/fraction-carton-order.xlsx")).unwrap();
        let styles = entries
            .iter_mut()
            .find(|entry| entry.name == "xl/styles.xml")
            .unwrap();
        styles.content = String::from_utf8(styles.content.clone())
            .unwrap()
            .replace("numFmtId=\"0\"", &format!("numFmtId=\"{id}\""))
            .into_bytes();
        let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&entries), LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected);
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), expected);
        assert_eq!(reopened.input(0, 0, 1), "0.125");
    }
}

#[test]
fn rounded_fraction_displays_preserve_stored_numbers() {
    for (value, mask, expected) in [(0.3, "?/?", "1/3"), (2.999, "# ?/?", "3    ")] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, &value.to_string())], LIMIT).unwrap();
        let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
        cell.format = Some(mask.into());
        book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
            .unwrap();
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for book in [&book, &reopened] {
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected);
            assert!(
                matches!(book.cell(0, 0, 0).unwrap().value, Some(Value::Number(n)) if n == value)
            );
        }
    }
}

#[test]
fn fraction_formats_keep_work_bounded_and_failed_edits_atomic() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "kept")], LIMIT).unwrap();
    let original = book.to_json();
    let formula = format!("=TEXT(0.125,\"?/{}\")", "?".repeat(40000));
    assert!(book.edit(&[(0, 0, 0, &formula)], 50_000).is_err());
    assert_eq!(book.to_json(), original);
    book.edit(&[(0, 0, 0, "=TEXT(0.125,\"?/???????????????\")")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap().trim(), "1/8");
}
