use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;
const FINANCING: &[u8] = include_bytes!("../fixtures/iterative-financing.xlsx");

#[test]
fn circular_fees_converge_before_saving_dependent_totals() {
    let mut book = Spreadsheet::import_xlsx(FINANCING, LIMIT).unwrap();
    for principal in [20000., 30000.] {
        book.edit(&[(0, 0, 1, &principal.to_string())], LIMIT)
            .unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        for (row, expected) in [
            (1, principal / 9.),
            (2, principal / 9.),
            (3, principal * 10. / 9.),
        ] {
            let Some(Value::Number(actual)) = book.cell(0, row, 1).unwrap().value else {
                panic!("expected numeric result")
            };
            assert!(
                (actual - expected).abs() < 1e-9,
                "B{}: {actual} != {expected}",
                row + 1
            );
        }
    }
}

#[test]
fn overlapping_cycles_converge_together() {
    let mut book = Spreadsheet::import_xlsx(FINANCING, LIMIT).unwrap();
    book.edit(&[(0, 1, 1, "=(B3+10)/2"), (0, 2, 1, "=(B3+B2)/4")], LIMIT)
        .unwrap();
    for (row, expected) in [(1, 6.), (2, 2.)] {
        let Some(Value::Number(actual)) = book.cell(0, row, 1).unwrap().value else {
            panic!("expected numeric result")
        };
        assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
    }
}

#[test]
fn divergent_cycles_honor_the_iteration_limit() {
    let mut book = Spreadsheet::import_xlsx(FINANCING, LIMIT).unwrap();
    book.options.iteration.as_mut().unwrap().maximum = 3;
    book.edit(&[(0, 1, 1, "=B2+1")], LIMIT).unwrap();
    assert!(matches!(
        book.cell(0, 1, 1).unwrap().value,
        Some(Value::Error(_))
    ));
}

#[test]
fn unchanged_cycle_root_still_waits_for_other_members() {
    let mut book = Spreadsheet::import_xlsx(FINANCING, LIMIT).unwrap();
    book.edit(&[(0, 1, 1, "=10000+B3*0"), (0, 2, 1, "=(B2+B3)/2")], LIMIT)
        .unwrap();
    let Some(Value::Number(actual)) = book.cell(0, 2, 1).unwrap().value else {
        panic!("expected numeric result")
    };
    assert!((actual - 10000.).abs() < 1e-9);
}

#[test]
fn structural_edits_preserve_the_starting_value_of_circular_valuations() {
    let source = include_bytes!("../fixtures/iterative-equity.xlsx");
    for (columns, start, delta, row, column) in [
        (false, 9, 1, 3, 1),
        (false, 9, -1, 3, 1),
        (true, 9, 1, 3, 1),
        (true, 9, -1, 3, 1),
        (false, 0, 1, 4, 1),
        (true, 0, 1, 3, 2),
        (true, 0, -1, 3, 0),
    ] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "1000", "import");
        book.edit_axis(0, columns, start, delta, LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        for book in [&book, &reopened] {
            for row in [row, row + 1] {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    "1000",
                    "columns={columns}, start={start}, delta={delta}, row={row}"
                );
            }
        }
    }
}

#[test]
fn structural_edits_still_recalculate_formulas_and_deleted_references() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "7"), (0, 1, 0, "=A1+ROW()")], LIMIT)
        .unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 0, LIMIT).unwrap(), "10");
    book.edit_axis(0, false, 1, -1, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "#REF!");
}
