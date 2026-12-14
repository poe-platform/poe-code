use safe_bash_rust::commands::spreadsheet::{Axis, Spreadsheet, Style};
use std::sync::Arc;

#[test]
fn reopening_shares_inline_styles_without_adding_authored_definitions() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Second").unwrap();
    book.edit(&[(0, 0, 0, "3"), (0, 0, 1, "5"), (1, 0, 0, "7")], 1_000_000)
        .unwrap();
    let style = Style {
        family: "Arial".into(),
        ..Style::default()
    };
    for sheet in &mut book.sheets {
        for cell in sheet.cells.values_mut() {
            cell.style = Some(Arc::new(style.clone()));
        }
        sheet.rows.insert(
            0,
            Axis {
                style: Some(Arc::new(style.clone())),
                ..Axis::default()
            },
        );
        sheet.columns.insert(
            0,
            Axis {
                style: Some(Arc::new(style.clone())),
                ..Axis::default()
            },
        );
    }
    let document = book.to_json();
    let mut reopened = Spreadsheet::from_json(&document, 10_000_000).unwrap();
    assert!(reopened.options.styles.is_empty());
    assert_eq!(reopened.to_json(), document);
    let first = reopened.sheets[0].cells[&(0, 0)]
        .style
        .as_ref()
        .unwrap()
        .clone();
    for sheet in &reopened.sheets {
        for other in sheet.cells.values().filter_map(|c| c.style.as_ref()).chain(
            sheet
                .rows
                .values()
                .chain(sheet.columns.values())
                .filter_map(|a| a.style.as_ref()),
        ) {
            assert!(
                Arc::ptr_eq(&first, other),
                "Repeated inline styles should share their allocation"
            );
        }
    }
    Arc::make_mut(
        reopened.sheets[0]
            .cells
            .get_mut(&(0, 0))
            .unwrap()
            .style
            .as_mut()
            .unwrap(),
    )
    .family = "Times".into();
    assert_eq!(
        reopened.sheets[0].cells[&(0, 1)]
            .style
            .as_ref()
            .unwrap()
            .family,
        "Arial"
    );
    assert_eq!(
        reopened.sheets[1].columns[&0]
            .style
            .as_ref()
            .unwrap()
            .family,
        "Arial"
    );
    assert!(reopened.options.styles.is_empty());
}
