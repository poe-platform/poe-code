use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value, print_cell_text};
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn gnumeric_print_error_modes_only_replace_typed_errors() {
    // Gnumeric print-cell.c uses em dash, hair space, em dash for this mode.
    for (mode, replacement) in [
        (None, "#DIV/0!"),
        (Some("displayed"), "#DIV/0!"),
        (Some("blank"), ""),
        (Some("dash"), "—\u{200a}—"),
        (Some("NA"), "#N/A"),
    ] {
        assert_eq!(
            print_cell_text(Some(&Value::Error("#DIV/0!".into())), "#DIV/0!", mode).unwrap(),
            replacement
        );
        for (value, text) in [
            (Value::Text("#DIV/0!".into()), "#DIV/0!"),
            (Value::Number(42.), "42"),
            (Value::Bool(false), "FALSE"),
            (Value::Empty, ""),
        ] {
            assert_eq!(print_cell_text(Some(&value), text, mode).unwrap(), text);
        }
        assert_eq!(print_cell_text(None, "", mode).unwrap(), "");
    }
}
#[test]
fn errors_in_spilled_arrays_are_printed_without_mutating_cells_or_formulas() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=1/{1,0}"),
            (0, 1, 0, "=NA()"),
            (0, 2, 0, "=SQRT(-1)"),
        ],
        LIMIT,
    )
    .unwrap();
    let before = book.to_json();
    for (row, column, expected) in [(0, 0, "1"), (0, 1, "#N/A"), (1, 0, "#N/A"), (2, 0, "#N/A")] {
        let cell = book.cell(0, row, column).unwrap();
        let displayed = book.display(0, row, column, LIMIT).unwrap();
        assert_eq!(
            print_cell_text(cell.value.as_ref(), &displayed, Some("NA")).unwrap(),
            expected
        );
    }
    assert_eq!(book.to_json(), before);
}
#[test]
fn invalid_policies_fail_even_for_empty_or_nonerror_cells() {
    for mode in ["", "na", "none", "FALSE", " blank "] {
        assert!(print_cell_text(None, "", Some(mode)).is_err());
        assert!(print_cell_text(Some(&Value::Number(1.)), "1", Some(mode)).is_err());
        assert!(print_cell_text(Some(&Value::Error("#N/A".into())), "#N/A", Some(mode)).is_err());
    }
}
