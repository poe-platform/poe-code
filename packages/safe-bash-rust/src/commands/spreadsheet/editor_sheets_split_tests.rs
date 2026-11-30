// Google Sheets SPLIT examples: https://support.google.com/docs/answer/3094136
// Reuses the IronCalc-derived splitter; LICENSE.IronCalc accompanies its source.
use super::Spreadsheet;

const LIMIT: usize = 10_000_000;

#[test]
fn sheets_split_distinguishes_omitted_flags_from_empty_cell_references() {
    for (formula, expected) in [
        ("=COLUMNS(SPLIT(\"a::b:c\",\"::\",Z1))", "2"),
        ("=COLUMNS(SPLIT(\"a::b:c\",\"::\",,TRUE))", "3"),
        ("=COLUMNS(SPLIT(\",a,,b,\",\",\",TRUE,Z1))", "5"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sheets_split_documented_examples_and_delimiter_options() {
    for (formula, expected) in [
        ("=SPLIT(\"1,2,3\",\",\")", vec!["1", "2", "3"]),
        (
            "=SPLIT(\"Alas, poor Yorick\",\" \")",
            vec!["Alas,", "poor", "Yorick"],
        ),
        ("=SPLIT(\"Google\",\"o\")", vec!["G", "gle"]),
        ("=SPLIT(\"Google\",\"oo\")", vec!["G", "gle"]),
        ("=SPLIT(\"DmOnCmSn\",\"mn\")", vec!["D", "O", "C", "S"]),
        ("=SPLIT(\"DmOnCmSn\",\"mn\",FALSE)", vec!["DmOnCmSn"]),
        ("=SPLIT(\"a::b:c\",\"::\",FALSE)", vec!["a", "b:c"]),
        (
            "=SPLIT(\",a,,b,\",\",\",,FALSE)",
            vec!["", "a", "", "b", ""],
        ),
        ("=SPLIT(\",a,,b,\",\",\")", vec!["a", "b"]),
        ("=SPLIT(\"a🌷béc\",\"🌷é\")", vec!["a", "b", "c"]),
        ("=SPLIT(\"a.*b.c\",\".*\",FALSE)", vec!["a", "b.c"]),
        ("=SPLIT(\"aXbxc\",\"x\")", vec!["aXb", "c"]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for (column, expected) in expected.iter().enumerate() {
            assert_eq!(
                book.display(0, 0, column, LIMIT).unwrap(),
                *expected,
                "{formula}"
            );
        }
        assert_eq!(
            book.display(0, 0, expected.len(), LIMIT).unwrap(),
            "",
            "{formula}"
        );
    }
}

#[test]
fn sheets_split_numeric_fragments_are_numbers() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=SPLIT(\"001|-2.5|3e2|word\",\"|\")"),
            (0, 2, 0, "=SUM(A1:C1)"),
            (0, 3, 0, "=ISNUMBER(B1)"),
            (0, 4, 0, "=TEXTSPLIT(\"001|002\",\"|\")"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, column, expected) in [
        (0, 0, "1"),
        (0, 1, "-2.5"),
        (0, 2, "300"),
        (0, 3, "word"),
        (2, 0, "298.5"),
        (3, 0, "TRUE"),
        (4, 0, "001"),
    ] {
        assert_eq!(book.display(0, row, column, LIMIT).unwrap(), expected);
    }
}

#[test]
fn sheets_split_errors_and_spill_collisions_preserve_other_cells() {
    for (formula, expected) in [
        ("=SPLIT(\"abc\")", "#ERROR!"),
        ("=SPLIT(\"abc\",\",\",TRUE,TRUE,TRUE)", "#ERROR!"),
        ("=SPLIT(\"\",\",\")", "#VALUE!"),
        ("=SPLIT(\"abc\",\"\")", "#VALUE!"),
        ("=SPLIT(\"abc\",\",\",\"bad\")", "#VALUE!"),
        ("=SPLIT(NA(),\",\")", "#N/A"),
        ("=SPLIT(\"abc\",1/0)", "#DIV/0!"),
        ("=SPLIT(\"abc\",\",\",TRUE,NA())", "#N/A"),
        ("=SPLIT(A1,\",\")", "#CIRC!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 1, "keep"), (0, 0, 0, "=SPLIT(\"a,b\",\",\")")],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.input(0, 0, 1), "keep");
    book.edit(&[(0, 0, 1, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "b");
}

#[test]
fn sheets_split_recalculates_after_json_and_excel_roundtrips() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "Ada:London"), (0, 1, 0, "=SPLIT(A1,\":\")")],
        LIMIT,
    )
    .unwrap();
    for mut book in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "London");
        assert_eq!(book.input(0, 1, 0), "=SPLIT(A1,\":\")");
        book.edit(&[(0, 0, 0, "Grace:New York:USA")], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "USA");
    }
}

#[test]
fn sheets_split_failed_large_output_is_atomic() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=SPLIT(\"a,b\",\",\")")], LIMIT)
        .unwrap();
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 0, "=SPLIT(REPT(\"x,\",10000),\",\")")], 100_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
