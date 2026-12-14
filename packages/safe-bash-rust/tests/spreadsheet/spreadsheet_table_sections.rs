use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;
// NoTotals excerpt with Excel formula caches from IronCalc's regression workbook:
// https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/tables_issue_1735.xlsx
const EXCEL: &[u8] = include_bytes!("../fixtures/excel-table-disabled-totals.xlsx");

#[test]
fn saving_data_and_disabled_totals_preserves_excel_caches() {
    let mut book = Spreadsheet::import_xlsx(EXCEL, LIMIT).unwrap();
    assert!(!book.options.tables[0].totals);
    for _ in 0..3 {
        for (row, column, expected) in [
            (1, 1, 10.),
            (2, 1, 20.),
            (3, 1, 30.),
            (1, 5, 60.),
            (2, 5, 3.),
        ] {
            assert!(
                matches!(book.cell(0, row, column).unwrap().value,
                    Some(Value::Number(actual)) if actual == expected),
                "wrong cached number at ({row}, {column})"
            );
        }
        let saved = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    }
}

#[test]
fn table_sections_keep_enabled_totals_and_standalone_errors() {
    for totals in [false, true] {
        let mut book = Spreadsheet::import_xlsx(EXCEL, LIMIT).unwrap();
        if totals {
            book.edit(&[(0, 4, 1, "60")], LIMIT).unwrap();
            book.options.tables[0].area[2] = 4;
            book.options.tables[0].totals = true;
        }
        book.edit(
            &[
                (0, 5, 5, "=SUM(Table2[[#Totals],[Amount]])"),
                (0, 6, 5, "=ROWS(Table2[[#Totals],[Amount]])"),
                (0, 7, 5, "=SUM(Table2[Amount])"),
                (0, 8, 5, "=ROWS(Table2[Amount])"),
            ],
            LIMIT,
        )
        .unwrap();
        for (row, expected) in [
            (1, if totals { "120" } else { "60" }),
            (2, if totals { "4" } else { "3" }),
            (5, if totals { "60" } else { "#REF!" }),
            (6, if totals { "1" } else { "#REF!" }),
            (7, "60"),
            (8, "3"),
        ] {
            assert_eq!(book.display(0, row, 5, LIMIT).unwrap(), expected);
        }
    }
}

#[test]
fn converting_a_table_keeps_data_when_totals_are_disabled() {
    let mut book = Spreadsheet::import_xlsx(EXCEL, LIMIT).unwrap();
    book.convert_table_to_range(0, LIMIT).unwrap();
    assert!(book.options.tables.is_empty());
    for (row, formula, expected) in [(1, "SUM($B$2:$B$4)", "60"), (2, "ROWS($B$2:$B$4)", "3")] {
        assert_eq!(
            book.cell(0, row, 5).unwrap().formula.as_deref(),
            Some(formula)
        );
        assert_eq!(book.display(0, row, 5, LIMIT).unwrap(), expected);
    }
}
