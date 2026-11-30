// Copyright 2023-present DreamNum Co., Ltd. Apache-2.0.
// All eight groups from Univer 4767b3b309467c283bbd52b725536ca73861e0fc,
// packages/engine-formula/src/functions/statistical/countblank/__tests__/index.spec.ts.
// Expected results unchanged; null values use empty cell references.
// See src/commands/spreadsheet/LICENSE.Univer.
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 32 * 1024 * 1024;

fn check(formula: &str, expected: &str) {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 7, formula)], LIMIT).unwrap();
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(
            reopened.display(0, 0, 7, LIMIT).unwrap(),
            expected,
            "{formula}"
        );
    }
}

#[test]
fn range_is_error() {
    check("=COUNTBLANK(#REF!)", "#REF!");
}

#[test]
fn range_is_number() {
    check("=COUNTBLANK(1)", "0");
}

#[test]
fn range_is_string() {
    check("=COUNTBLANK(\"test\")", "0");
}

#[test]
fn range_is_blank_string() {
    check("=COUNTBLANK(\"\")", "1");
}

#[test]
fn range_is_boolean() {
    check("=COUNTBLANK(TRUE)", "0");
}

#[test]
fn range_is_null() {
    check("=COUNTBLANK(A1)", "1");
}

#[test]
fn range_is_array() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 0, 1, "' "),
            (0, 0, 2, "1.23"),
            (0, 0, 3, "TRUE"),
            (0, 0, 4, "FALSE"),
            (0, 0, 5, "=\"\""),
            (0, 1, 0, "0"),
            (0, 1, 1, "'100"),
            (0, 1, 2, "'2.34"),
            (0, 1, 3, "test"),
            (0, 1, 4, "-3"),
            (0, 1, 5, "=#VALUE!"),
            (0, 0, 7, "=COUNTBLANK(A1:G2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(reopened.display(0, 0, 7, LIMIT).unwrap(), "3");
    }
}

#[test]
fn range_is_array_with_ref() {
    check("=COUNTBLANK({#REF!})", "0");
}

#[test]
fn calculated_scalars_errors_and_sparse_ranges_survive_reopening() {
    for (formula, expected) in [
        ("=COUNTBLANK(IF(TRUE,\"\",\"x\"))", "1"),
        ("=COUNTBLANK(LEFT(\"abc\",0))", "1"),
        ("=COUNTBLANK(1+2)", "0"),
        ("=COUNTBLANK(FALSE)", "0"),
        ("=COUNTBLANK(\" \")", "0"),
        ("=COUNTBLANK(#N/A)", "#N/A"),
        ("=COUNTBLANK(1/0)", "#DIV/0!"),
        ("=IFERROR(COUNTBLANK(#REF!),42)", "42"),
        ("=COUNTBLANK(A:A)", "1048576"),
        ("=COUNTBLANK(INDEX(A1:A2,1))", "1"),
    ] {
        check(formula, expected);
    }
}
