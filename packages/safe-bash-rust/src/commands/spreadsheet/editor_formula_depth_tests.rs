use super::{PivotCalculatedField, Spreadsheet, formulas};

const LIMIT: usize = 32 * 1024 * 1024;

// Exercise every recursive operand path on the normal Rust test stack. Raising
// RUST_MIN_STACK masks parser crashes before its nesting limit can reject input.
const NESTING: &[(&str, &str)] = &[
    ("@", ""),
    ("+", ""),
    ("-", ""),
    ("(", ")"),
    ("SUM(", ")"),
    ("IF(TRUE,", ",0)"),
    ("LET(item,1,", ")"),
    ("LAMBDA(item,", ")(1)"),
];

#[test]
fn excessive_formula_nesting_rejects_the_entire_edit_without_stack_overflow() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "7"), (0, 0, 1, "=A1+1")], LIMIT)
        .unwrap();
    let before = book.to_json();
    for &(prefix, suffix) in NESTING.iter().chain(&[("{", "}")]) {
        for count in [100, 1000] {
            let formula = format!("={}1{}", prefix.repeat(count), suffix.repeat(count));
            assert!(
                book.edit(&[(0, 0, 0, "99"), (0, 1, 0, &formula)], LIMIT)
                    .is_err(),
                "{prefix}: {count} levels"
            );
            assert_eq!(book.to_json(), before, "{prefix}: {count} levels");
            assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "8");
        }
    }
}

#[test]
fn formula_rewriters_and_pivot_ast_enforce_nesting_limits_on_the_normal_stack() {
    for &(prefix, suffix) in NESTING {
        let valid = format!("{}1{}", prefix.repeat(90), suffix.repeat(90));
        assert!(
            formulas::xlsx_variables(false, &format!("@{valid}"), None, &mut { LIMIT }).is_some(),
            "{prefix}"
        );
        assert!(
            PivotCalculatedField::new(16_384, "Result".into(), valid, &[], &mut { LIMIT }).is_ok(),
            "{prefix}"
        );
        let excessive = format!("{}1{}", prefix.repeat(100), suffix.repeat(100));
        assert!(
            formulas::xlsx_variables(false, &format!("@{excessive}"), None, &mut { LIMIT }).is_none(),
            "{prefix}"
        );
        assert!(
            PivotCalculatedField::new(16_384, "Result".into(), excessive, &[], &mut { LIMIT })
                .is_err(),
            "{prefix}"
        );
    }
}

#[test]
fn valid_nested_formulas_keep_values_and_excel_roundtrip_behavior() {
    let mut book = Spreadsheet::new();
    for (row, &(prefix, suffix)) in NESTING.iter().enumerate() {
        let formula = format!("={}1{}", prefix.repeat(16), suffix.repeat(16));
        book.edit(&[(0, row, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), "1", "{prefix}");
    }
    for saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for row in 0..NESTING.len() {
            assert_eq!(saved.display(0, row, 0, LIMIT).unwrap(), "1", "row {row}");
        }
    }
}

#[test]
fn formula_parsing_leaves_stack_space_for_its_host() {
    // Session request/history frames also use the native thread's 2 MiB stack.
    // Leave 256 KiB for that host instead of raising RUST_MIN_STACK.
    std::thread::Builder::new()
        .stack_size(1792 * 1024)
        .spawn(excessive_formula_nesting_rejects_the_entire_edit_without_stack_overflow)
        .unwrap()
        .join()
        .unwrap();
}
