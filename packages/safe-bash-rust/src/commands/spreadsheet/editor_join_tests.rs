// Google Sheets JOIN examples: https://support.google.com/docs/answer/3094077.
// Coercion/sparse-range cases adapt the existing IronCalc f936620 and Univer
// 4767b3b TEXTJOIN regression corpus (LICENSE.IronCalc / LICENSE.Univer).
use super::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn join_google_examples_and_textjoin_coercions() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        (
            r#"=JOIN(" and-a ",{1,2,"1 2 3 4"})"#,
            "1 and-a 2 and-a 1 2 3 4",
        ),
        (r#"=JOIN(",",{1,2,3},{4;5;6})"#, "1,2,3,4,5,6"),
        ("=JOIN(,{1,2,3})", "123"),
        (r#"=JOIN("-",1,"a",TRUE,2.5)"#, "1-a-TRUE-2.5"),
        (r#"=JOIN(TRUE,"a","b")"#, "aTRUEb"),
        (r#"=JOIN("|",0.1+0.2,1E20)"#, "0.3|1E+20"),
        (r#"=JOIN(",","a","","b",)"#, "a,,b,"),
        (r#"=JOIN(",",CHAR({72,101,108,108,111}))"#, "H,e,l,l,o"),
        (r#"=JOIN({"-","|"},{1,2,3})"#, "1-2-3"),
        (r#"=JOIN("",TRANSPOSE({"a","b","c"}))"#, "abc"),
    ] {
        b.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn join_retains_blank_positions_and_reads_first_delimiter() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "first"),
            (0, 2, 0, "last"),
            (0, 0, 1, "-"),
            (0, 1, 1, "|"),
            (0, 1, 2, "=JOIN(B1:B2,A1:A4)"),
            (0, 2, 2, "=JOIN(D1,A1:A4)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 1, 2, LIMIT).unwrap(), "first--last-");
    assert_eq!(b.display(0, 2, 2, LIMIT).unwrap(), "firstlast");
    b.edit(&[(0, 1, 0, "middle")], LIMIT).unwrap();
    assert_eq!(b.display(0, 1, 2, LIMIT).unwrap(), "first-middle-last-");
}

#[test]
fn join_rejects_two_dimensional_inputs_and_propagates_errors() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        ("=JOIN()", "#ERROR!"),
        (r#"=JOIN(",")"#, "#ERROR!"),
        (r#"=JOIN(",",{1,2;3,4})"#, "#VALUE!"),
        (r#"=JOIN(",",A1:B2)"#, "#VALUE!"),
        (r#"=JOIN(#REF!,{1;2},NA())"#, "#REF!"),
        (r#"=JOIN(",",{1;#DIV/0!},NA())"#, "#DIV/0!"),
        (r#"=JOIN(",",#REF!)"#, "#REF!"),
        (r#"=JOIN(",",CHAR({65,0}))"#, "#VALUE!"),
    ] {
        b.edit(&[(0, 0, 4, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 4, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn join_sparse_whole_columns_do_not_materialize_empty_cells() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "first"),
            (0, 999999, 0, "last"),
            (0, 0, 2, r#"=JOIN("",A:A)"#),
            (0, 1, 2, r#"=JOIN(",",A:A)"#),
        ],
        100_000,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 2, LIMIT).unwrap(), "firstlast");
    assert_eq!(b.display(0, 1, 2, LIMIT).unwrap(), "#VALUE!");
    b.edit(&[(0, 999999, 0, "#N/A")], 100_000).unwrap();
    assert_eq!(b.display(0, 0, 2, LIMIT).unwrap(), "#N/A");
}

#[test]
fn join_bounds_its_sheets_text_result_and_rolls_back_exhausted_work() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=LEN(JOIN("",REPT("a",25000),REPT("b",25000)))"#, "50000"),
        (r#"=JOIN("-",REPT("a",25000),REPT("b",25000))"#, "#VALUE!"),
        (r#"=JOIN("😀",REPT("a",25000),REPT("b",24999))"#, "#VALUE!"),
    ] {
        b.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
    b.edit(
        &[(0, 0, 0, r#"=JOIN("😀",REPT("a",24999),REPT("b",24999))"#)],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        b.display(0, 0, 0, LIMIT).unwrap().encode_utf16().count(),
        50_000
    );
    let before = b.to_json();
    assert!(
        b.edit(
            &[
                (0, 1, 0, "changed"),
                (0, 0, 0, r#"=JOIN("",SEQUENCE(100000))"#)
            ],
            100_000
        )
        .is_err()
    );
    assert_eq!(b.to_json(), before);
}

#[test]
fn join_formulas_recalculate_after_json_and_xlsx_reopening() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "Ada"),
            (0, 1, 0, "Lin"),
            (0, 0, 2, r#"=JOIN(", ",A1:A2)"#),
        ],
        LIMIT,
    )
    .unwrap();
    for mut book in [
        Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(book.input(0, 0, 2), r#"=JOIN(", ",A1:A2)"#);
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "Ada, Lin");
        book.edit(&[(0, 1, 0, "Grace")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "Ada, Grace");
    }
}

#[test]
fn join_accepts_many_values_and_preserves_cycles() {
    let mut b = Spreadsheet::new();
    let formula = format!("=JOIN(,{} )", vec!["1"; 300].join(","));
    b.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "1".repeat(300));
    b.edit(&[(0, 0, 0, r#"=JOIN("",A:A)"#)], LIMIT).unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "#CIRC!");
}
