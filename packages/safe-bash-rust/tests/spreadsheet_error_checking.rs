use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn ignored(book: &Spreadsheet, flag: &str, r: usize, c: usize) -> bool {
    book.sheets[0]
        .ignored_errors
        .iter()
        .flatten()
        .any(|rule| rule.suppresses(flag, r, c))
}
#[test]
fn exceptions_are_sparse_idempotent_and_can_be_restored_in_a_subrange() {
    let mut b = Spreadsheet::new();
    assert!(
        b.set_error_checking(
            0,
            "numberStoredAsText",
            &[[0, 0, 1_048_575, 16_383]],
            true,
            LIMIT
        )
        .unwrap()
    );
    let before = b.to_json();
    assert!(
        !b.set_error_checking(0, "numberStoredAsText", &[[2, 2, 5, 5]], true, LIMIT)
            .unwrap()
    );
    assert_eq!(b.to_json(), before);
    assert!(
        b.set_error_checking(0, "numberStoredAsText", &[[2, 2, 5, 5]], false, LIMIT)
            .unwrap()
    );
    assert!(!ignored(&b, "numberStoredAsText", 3, 3));
    for (r, c) in [(0, 0), (1, 3), (3, 1), (6, 3), (3, 6), (1_048_575, 16_383)] {
        assert!(ignored(&b, "numberStoredAsText", r, c));
    }
    assert_eq!(
        b.sheets[0].ignored_errors.as_ref().unwrap()[0].ranges.len(),
        4
    );
    let reopened = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(!ignored(&reopened, "numberStoredAsText", 3, 3));
    assert!(ignored(&reopened, "numberStoredAsText", 6, 3));
}
#[test]
fn restoring_one_flag_keeps_other_warnings_and_cell_content() {
    let mut b = Spreadsheet::new();
    b.edit(&[(0, 0, 0, "'00123")], LIMIT).unwrap();
    let cell = b.sheets[0].cells[&(0, 0)].to_json();
    b.set_error_checking(0, "numberStoredAsText", &[[0, 0, 3, 3]], true, LIMIT)
        .unwrap();
    b.sheets[0].ignored_errors.as_mut().unwrap()[0]
        .flags
        .insert("formula".into(), true);
    b.set_error_checking(0, "numberStoredAsText", &[[1, 1, 2, 2]], false, LIMIT)
        .unwrap();
    assert!(ignored(&b, "formula", 1, 1));
    assert!(!ignored(&b, "numberStoredAsText", 1, 1));
    assert!(ignored(&b, "numberStoredAsText", 0, 0));
    assert_eq!(b.sheets[0].cells[&(0, 0)].to_json(), cell);
}
#[test]
fn invalid_requests_and_exhausted_work_are_atomic() {
    let mut b = Spreadsheet::new();
    let before = b.to_json();
    for (sheet, flag, ranges, limit) in [
        (0, "unknown", vec![[0, 0, 0, 0]], LIMIT),
        (1, "formula", vec![[0, 0, 0, 0]], LIMIT),
        (0, "formula", vec![[2, 0, 1, 0]], LIMIT),
        (0, "formula", vec![[0, 0, 0, 16_384]], LIMIT),
        (0, "formula", vec![[0, 0, 0, 0]], 0),
    ] {
        assert!(
            b.set_error_checking(sheet, flag, &ranges, true, limit)
                .is_err()
        );
        assert_eq!(b.to_json(), before);
    }
}

#[test]
fn host_rule_identities_survive_json_without_invalidating_the_original_excel() {
    let mut b = Spreadsheet::new();
    b.set_error_checking(0, "formula", &[[1, 1, 3, 3]], true, LIMIT)
        .unwrap();
    let bytes = b.export_xlsx(LIMIT).unwrap();
    let mut b = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    b.sheets[0].ignored_errors.as_mut().unwrap()[0].uid = Some("rule-a".into());
    assert!(b.has_unchanged_xlsx());
    assert_eq!(b.export_xlsx(LIMIT).unwrap(), bytes);
    let mut b = Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap();
    assert_eq!(
        b.sheets[0].ignored_errors.as_ref().unwrap()[0]
            .uid
            .as_deref(),
        Some("rule-a")
    );
    b.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    assert_eq!(
        b.sheets[0].ignored_errors.as_ref().unwrap()[0]
            .uid
            .as_deref(),
        Some("rule-a")
    );
    let before = b.to_json();
    assert!(
        b.set_error_checking(0, "formula", &[[1, 1, 3, 3]], false, 32)
            .is_err()
    );
    assert_eq!(b.to_json(), before);
}
