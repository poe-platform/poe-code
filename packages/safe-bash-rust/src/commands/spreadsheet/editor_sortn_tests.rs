// Sheets SORTN examples: https://support.google.com/docs/answer/7354624.
// Basic ordering cases adapt IronCalc f936620 test_spill_functions.rs
// (MIT, LICENSE.IronCalc); all four Sheets tie modes use the published dataset.
use super::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;

fn names(book: &Spreadsheet) -> Vec<String> {
    (0..5)
        .map(|row| book.display(0, row, 5, LIMIT).unwrap())
        .filter(|v| !v.is_empty())
        .collect()
}
#[test]
fn sortn_google_examples_group_by_selected_sort_keys() {
    let mut b = Spreadsheet::new();
    for (row, name, a, c) in [
        (0, "Alice", "100", "90"),
        (1, "Bob", "75", "85"),
        (2, "Carol", "80", "85"),
        (3, "Devon", "100", "95"),
        (4, "Eloise", "80", "90"),
    ] {
        b.edit(&[(0, row, 0, name), (0, row, 1, a), (0, row, 2, c)], LIMIT)
            .unwrap();
    }
    for (formula, expected) in [
        ("=SORTN(A1:C5)", vec!["Alice"]),
        ("=SORTN(A1:C5,2)", vec!["Alice", "Bob"]),
        (
            "=SORTN(A1:C5,3,0,B1:B5,FALSE)",
            vec!["Alice", "Devon", "Carol"],
        ),
        (
            "=SORTN(A1:C5,3,1,B1:B5,FALSE)",
            vec!["Alice", "Devon", "Carol", "Eloise"],
        ),
        (
            "=SORTN(A1:C5,3,2,B1:B5,FALSE)",
            vec!["Alice", "Carol", "Bob"],
        ),
        (
            "=SORTN(A1:C5,3,3,B1:B5,FALSE)",
            vec!["Alice", "Devon", "Carol", "Eloise", "Bob"],
        ),
        (
            "=SORTN(A1:C5,3,3,2,FALSE,3,FALSE)",
            vec!["Devon", "Alice", "Eloise"],
        ),
    ] {
        b.edit(&[(0, 0, 5, formula)], LIMIT).unwrap();
        assert_eq!(names(&b), expected, "{formula}");
    }
}

#[test]
fn sortn_reuses_ironcalc_ordering_and_keeps_equal_keys_stable() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        ("=SORTN({3;1;2},2)", vec!["1", "2"]),
        ("=SORTN({3;1;2},2,0,1,FALSE)", vec!["3", "2"]),
        (
            r#"=SORTN({"banana";"apple";"cherry"},2)"#,
            vec!["apple", "banana"],
        ),
        (
            r#"=SORTN({"Charlie",3;"Alice",1;"Bob",2},2,0,2,TRUE)"#,
            vec!["Alice", "Bob"],
        ),
        (
            r#"=SORTN({"Charlie";"Alice";"Bob"},2,0,{3;1;2},TRUE)"#,
            vec!["Alice", "Bob"],
        ),
        (
            r#"=SORTN({"B",2;"A",1;"A",3},2,0,1,TRUE,2,FALSE)"#,
            vec!["A", "A"],
        ),
        (r#"=SORTN({"c",2;"a",1;"b",1},1,1,2,TRUE)"#, vec!["a", "b"]),
        (r#"=SORTN({"A",2;"A",1;"A",1;"B",1},2,2)"#, vec!["A", "A"]),
        (r#"=SORTN({"A",2;"A",1;"A",1;"B",1},1,3)"#, vec!["A", "A"]),
    ] {
        b.edit(&[(0, 0, 5, formula)], LIMIT).unwrap();
        assert_eq!(names(&b), expected, "{formula}");
    }
}

#[test]
fn sortn_validates_arguments_shapes_and_domains() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        ("=SORTN()", "#ERROR!"),
        ("=SORTN({1;2},1,0,1)", "#ERROR!"),
        ("=SORTN({1;2},0)", "#VALUE!"),
        ("=SORTN({1;2},-1)", "#VALUE!"),
        ("=SORTN({1;2},1,4)", "#VALUE!"),
        ("=SORTN({1;2},1,-1)", "#VALUE!"),
        ("=SORTN({1;2},1,0,2,TRUE)", "#VALUE!"),
        ("=SORTN({1;2},1,0,0,TRUE)", "#VALUE!"),
        ("=SORTN({1;2},1,0,{1,2},TRUE)", "#VALUE!"),
        ("=SORTN({1;2},1,0,{1;2;3},TRUE)", "#VALUE!"),
        (r#"=SORTN({1;2},1,0,1,"bad")"#, "#VALUE!"),
        ("=SORTN({1;2},NA())", "#N/A"),
        ("=SORTN({1;2},1,0,1,NA())", "#N/A"),
        ("=SORTN(#REF!)", "#REF!"),
    ] {
        b.edit(&[(0, 0, 5, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 5, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sortn_spills_recalculate_and_reopen_without_losing_source_rows() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "3"),
            (0, 1, 0, "1"),
            (0, 2, 0, "2"),
            (0, 0, 5, "=SORTN(A1:A3,2)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(names(&b), vec!["1", "2"]);
    for mut book in [
        Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(names(&book), vec!["1", "2"]);
        book.edit(&[(0, 0, 0, "0")], LIMIT).unwrap();
        assert_eq!(names(&book), vec!["0", "1"]);
        assert_eq!(book.display(0, 2, 0, LIMIT).unwrap(), "2");
        book.edit(&[(0, 0, 5, "=SORTN(A1:A3,1)")], LIMIT).unwrap();
        assert_eq!(names(&book), vec!["0"]);
        book.edit(
            &[(0, 1, 5, "occupied"), (0, 0, 5, "=SORTN(A1:A3,2)")],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "#SPILL!");
        assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "occupied");
    }
}

#[test]
fn sortn_rejects_three_dimensional_sources_and_keys() {
    let mut b = Spreadsheet::new();
    b.add_sheet("Second").unwrap();
    b.edit(
        &[
            (0, 0, 0, "3"),
            (0, 1, 0, "1"),
            (1, 0, 0, "2"),
            (1, 1, 0, "4"),
        ],
        LIMIT,
    )
    .unwrap();
    for formula in [
        "=SORTN(Sheet1:Second!A1:A2,1)",
        "=SORTN(A1:A2,1,0,Sheet1:Second!A1:A2,TRUE)",
    ] {
        b.edit(&[(0, 0, 5, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 5, LIMIT).unwrap(), "#VALUE!", "{formula}");
    }
}

#[test]
fn sortn_retains_selected_formats_and_bounds_work() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[(
            0,
            0,
            5,
            r#"=SORTN(QUERY({1;3;2},"select Col1 format Col1 '0.00'",0),2,0,1,FALSE)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(names(&b), vec!["3.00", "2.00"]);
    b.edit(&[(0, 0, 5, "=SORTN({3;1;2},1E300)")], LIMIT)
        .unwrap();
    assert_eq!(names(&b), vec!["1", "2", "3"]);
    let before = b.to_json();
    assert!(
        b.edit(
            &[
                (0, 0, 0, "changed"),
                (0, 0, 5, "=SORTN(SEQUENCE(100000),1)")
            ],
            100_000
        )
        .is_err()
    );
    assert_eq!(b.to_json(), before);
}
