use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

const LIMIT: usize = 50_000_000;
const FINANCING: &[u8] = include_bytes!("fixtures/iterative-financing.xlsx");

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
