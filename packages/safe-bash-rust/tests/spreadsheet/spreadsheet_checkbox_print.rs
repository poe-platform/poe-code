use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingCoordinates, Spreadsheet},
};
use std::collections::BTreeSet;
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control.xlsx");

fn fixture() -> Vec<u8> {
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    sheet.content = String::from_utf8(sheet.content.clone())
        .unwrap()
        .replace("<c r=\"A1\"><v>1</v></c>", "")
        .into_bytes();
    serialize_zip_archive(&parts)
}
fn range(book: &Spreadsheet) -> Option<[usize; 4]> {
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [
            sheet.default_column_width.unwrap_or(48.),
            sheet.default_row_height.unwrap_or(15.),
        ],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    book.print_range(0, &coordinates, LIMIT).unwrap()
}
#[test]
fn checkbox_only_worksheet_has_a_printable_range() {
    let book = Spreadsheet::import_xlsx(&fixture(), LIMIT).unwrap();
    assert!(book.sheets[0].cells.is_empty());
    assert_eq!(range(&book), Some([3, 1, 6, 3]));
}

fn flags(style: &str, legacy_print: &str, modern_print: Option<bool>) -> Vec<u8> {
    let mut parts = parse_zip_archive(&fixture()).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace(
            "mso-wrap-style:tight",
            &format!("mso-wrap-style:tight;{style}"),
        )
        .replace("</x:ClientData>", &format!("{legacy_print}</x:ClientData>"))
        .into_bytes();
    if let Some(print) = modern_print {
        let sheet = parts
            .iter_mut()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        sheet.content = String::from_utf8(sheet.content.clone())
            .unwrap()
            .replace(
                "<controlPr ",
                &format!("<controlPr print=\"{}\" ", u8::from(print)),
            )
            .into_bytes();
    }
    serialize_zip_archive(&parts)
}

#[test]
fn hidden_controls_keep_their_content_without_creating_print_pages() {
    for style in [
        "visibility:hidden",
        " VISIBILITY : hidden ",
        "visibility:visible;visibility:hidden",
    ] {
        let bytes = flags(style, "", None);
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let control = book.form_checkboxes(0, LIMIT).unwrap().remove(0);
        assert!(!control.visible);
        assert!(control.printable);
        assert_eq!(range(&book), None);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
    let book = Spreadsheet::import_xlsx(
        &flags("visibility:hidden;visibility:visible", "", None),
        LIMIT,
    )
    .unwrap();
    assert!(book.form_checkboxes(0, LIMIT).unwrap()[0].visible);
    assert!(range(&book).is_some());
}

#[test]
fn legacy_and_modern_print_settings_are_independent_of_visibility() {
    for (legacy, modern, printed) in [
        ("", None, true),
        ("<x:PrintObject/>", None, true),
        ("<x:PrintObject>False</x:PrintObject>", None, false),
        ("<x:PrintObject>0</x:PrintObject>", None, false),
        ("", Some(false), false),
        ("<x:PrintObject>True</x:PrintObject>", Some(false), false),
        ("<x:PrintObject>False</x:PrintObject>", Some(true), true),
    ] {
        let bytes = flags("", legacy, modern);
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let control = book.form_checkboxes(0, LIMIT).unwrap().remove(0);
        assert!(control.visible);
        assert_eq!(control.printable, printed);
        assert_eq!(range(&book).is_some(), printed);
        let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(range(&reopened).is_some(), printed);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn checkbox_print_measurement_is_read_only_and_obeys_its_budget() {
    let mut book = Spreadsheet::import_xlsx(&fixture(), LIMIT).unwrap();
    book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
        .unwrap();
    let before = book.to_json();
    assert!(range(&book).is_some());
    assert_eq!(book.to_json(), before);
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [48., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    assert!(book.print_range(0, &coordinates, 1).is_err());
    assert_eq!(book.to_json(), before);
}
