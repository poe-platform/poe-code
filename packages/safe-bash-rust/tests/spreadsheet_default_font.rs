use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Style};
use std::sync::Arc;
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn partial_fonts_inherit_the_workbook_font_during_excel_export() {
    let mut book = Spreadsheet::new();
    book.options.default_style = Some(Arc::new(Style {
        family: "Arial".into(),
        font: vec![("Unit", "9".into())],
        ..Default::default()
    }));
    book.edit(
        &[
            (0, 0, 0, "plain"),
            (0, 0, 1, "bold"),
            (0, 0, 2, "large"),
            (0, 0, 3, "serif"),
            (0, 0, 4, "custom"),
        ],
        LIMIT,
    )
    .unwrap();
    for (column, style) in [
        (
            1,
            Style {
                font: vec![("Bold", "1".into())],
                ..Default::default()
            },
        ),
        (
            2,
            Style {
                font: vec![("Unit", "14".into())],
                ..Default::default()
            },
        ),
        (
            3,
            Style {
                family: "Georgia".into(),
                ..Default::default()
            },
        ),
        (
            4,
            Style {
                family: "Courier New".into(),
                font: vec![("Unit", "15".into())],
                ..Default::default()
            },
        ),
    ] {
        book.sheets[0].cells.get_mut(&(0, column)).unwrap().style = Some(Arc::new(style));
    }
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for (column, (family, size)) in [
        ("Arial", "9"),
        ("Arial", "9"),
        ("Arial", "14"),
        ("Georgia", "9"),
        ("Courier New", "15"),
    ]
    .into_iter()
    .enumerate()
    {
        let style = reopened.cell_style(0, 0, column).unwrap();
        assert_eq!(style.family, family, "column {column}");
        assert_eq!(
            style.font.iter().find(|(k, _)| *k == "Unit").unwrap().1,
            size,
            "column {column}"
        );
    }
}
