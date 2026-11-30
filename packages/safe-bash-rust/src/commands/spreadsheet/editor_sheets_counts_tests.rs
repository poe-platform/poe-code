// COUNTUNIQUE examples ported from Sutoiku Formula.js f52b7efd424036fdd708c9de3ac501f41d595d8c,
// test/statistical.js (MIT, LICENSE.FormulaJS). Additional native regression cases
// cover typed values, sparse ranges, criteria, editing and saved workbooks.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn formula_js_countunique_examples() {
    for (formula, expected) in [
        ("=COUNTUNIQUE()", "0"),
        ("=COUNTUNIQUE(1,1,2,2,3,3)", "3"),
        ("=COUNTUNIQUE({1,1,2,2,3,3})", "3"),
        ("=COUNTUNIQUE({1,1,2},{2,3,3})", "3"),
        ("=COUNTUNIQUE({1,1;2,5},{2,3;3,4})", "5"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn unique_counts_distinguish_types_and_ignore_only_missing_cells() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=COUNTUNIQUE(1,\"1\",TRUE,1,\"1\",TRUE)", "3"),
        ("=COUNTUNIQUE(\"a\",\"A\",\"a\",\" a\")", "3"),
        ("=COUNTUNIQUE(0,-0,0.0)", "1"),
        ("=COUNTUNIQUE(\"\",\"\",B1:B100)", "1"),
        ("=COUNTUNIQUE(B:B)", "0"),
        ("=COUNTUNIQUE(NA(),NA(),1/0,\"#N/A\")", "3"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
    book.edit(
        &[
            (0, 0, 1, "pear"),
            (0, 1, 1, "pear"),
            (0, 1_048_575, 1, "apple"),
            (0, 0, 0, "=COUNTUNIQUE(B:B)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "2");
    let formula = format!("=COUNTUNIQUE({})", vec!["1"; 300].join(","));
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1");
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 0, LIMIT).unwrap(), "1");
}

#[test]
fn unique_criteria_share_sparse_matching_and_validate_shapes() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "pear"),
            (0, 1, 0, "pear"),
            (0, 2, 0, "apple"),
            (0, 3, 0, "apple"),
            (0, 4, 0, "plum"),
            (0, 0, 1, "25"),
            (0, 1, 1, "30"),
            (0, 2, 1, "5"),
            (0, 3, 1, "40"),
            (0, 4, 1, "40"),
            (0, 0, 2, "Yes"),
            (0, 1, 2, "Yes"),
            (0, 2, 2, "No"),
            (0, 3, 2, "No"),
            (0, 4, 2, "Yes"),
        ],
        LIMIT,
    )
    .unwrap();
    for (formula, expected) in [
        ("=COUNTUNIQUEIFS(A1:A5,B1:B5,\">20\")", "3"),
        ("=COUNTUNIQUEIFS(A1:A5,B1:B5,\">20\",C1:C5,\"Y*\")", "2"),
        ("=COUNTUNIQUEIFS(A1:A5,B1:B5,\">50\")", "0"),
        ("=COUNTUNIQUEIFS(A:A,B:B,\">20\",C:C,\"yes\")", "2"),
        ("=COUNTUNIQUEIFS(A:A,C:C,\"\")", "0"),
        ("=COUNTUNIQUEIFS(A1:A5,B1:B4,\">20\")", "#VALUE!"),
        ("=COUNTUNIQUEIFS(A1:A5,B1:B5)", "#ERROR!"),
        ("=COUNTUNIQUEIFS()", "#ERROR!"),
    ] {
        book.edit(&[(0, 0, 4, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), expected, "{formula}");
    }
    book.edit(
        &[(0, 0, 4, "=COUNTUNIQUEIFS(A1:A5,B1:B5,{\">20\",\">35\"})")],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "3");
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "2");
}

#[test]
fn unique_counts_follow_edits_through_json_and_excel() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "red"),
            (0, 1, 0, "red"),
            (0, 2, 0, "blue"),
            (0, 0, 1, "1"),
            (0, 1, 1, "1"),
            (0, 2, 1, "1"),
            (0, 0, 2, "=COUNTUNIQUE(A1:A3)"),
            (0, 1, 2, "=COUNTUNIQUEIFS(A1:A3,B1:B3,1)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut book in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "2");
        assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "2");
        book.edit(&[(0, 2, 0, "red")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "1");
        assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "1");
        assert_eq!(book.input(0, 1, 2), "=COUNTUNIQUEIFS(A1:A3,B1:B3,1)");
    }
}

#[test]
fn unique_counts_do_not_swallow_circular_references() {
    for formula in [
        "=COUNTUNIQUE(A1)",
        "=COUNTUNIQUE(A:A)",
        "=COUNTUNIQUE(A1:A1)",
        "=COUNTUNIQUEIFS(A1,B1,1)",
        "=COUNTUNIQUEIFS(B1,A1,1)",
        "=COUNTUNIQUEIFS(C:C,A:A,1)",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula), (0, 0, 1, "1")], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#CIRC!", "{formula}");
    }
}

#[test]
fn unique_count_allocations_are_bounded_and_failed_edits_are_atomic() {
    let mut large = Spreadsheet::new();
    large
        .edit(&[(0, 0, 0, "=COUNTUNIQUE(SEQUENCE(10000))")], LIMIT)
        .unwrap();
    assert_eq!(large.display(0, 0, 0, LIMIT).unwrap(), "10000");
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=COUNTUNIQUE({1,1,2})")], LIMIT)
        .unwrap();
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 0, "=COUNTUNIQUE(SEQUENCE(10000))")], 100_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "2");
}

#[test]
fn unique_counts_treat_broken_references_as_error_values() {
    for formula in [
        "=COUNTUNIQUE(Missing!A1)",
        "=COUNTUNIQUE(Sheet1!#REF!)",
        "=COUNTUNIQUE(B1:#REF!)",
        "=COUNTUNIQUE(Missing!A1:A2)",
        "=COUNTUNIQUE(#REF!,Missing!A1,Missing!A1:A2)",
        "=COUNTUNIQUE(INDIRECT(\"Missing!A1\"))",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1", "{formula}");
    }
}
