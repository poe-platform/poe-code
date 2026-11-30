// Copyright 2023-present DreamNum Co., Ltd. Licensed under Apache-2.0.
// Univer 4767b3b309467c283bbd52b725536ca73861e0fc statistical/average-weighted
// tests, Apache-2.0 (LICENSE.Univer), plus Google documentation and native regressions.
use super::{Spreadsheet, Value};
const LIMIT: usize = 10_000_000;

fn number(book: &Spreadsheet, row: usize, column: usize, expected: f64) {
    let Some(Value::Number(actual)) = book.cell(0, row, column).and_then(|c| c.value.clone())
    else {
        panic!(
            "{}: {}",
            book.input(0, row, column),
            book.display(0, row, column, LIMIT).unwrap()
        );
    };
    assert!(
        (actual - expected).abs() <= expected.abs().max(1e-310) * 1e-12,
        "{actual} != {expected}"
    );
}

#[test]
fn weighted_average_univer_and_google_examples() {
    for (formula, expected) in [
        ("=AVERAGE.WEIGHTED(1,3,2,4)", 11. / 7.),
        ("=AVERAGE.WEIGHTED({2,4},{1,3},,)", 3.5),
        ("=AVERAGE.WEIGHTED(10,1,20,3)", 17.5),
        ("=AVERAGE.WEIGHTED({2;4},{1;3},8,6)", 6.2),
        ("=AVERAGE.WEIGHTED({2;4}*2,{1;3})", 7.),
        (
            "=AVERAGE.WEIGHTED({95;90;85;88;82},{25%;10%;15%;20%;30%})",
            87.7,
        ),
        ("=AVERAGE.WEIGHTED({1,2;3,4},{1,2;3,4})", 3.),
        ("=AVERAGE.WEIGHTED(TRANSPOSE({1,2;3,4}),{1,3;2,4})", 3.),
        (
            "=AVERAGE.WEIGHTED({2,TRUE,\"4\",\"\"},{1,FALSE,\"3\",\"\"})",
            2.,
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        number(&book, 0, 0, expected);
    }
}

#[test]
fn weighted_average_univer_errors_and_precedence() {
    for (formula, expected) in [
        ("=AVERAGE.WEIGHTED(1,3,2)", "#N/A"),
        ("=AVERAGE.WEIGHTED(1,3,2,-4)", "#VALUE!"),
        (
            "=AVERAGE.WEIGHTED({1,2.34,TRUE,FALSE,\"\";0,\"100\",\"test\",-3,#NAME?},3)",
            "#NAME?",
        ),
        (
            "=AVERAGE.WEIGHTED({1,2,3,4,5;6,7,8,9,10},{1,2.34,TRUE,FALSE,\"\";0,\"100\",\"test\",-3,#NAME?})",
            "#NAME?",
        ),
        ("=AVERAGE.WEIGHTED({1,2,3,4},{1,2,3})", "#VALUE!"),
        ("=AVERAGE.WEIGHTED({1,2},{1;2})", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(90,0)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(,)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED(\"2\",1)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(2,TRUE)", "#VALUE!"),
        ("=AVERAGE.WEIGHTED(1,-1,NA(),1)", "#N/A"),
        ("=AVERAGE.WEIGHTED({1,2},3,4,1/0)", "#DIV/0!"),
        ("=AVERAGE.WEIGHTED({1,#N/A},{#REF!,1})", "#N/A"),
        ("=AVERAGE.WEIGHTED(1,1,#REF!)", "#REF!"),
        ("=AVERAGE.WEIGHTED()", "#ERROR!"),
        ("=AVERAGE.WEIGHTED(1)", "#ERROR!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn weighted_average_sparse_ranges_keep_pairs_and_follow_saved_edits() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "2"),
            (0, 0, 1, "1"),
            (0, 1, 0, "label"),
            (0, 1, 1, "weight"),
            (0, 1_048_575, 0, "4"),
            (0, 1_048_575, 1, "3"),
            (0, 0, 3, "=AVERAGE.WEIGHTED(A:A,B:B)"),
            (0, 1, 3, "=AVERAGE.WEIGHTED(TRANSPOSE(A:A),TRANSPOSE(B:B))"),
        ],
        LIMIT,
    )
    .unwrap();
    let json = book.to_json();
    let xlsx = book.export_xlsx(LIMIT).unwrap();
    for mut book in [
        book,
        Spreadsheet::from_json(&json, LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap(),
    ] {
        number(&book, 0, 3, 3.5);
        number(&book, 1, 3, 3.5);
        book.edit(&[(0, 1_048_575, 1, "1")], LIMIT).unwrap();
        number(&book, 0, 3, 3.);
        number(&book, 1, 3, 3.);
        book.edit(&[(0, 2, 1, "1")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "#VALUE!");
        book.edit(&[(0, 2, 0, "0")], LIMIT).unwrap();
        number(&book, 0, 3, 2.);
        assert_eq!(book.input(0, 0, 3), "=AVERAGE.WEIGHTED(A:A,B:B)");
    }
}

#[test]
fn weighted_average_spills_and_cycles() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=AVERAGE.WEIGHTED(C1:C3,D1:D3)"),
            (0, 0, 2, "=SEQUENCE(3)"),
            (0, 0, 3, "=SEQUENCE(3)"),
        ],
        LIMIT,
    )
    .unwrap();
    number(&book, 0, 0, 14. / 6.);
    book.edit(&[(0, 0, 3, "=SEQUENCE(3,1,1,0)")], LIMIT)
        .unwrap();
    number(&book, 0, 0, 2.);
    for formula in [
        "=AVERAGE.WEIGHTED(A1,1)",
        "=AVERAGE.WEIGHTED(A:A,B:B)",
        "=AVERAGE.WEIGHTED(1,A1)",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#CIRC!", "{formula}");
    }
}

#[test]
fn weighted_average_scales_products_and_weights_without_overflow() {
    for (formula, expected) in [
        ("=AVERAGE.WEIGHTED({1E308,1E308},{1E308,1E308})", 1e308),
        ("=AVERAGE.WEIGHTED({1E308,-1E308},{1E308,1E308})", 0.),
        ("=AVERAGE.WEIGHTED({1E-300,1E-300},{1E-100,1E-100})", 1e-300),
        ("=AVERAGE.WEIGHTED({1E308,0},{1E-300,1E308})", 1e-300),
        ("=AVERAGE.WEIGHTED({1E16,1,-1E16},{1,1,1})", 1. / 3.),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        number(&book, 0, 0, expected);
    }
}

#[test]
fn weighted_average_bounds_work_and_preserves_failed_edits() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            "=AVERAGE.WEIGHTED(SEQUENCE(10000),SEQUENCE(10000,1,1,0))",
        )],
        LIMIT,
    )
    .unwrap();
    number(&book, 0, 0, 5000.5);
    let before = book.to_json();
    assert!(
        book.edit(
            &[(
                0,
                0,
                0,
                "=AVERAGE.WEIGHTED(SEQUENCE(10000),SEQUENCE(10000))"
            )],
            100_000
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    for (pairs, expected) in [(127, "1"), (128, "#ERROR!")] {
        let formula = format!("=AVERAGE.WEIGHTED({})", vec!["1,1"; pairs].join(","));
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected);
    }
}

#[test]
fn weighted_average_full_sheet_ranges_keep_distant_cells_distinct() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Values").unwrap();
    book.add_sheet("Weights").unwrap();
    book.edit(
        &[
            (1, 0, 0, "2"),
            (2, 0, 0, "1"),
            (1, 262144, 0, "4"),
            (2, 262144, 0, "3"),
            (1, 1048575, 16383, "6"),
            (2, 1048575, 16383, "4"),
            (1, 0, 4096, "8"),
            (2, 0, 4096, "8"),
            (0, 0, 0, "=AVERAGE.WEIGHTED(Values!A:XFD,Weights!A:XFD)"),
            (
                0,
                1,
                0,
                "=AVERAGE.WEIGHTED(TRANSPOSE(Values!A:XFD),TRANSPOSE(Weights!A:XFD))",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    number(&book, 0, 0, 6.375);
    number(&book, 1, 0, 6.375);
}
