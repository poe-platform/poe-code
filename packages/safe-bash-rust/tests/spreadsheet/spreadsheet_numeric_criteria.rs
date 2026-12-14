use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;

#[test]
fn saving_preserves_excel_countif_numeric_code_exceptions() {
    // Reduced from IronCalc's Excel reference workbook:
    // License: src/commands/spreadsheet/LICENSE.IronCalc.
    // https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/STATISTICAL/COUNTIF.xlsx
    let source = include_bytes!("../fixtures/excel-countif-numeric-code.xlsx");
    let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
    for _ in 0..3 {
        assert!(matches!(
            book.cell(0, 1, 4).unwrap().value,
            Some(Value::Number(6.))
        ));
        assert!(matches!(
            book.cell(0, 2, 0).unwrap().value.as_ref(),
            Some(Value::Text(text)) if text == "23"
        ));
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}

#[test]
fn conditional_aggregates_keep_numeric_text_in_not_equal_matches() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "23"),
            (0, 1, 0, "'23"),
            (0, 2, 0, "=\"23\""),
            (0, 3, 0, "24"),
            (0, 4, 0, "TRUE"),
            (0, 5, 0, "hey"),
            (0, 0, 1, "10"),
            (0, 1, 1, "20"),
            (0, 2, 1, "30"),
            (0, 3, 1, "40"),
            (0, 4, 1, "50"),
            (0, 5, 1, "60"),
            (0, 6, 1, "70"),
        ],
        LIMIT,
    )
    .unwrap();
    // Numeric equality still coerces text, while <> includes every text cell.
    // A7 is blank; relational comparisons still only match numeric cells.
    let cases = [
        (r#"=COUNTIF(A1:A7,CONCAT("<>",A1))"#, 6.),
        (r#"=COUNTIFS(A1:A7,"<>23")"#, 6.),
        (r#"=COUNTIFS(A1:A7,"<>23",B1:B7,"<40")"#, 2.),
        (r#"=COUNTIF(A1:A7,23)"#, 3.),
        (r#"=COUNTIFS(A1:A7,"=23")"#, 3.),
        (r#"=COUNTIF(A1:A7,">23")"#, 1.),
        (r#"=COUNTIF(A1:A7,">=23")"#, 2.),
        (r#"=COUNTIF(A1:A7,"<24")"#, 1.),
        (r#"=COUNTIF(A1:A7,"<=23")"#, 1.),
        (r#"=COUNTIF(A1:A7,"<>hey")"#, 6.),
        (r#"=SUMIF(A1:A7,"<>23",B1:B7)"#, 270.),
        (r#"=SUMIFS(B1:B7,A1:A7,"<>23")"#, 270.),
        (r#"=AVERAGEIF(A1:A7,"<>23",B1:B7)"#, 45.),
        (r#"=AVERAGEIFS(B1:B7,A1:A7,"<>23")"#, 45.),
        (r#"=MINIFS(B1:B7,A1:A7,"<>23")"#, 20.),
        (r#"=MAXIFS(B1:B7,A1:A7,"<>23",B1:B7,"<40")"#, 30.),
    ];
    let edits: Vec<_> = cases
        .iter()
        .enumerate()
        .map(|(row, (formula, _))| (0, row, 3, *formula))
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    for _ in 0..2 {
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert!(
                matches!(book.cell(0, row, 3).unwrap().value,
                    Some(Value::Number(actual)) if actual == *expected),
                "{formula}: {}",
                book.display(0, row, 3, LIMIT).unwrap()
            );
        }
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}
