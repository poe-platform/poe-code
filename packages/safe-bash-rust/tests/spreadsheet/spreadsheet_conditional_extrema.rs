use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;

#[test]
fn saving_preserves_excel_conditional_extrema_with_missing_amounts() {
    // Reduced from IronCalc's Excel reference workbook (LICENSE.IronCalc):
    // https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/SUMIFS.xlsx
    let source = include_bytes!("../fixtures/excel-conditional-extrema.xlsx");
    let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
    for _ in 0..3 {
        for (row, col, expected) in [(6, 7, 5.), (9, 8, -3.)] {
            assert!(
                matches!(book.cell(0, row, col).unwrap().value,
                    Some(Value::Number(actual)) if actual == expected),
                "wrong cached value at ({row}, {col}); expected {expected}"
            );
        }
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}

#[test]
fn conditional_extrema_skip_missing_amounts_but_keep_numeric_zero() {
    for (function, amount) in [("MINIFS", "5"), ("MAXIFS", "-3")] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, amount),
                (0, 2, 0, "=\"\""),
                (0, 3, 0, "'0"),
                (0, 4, 0, "FALSE"),
                (0, 5, 0, "0"),
                (0, 9, 0, "=NA()"),
                (0, 0, 1, "dark blue"),
                (0, 1, 1, "dark blue"),
                (0, 2, 1, "dark blue"),
                (0, 3, 1, "dark blue"),
                (0, 4, 1, "dark blue"),
                (0, 5, 1, "dark blue"),
                (0, 9, 1, "error"),
            ],
            LIMIT,
        )
        .unwrap();
        let cases = [
            (format!(r#"={function}(A1:A5,B1:B5,"dark*")"#), amount),
            (format!(r#"={function}(A1:A6,B1:B6,"dark*")"#), "0"),
            (format!(r#"={function}(A2:A5,B2:B5,"dark*")"#), "0"),
            (format!(r#"={function}(A1:A6,B1:B6,"missing")"#), "0"),
            (format!(r#"={function}(A1:A10,B1:B10,"error")"#), "#N/A"),
            (
                format!(r#"={function}(A1:A10,B1:B10,"dark*",A1:A10,"<>0")"#),
                amount,
            ),
            (r#"=SUMIFS(A1:A5,B1:B5,"dark*")"#.into(), amount),
            (r#"=AVERAGEIFS(A1:A5,B1:B5,"dark*")"#.into(), amount),
            (r#"=COUNTIFS(B1:B5,"dark*")"#.into(), "5"),
        ];
        let edits: Vec<_> = cases
            .iter()
            .enumerate()
            .map(|(row, (formula, _))| (0, row, 3, formula.as_str()))
            .collect();
        book.edit(&edits, LIMIT).unwrap();
        for _ in 0..2 {
            for (row, (formula, expected)) in cases.iter().enumerate() {
                assert_eq!(
                    book.display(0, row, 3, LIMIT).unwrap(),
                    *expected,
                    "{formula}"
                );
            }
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}

#[test]
fn conditional_extrema_skip_sparse_blank_offsets() {
    for (function, amount) in [("MINIFS", "5"), ("MAXIFS", "-3")] {
        let mut book = Spreadsheet::new();
        let cases = [
            (format!(r#"={function}(A:A,B:B,"")"#), amount),
            (format!(r#"={function}(A2:A1048576,B2:B1048576,"")"#), "0"),
            (r#"=COUNTIFS(B:B,"")"#.into(), "1048576"),
            (r#"=SUMIFS(A:A,B:B,"")"#.into(), amount),
            (r#"=AVERAGEIFS(A:A,B:B,"")"#.into(), amount),
        ];
        let mut edits = vec![(0, 0, 0, amount)];
        edits.extend(
            cases
                .iter()
                .enumerate()
                .map(|(row, (formula, _))| (0, row, 3, formula.as_str())),
        );
        book.edit(&edits, 1_000_000).unwrap();
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 3, 100_000).unwrap(),
                *expected,
                "{formula}"
            );
        }
    }
}
