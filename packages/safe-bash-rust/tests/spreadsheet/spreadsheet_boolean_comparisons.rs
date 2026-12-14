use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;
// Minimal formula/cache excerpt from Apache POI's Excel reference workbook:
// https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/FormulaEvalTestData_Copy.xlsx
const EXCEL: &[u8] = include_bytes!("../fixtures/excel-boolean-comparisons.xlsx");

#[test]
fn saving_preserves_excel_boolean_comparison_caches() {
    let mut book = Spreadsheet::import_xlsx(EXCEL, LIMIT).unwrap();
    for _ in 0..3 {
        for (row, column, expected) in [(34, 15, false), (42, 13, true), (42, 14, true)] {
            assert!(
                matches!(
                    book.cell(0, row, column).unwrap().value,
                    Some(Value::Bool(actual)) if actual == expected
                ),
                "wrong cached boolean at ({row}, {column})"
            );
        }
        let bytes = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    }
}

#[test]
fn excel_comparisons_order_numbers_then_text_then_booleans() {
    let mut book = Spreadsheet::new();
    // Independently specified Excel ordering, exercised as literals and references.
    let values = [
        "-1",
        "0",
        "1",
        "2",
        "\"\"",
        "\"TRUE\"",
        "\"TRUER\"",
        "FALSE",
        "TRUE",
    ];
    for (row, value) in values.iter().enumerate() {
        book.edit(&[(0, row, 0, &format!("={value}"))], LIMIT)
            .unwrap();
    }
    for (left, a) in values.iter().enumerate() {
        for (right, b) in values.iter().enumerate() {
            for (operator, expected) in [
                ("=", left == right),
                ("<>", left != right),
                ("<", left < right),
                (">", left > right),
                ("<=", left <= right),
                (">=", left >= right),
            ] {
                for formula in [
                    format!("={a}{operator}{b}"),
                    format!("=A{}{operator}A{}", left + 1, right + 1),
                ] {
                    book.edit(&[(0, 0, 2, &formula)], LIMIT).unwrap();
                    assert_eq!(
                        book.display(0, 0, 2, LIMIT).unwrap(),
                        if expected { "TRUE" } else { "FALSE" },
                        "{formula}"
                    );
                }
            }
        }
    }
}

#[test]
fn comparison_changes_preserve_blank_coercion_arithmetic_and_errors() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "FALSE")], LIMIT).unwrap();
    for (row, (formula, expected)) in [
        ("=IF(A1=0,4250,0)", "0"),
        ("=A1+1", "1"),
        ("=TRUE+TRUE", "2"),
        ("=FALSE*4250", "0"),
        ("=Z1=FALSE", "TRUE"),
        ("=FALSE=Z1", "TRUE"),
        ("=Z1<TRUE", "TRUE"),
        ("=TRUE>Z1", "TRUE"),
        ("=Z1=0", "TRUE"),
        ("=Z1=\"\"", "TRUE"),
        ("=TRUE=#N/A", "#N/A"),
        ("=#DIV/0!<FALSE", "#DIV/0!"),
    ]
    .iter()
    .enumerate()
    {
        book.edit(&[(0, row, 2, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, row, 2, LIMIT).unwrap(),
            *expected,
            "{formula}"
        );
    }
    book.edit(&[(0, 0, 3, "=--TRUE")], LIMIT).unwrap();
    assert!(matches!(
        book.cell(0, 0, 3).unwrap().value,
        Some(Value::Number(1.))
    ));
    let saved = book.export_xlsx(LIMIT).unwrap();
    let restored = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert!(matches!(
        restored.cell(0, 0, 2).unwrap().value,
        Some(Value::Number(0.))
    ));
}

#[test]
fn comparison_arrays_keep_boolean_types_and_blank_references() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "={FALSE,TRUE,0,\"TRUE\"}=0"),
            (0, 1, 0, "={FALSE,TRUE,0,\"TRUE\"}>\"TRUER\""),
            (0, 2, 0, "=Z1:Z2=FALSE"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, expected) in [
        (0, [false, false, true, false]),
        (1, [true, true, false, false]),
    ] {
        for (column, expected) in expected.into_iter().enumerate() {
            assert_eq!(
                book.display(0, row, column, LIMIT).unwrap(),
                if expected { "TRUE" } else { "FALSE" }
            );
        }
    }
    for row in [2, 3] {
        assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), "TRUE");
    }
}
