use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn query_boolean_labels_keep_logical_values_after_json_and_excel_reopening() {
    use safe_bash_rust::commands::spreadsheet::Value;
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "TRUE"),
            (0, 1, 0, "FALSE"),
            (
                0,
                0,
                3,
                "=QUERY(A1:A2,\"select A label A '' format A 'approved:denied'\",0)",
            ),
            (0, 0, 5, "=ISLOGICAL(D1)"),
            (0, 1, 5, "=IF(D2,7,9)"),
        ],
        LIMIT,
    )
    .unwrap();
    for row in 0..2 {
        book.sheets[0].cells.get_mut(&(row, 0)).unwrap().format = Some("0.00".into());
    }
    for restored in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, label, logical) in [(0, "approved", true), (1, "denied", false)] {
            assert_eq!(restored.display(0, row, 3, LIMIT).unwrap(), label);
            assert!(
                matches!(restored.cell(0, row, 3).unwrap().value, Some(Value::Bool(b)) if b == logical)
            );
            assert_eq!(
                restored.display(0, row, 0, LIMIT).unwrap(),
                if logical { "TRUE" } else { "FALSE" }
            );
        }
        assert_eq!(restored.display(0, 0, 5, LIMIT).unwrap(), "TRUE");
        assert_eq!(restored.display(0, 1, 5, LIMIT).unwrap(), "9");
    }
}
