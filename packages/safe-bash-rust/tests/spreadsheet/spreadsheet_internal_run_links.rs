use safe_bash_rust::commands::spreadsheet::{NamedExpression, Spreadsheet, TextRun};
use std::sync::Arc;

const LIMIT: usize = 32 * 1024 * 1024;
fn workbook(destination: &str) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.add_sheet("Targets").unwrap();
    book.edit(&[(0, 0, 0, "Target External"), (1, 0, 0, "Value")], LIMIT)
        .unwrap();
    let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
    cell.rich_text = Some(Arc::new(vec![
        TextRun {
            text: "Target".into(),
            attributes: Arc::new(vec![
                ("href", destination.into()),
                ("bold", "1".into()),
                ("link-tooltip", "Details".into()),
            ]),
        },
        TextRun {
            text: " External".into(),
            attributes: Arc::new(vec![(
                "href",
                "https://example.com/report#Targets!A1".into(),
            )]),
        },
    ]));
    book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
        .unwrap();
    book
}
fn target(book: &Spreadsheet) -> String {
    let cell = book.cell(0, 0, 0).unwrap();
    let runs = cell.rich_text.as_ref().unwrap();
    assert_eq!(runs[0].text, "Target");
    assert!(
        runs[0]
            .attributes
            .iter()
            .any(|(k, v)| *k == "bold" && v == "1")
    );
    assert!(
        runs[0]
            .attributes
            .iter()
            .any(|(k, v)| *k == "link-tooltip" && v == "Details")
    );
    assert_eq!(
        runs[1].attributes[0].1,
        "https://example.com/report#Targets!A1"
    );
    runs[0]
        .attributes
        .iter()
        .find(|(k, _)| *k == "href")
        .unwrap()
        .1
        .clone()
}
fn round_trip(book: &Spreadsheet, expected: &str) {
    let saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(target(&saved), expected);
    let saved = Spreadsheet::import_xlsx(&saved.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(target(&saved), expected);
}
#[test]
fn text_run_destinations_follow_sheet_and_grid_changes() {
    let mut book = workbook("#Targets!A1:B2");
    book.rename_sheet(1, "Manager's forecast", LIMIT).unwrap();
    assert_eq!(target(&book), "#'Manager''s forecast'!A1:B2");
    book.edit_axis(1, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(1, true, 0, 3, LIMIT).unwrap();
    assert_eq!(target(&book), "#'Manager''s forecast'!D3:E4");
    round_trip(&book, "#'Manager''s forecast'!D3:E4");
}
#[test]
fn deleted_text_run_destinations_stay_broken_after_reopening() {
    for sheet in [false, true] {
        let mut book = workbook("#Targets!A1:B2");
        if sheet {
            book.delete_sheet(1, LIMIT).unwrap();
        } else {
            book.edit_axis(1, false, 0, -2, LIMIT).unwrap();
        }
        let expected = target(&book);
        assert!(expected.contains("#REF!"), "{expected}");
        round_trip(&book, &expected);
    }
}
#[test]
fn text_run_names_keep_their_scope_through_rename_and_deletion() {
    for scope in [None, Some(0)] {
        let mut book = workbook("#Destination");
        let definition = |name: &str| NamedExpression {
            name: name.into(),
            sheet: scope,
            expression: "Targets!$A$1:$B$2".into(),
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        };
        book.set_named_expression(None, definition("Destination"), LIMIT)
            .unwrap();
        book.set_named_expression(Some(0), definition("Renamed"), LIMIT)
            .unwrap();
        assert_eq!(target(&book), "#Renamed");
        round_trip(&book, "#Renamed");
        book.remove_named_expression(0, LIMIT).unwrap();
        assert_eq!(target(&book), "##REF!");
        book.set_named_expression(None, definition("Renamed"), LIMIT)
            .unwrap();
        round_trip(&book, "##REF!");
    }
}
#[test]
fn failed_structural_edits_leave_link_runs_unchanged() {
    let mut book = workbook("#Targets!A1:B2");
    let before = book.to_json();
    assert!(book.rename_sheet(1, "Renamed", 64).is_err());
    assert_eq!(book.to_json(), before);
    assert!(book.edit_axis(1, false, 0, 1, 64).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn expanding_link_targets_past_the_storage_limit_is_atomic() {
    let destination = format!("#{}", vec!["Targets!A1"; 500].join("+"));
    let mut book = workbook(&destination);
    let before = book.to_json();
    assert!(
        book.rename_sheet(1, "Very long renamed destination", LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
