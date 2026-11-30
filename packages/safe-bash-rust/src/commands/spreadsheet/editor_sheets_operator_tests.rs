// ISBETWEEN cases ported from Univer information/isbetween/__tests__/index.spec.ts
// at 4767b3b309467c283bbd52b725536ca73861e0fc. Copyright 2023-present DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Operator examples and interval endpoints also follow
// Google Sheets help: https://support.google.com/docs/answer/10538337 and the
// operator function pages linked from https://support.google.com/docs/table/25273.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn sheets_operators_scalar_examples_and_typed_comparisons() {
    for (formula, expected) in [
        ("=ADD(3,4)", "7"),
        ("=MINUS(3,4)", "-1"),
        ("=DIVIDE(7,2)", "3.5"),
        ("=MULTIPLY(2,3)", "6"),
        ("=POW(4,0.5)", "2"),
        ("=POW(2,5)", "32"),
        ("=EQ(2,3)", "FALSE"),
        ("=NE(2,3)", "TRUE"),
        ("=GT(2,3)", "FALSE"),
        ("=GTE(3,3)", "TRUE"),
        ("=LT(2,3)", "TRUE"),
        ("=LTE(3,3)", "TRUE"),
        ("=UMINUS(-4)", "4"),
        ("=UPLUS(-4)", "-4"),
        ("=UNARY_PERCENT(93)", "0.93"),
        ("=ADD(\"3\",4)", "7"),
        ("=ADD(\"bad\",4)", "#VALUE!"),
        ("=DIVIDE(7,0)", "#DIV/0!"),
        ("=POW(-4,0.5)", "#NUM!"),
        ("=EQ(\"3\",3)", "FALSE"),
        ("=EQ(\"Ada\",\"ada\")", "TRUE"),
        ("=GT(TRUE,9)", "TRUE"),
        ("=LT(7,\"8\")", "TRUE"),
        ("=UPLUS(\"text\")", "text"),
        ("=UMINUS(TRUE)", "-1"),
        ("=ADD(#N/A,#REF!)", "#N/A"),
        ("=ADD(#N/A,A:XFD)", "#N/A"),
        ("=ISBETWEEN(#REF!,A:XFD,2)", "#REF!"),
        ("=NE(1,#REF!)", "#REF!"),
        ("=UMINUS(#DIV/0!)", "#DIV/0!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sheets_operators_isbetween_univer_cases_and_documented_endpoints() {
    for (arguments, expected) in [
        ("7.9,1.2,12.45", "TRUE"),
        ("7.9,1.2,-12.45", "#NUM!"),
        ("\"7.9\",1.2,12.45", "FALSE"),
        ("\"test\",1.2,12.45", "FALSE"),
        ("\"test\",1.2,12.45,\"test\"", "#VALUE!"),
        ("B100,1.2,12.45", "FALSE"),
        ("TRUE,1.2,12.45", "FALSE"),
        ("#NAME?,1.2,12.45", "#NAME?"),
        ("{1,2,3},1.2,12.45", "#VALUE!"),
        ("0,\"AA\",1,1,FALSE", "#NUM!"),
        ("0,\"AA\",\"BB\",1,FALSE", "FALSE"),
        ("0,1,FALSE", "FALSE"),
        ("1.2,1.2,12.45,TRUE", "TRUE"),
        ("1.2,1.2,12.45,FALSE", "FALSE"),
        ("12.45,1.2,12.45,TRUE,TRUE", "TRUE"),
        ("12.45,1.2,12.45,TRUE,FALSE", "FALSE"),
        ("7.9,1.2,12.45,FALSE,FALSE", "TRUE"),
        ("5,5,5", "TRUE"),
        ("5,5,5,TRUE,FALSE", "FALSE"),
        ("B100,0,1", "TRUE"),
        ("\"b\",\"A\",\"C\"", "TRUE"),
        ("5,1,10,#N/A", "#N/A"),
        ("5,1,10,TRUE,\"TRUE\"", "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        let formula = format!("=ISBETWEEN({arguments})");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sheets_operators_arrayformula_broadcasts_and_keeps_cell_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 2, 0, "3"),
            (0, 0, 3, "=ARRAYFORMULA(ADD(A1:A3,{10,20}))"),
            (0, 0, 7, "=ARRAYFORMULA(ISBETWEEN({1,2,3;4,5,6},2,5))"),
            (0, 5, 3, "=ARRAYFORMULA(DIVIDE({1,#N/A;3,4},{0,2}))"),
            (0, 8, 3, "=ARRAYFORMULA(EQ({1;2;3},{1;2}))"),
            (0, 12, 3, "=ARRAYFORMULA(UPLUS({\"x\",TRUE}))"),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 3, "11"),
        (2, 4, "23"),
        (0, 7, "FALSE"),
        (0, 8, "TRUE"),
        (1, 7, "TRUE"),
        (1, 9, "FALSE"),
        (5, 3, "#DIV/0!"),
        (5, 4, "#N/A"),
        (6, 4, "2"),
        (8, 3, "TRUE"),
        (9, 3, "TRUE"),
        (10, 3, "#N/A"),
        (12, 3, "x"),
        (12, 4, "TRUE"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.display(0, 2, 4, LIMIT).unwrap(), "23");
        assert_eq!(restored.display(0, 1, 9, LIMIT).unwrap(), "FALSE");
        restored.edit(&[(0, 2, 0, "8")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 2, 4, LIMIT).unwrap(), "28");
        assert_eq!(restored.input(0, 0, 3), "=ARRAYFORMULA(ADD(A1:A3,{10,20}))");
    }
}

#[test]
fn sheets_operators_expansion_is_local_and_scalar_ranges_are_bounded() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=ADD({1;2},3)"),
            (0, 0, 3, "=ARRAYFORMULA(A1)"),
            (0, 3, 3, "=ARRAYFORMULA(ADD({1;2},3))"),
            (0, 6, 3, "=ADD(ARRAYFORMULA({1;2}),3)"),
            (0, 9, 3, "=ADD(A:XFD,1)"),
            (0, 10, 3, "=ISBETWEEN(A:XFD,1,2)"),
            (0, 0, 7, "=ARRAYFORMULA(ADD(Z20,1))"),
            (0, 19, 25, "=ADD({1;2},3)"),
            (0, 0, 10, "=ARRAYFORMULA(ADD(Z22,{10;20}))"),
            (0, 21, 25, "=ADD(1,2)"),
        ],
        100_000,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 0, "#VALUE!"),
        (0, 3, "#VALUE!"),
        (3, 3, "4"),
        (4, 3, "5"),
        (6, 3, "#VALUE!"),
        (9, 3, "#VALUE!"),
        (10, 3, "#VALUE!"),
        (0, 7, "#VALUE!"),
        (19, 25, "#VALUE!"),
        (0, 10, "13"),
        (1, 10, "23"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 15, 3, "=ARRAYFORMULA(ADD(A:C,1))")], 20_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn sheets_operators_nested_expansion_and_single_cell_references() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "4"),
            (0, 0, 2, "=ADD(A1:A1,3)"),
            (0, 1, 2, "=ISBETWEEN(A1:A1,1,5)"),
            (
                0,
                3,
                2,
                "=ARRAYFORMULA(ADD(ARRAYFORMULA(MULTIPLY({1;2},3)),{4;5}))",
            ),
            (0, 6, 2, "=ARRAYFORMULA(A1:A2*2)"),
            (0, 9, 2, "=ARRAYFORMULA(IFERROR(DIVIDE({1;2},{0;2}),99))"),
            (
                0,
                12,
                2,
                "=ARRAYFORMULA(ISBETWEEN({1;3;5},1,5,{FALSE;TRUE;TRUE},FALSE))",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 2, "7"),
        (1, 2, "TRUE"),
        (3, 2, "7"),
        (4, 2, "11"),
        (6, 2, "8"),
        (7, 2, "0"),
        (9, 2, "99"),
        (10, 2, "1"),
        (12, 2, "FALSE"),
        (13, 2, "TRUE"),
        (14, 2, "FALSE"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
}

#[test]
fn sheets_operators_validate_argument_counts_and_preserve_errors() {
    for name in [
        "ADD",
        "MINUS",
        "DIVIDE",
        "MULTIPLY",
        "POW",
        "EQ",
        "NE",
        "GT",
        "GTE",
        "LT",
        "LTE",
        "UMINUS",
        "UPLUS",
        "UNARY_PERCENT",
        "ISBETWEEN",
        "ARRAYFORMULA",
    ] {
        for arguments in ["", "1,2,3,4,5,6"] {
            let mut book = Spreadsheet::new();
            let formula = format!("={name}({arguments})");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                "#ERROR!",
                "{formula}"
            );
        }
    }
}
