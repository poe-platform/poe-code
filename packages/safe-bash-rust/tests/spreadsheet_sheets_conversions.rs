use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 32 * 1024 * 1024;

// Google Sheets' documented conversion contracts:
// support.google.com/docs/answer/{3094241,3094284,3094243,3094285}.
#[test]
fn sheets_conversions_preserve_values_and_apply_number_formats() {
    let cases = [
        ("=TO_DOLLARS(1234.5)", "$1,234.50"),
        ("=TO_PERCENT(0.125)", "12.50%"),
        ("=TO_PURE_NUMBER(50%)", "0.5"),
        ("=TO_TEXT(24)", "24"),
        ("=TO_TEXT(TO_PERCENT(0.125))", "12.50%"),
        ("=TO_TEXT(TO_DOLLARS(1234.5))", "$1,234.50"),
        ("=TO_TEXT(TO_PURE_NUMBER(50%))", "0.5"),
        ("=ISNUMBER(TO_DOLLARS(12))", "TRUE"),
        ("=ISTEXT(TO_TEXT(12))", "TRUE"),
        ("=ISLOGICAL(TO_TEXT(TRUE))", "TRUE"),
        ("=TO_TEXT(INDEX(TO_PERCENT({0.1;0.2}),2))", "20.00%"),
        ("=TO_TEXT(LET(x,TO_DOLLARS(7.5),x))", "$7.50"),
        ("=TO_TEXT(TO_PURE_NUMBER(TO_DOLLARS(7.5)))", "7.5"),
        ("=TO_PURE_NUMBER(TO_DATE(45000))", "45000"),
        ("=TO_TEXT(TO_PERCENT(0.1))&TO_TEXT(2)", "10.00%2"),
    ];
    let mut book = Spreadsheet::new();
    book.edit(
        &cases
            .iter()
            .enumerate()
            .map(|(r, (f, _))| (0, r, 0, *f))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(
                restored.display(0, r, 0, LIMIT).unwrap(),
                *expected,
                "{formula}"
            );
        }
    }
}

#[test]
fn sheets_conversions_keep_nonnumeric_types_and_errors() {
    let mut book = Spreadsheet::new();
    for name in ["TO_DOLLARS", "TO_PERCENT", "TO_PURE_NUMBER", "TO_TEXT"] {
        for (argument, expected) in [
            ("\"0012\"", "0012"),
            ("\"hello\"", "hello"),
            ("TRUE", "TRUE"),
            ("#N/A", "#N/A"),
            ("1/0", "#DIV/0!"),
        ] {
            let formula = format!("={name}({argument})");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        }
        for arguments in ["", "1,2"] {
            let formula = format!("=IFERROR({name}({arguments}),42)");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "42", "{formula}");
        }
    }
}

#[test]
fn to_text_reads_each_source_cells_format_and_recalculates() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "0.125"),
            (0, 1, 0, "1234.5"),
            (0, 2, 0, "45000"),
            (0, 3, 0, "'0012"),
            (0, 4, 0, "TRUE"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, format) in [(0, "0.0%"), (1, "$#,##0.00"), (2, "yyyy-mm-dd")] {
        book.sheets[0].cells.get_mut(&(row, 0)).unwrap().format = Some(format.into());
    }
    book.edit(
        &[
            (0, 0, 2, "=ARRAYFORMULA(TO_TEXT(A1:A6))"),
            (0, 0, 4, "=ARRAYFORMULA(TO_PERCENT({0.1;0.2}))"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, expected) in ["12.5%", "$1,234.50", "2023-03-15", "0012", "TRUE", ""]
            .iter()
            .enumerate()
        {
            assert_eq!(
                restored.display(0, row, 2, LIMIT).unwrap(),
                *expected,
                "row {row}"
            );
        }
        assert!(matches!(
            restored.cell(0, 4, 2).unwrap().value,
            Some(Value::Bool(true))
        ));
        assert_eq!(restored.display(0, 0, 4, LIMIT).unwrap(), "10.00%");
        assert_eq!(restored.display(0, 1, 4, LIMIT).unwrap(), "20.00%");
        restored.edit(&[(0, 0, 0, "0.25")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 0, 2, LIMIT).unwrap(), "25.0%");
        restored.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some("0.00".into());
        restored.edit(&[(0, 0, 0, "0.5")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 0, 2, LIMIT).unwrap(), "0.50");
    }
}

#[test]
fn conversion_arrays_obey_work_limits_without_mutating_the_workbook() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "saved")], LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 1, "=ARRAYFORMULA(TO_TEXT(A1:A1048576))")], 100_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
