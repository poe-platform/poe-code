use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn overflowing_array_literals_keep_formula_text_and_error_semantics_after_saving() {
    for formula in ["={1e999;2;-1e999}", "={+1E999;2;-1e999}"] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula), (0, 0, 2, "=IFERROR(A1#,42)")], LIMIT)
            .unwrap();
        for reopened in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(reopened.input(0, 0, 0), formula);
            for (row, col, expected) in [
                (0, 0, "#NUM!"),
                (1, 0, "2"),
                (2, 0, "#NUM!"),
                (0, 2, "42"),
                (1, 2, "2"),
                (2, 2, "42"),
            ] {
                assert_eq!(
                    reopened.display(0, row, col, LIMIT).unwrap(),
                    expected,
                    "{formula}: {row},{col}"
                );
            }
        }
    }
}

#[test]
fn numeric_parser_still_rejects_non_finite_plain_cell_values() {
    let mut book = Spreadsheet::new();
    for (row, text) in ["1e999", "NaN", "inf", "Infinity"].into_iter().enumerate() {
        book.edit(&[(0, row, 0, text)], LIMIT).unwrap();
        assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), text);
        book.edit(&[(0, row, 1, &format!("=ISTEXT(A{})", row + 1))], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, row, 1, LIMIT).unwrap(), "TRUE");
    }
}

#[test]
fn numeric_literal_errors_can_be_handled_without_evaluating_other_branches() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=1e999", "#NUM!"),
        ("=-1e999", "#NUM!"),
        ("=1e-310", "#NUM!"),
        ("=1e-999", "#NUM!"),
        ("=ERROR.TYPE(1e999)", "6"),
        ("=IFERROR(1e-310,42)", "42"),
        ("=IFERROR(1e999,42)", "42"),
        ("=IF(FALSE(),1e999,42)", "42"),
        ("=IFNA(1e999,42)", "#NUM!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for reopened in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(reopened.input(0, 0, 0), formula);
            assert_eq!(
                reopened.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{formula}"
            );
        }
    }
}
