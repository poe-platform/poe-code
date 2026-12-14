use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingCoordinates, Spreadsheet},
};
use std::collections::BTreeSet;
const LIMIT: usize = 64 * 1024 * 1024;
// Derived from LibreOffice's checkbox-form-control-font.xlsx by removing the
// legacyDrawing reference, VML relationships and VML part only. The modern
// controls, captions, styles and anchors retain the original producer's XML.
const FIXTURE: &[u8] = include_bytes!("../fixtures/checkbox-modern-only.xlsx");

#[test]
fn modern_controls_use_their_own_anchors_captions_and_states() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    assert!(book.sheets[0].legacy_drawing.is_none());
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    for (control, label) in controls.iter().zip(["All effects", "Underlined"]) {
        assert_eq!(control.label, label);
        assert_eq!(control.checked, Some(false));
        assert!(control.enabled && control.visible && control.printable);
        let svg = control.render(&book, 0, [180., 40.], LIMIT).unwrap();
        assert!(svg.contains(label));
    }
    assert_eq!(controls[0].bounds, [13., 6., 160., 23.]);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), FIXTURE);
}

#[test]
fn modern_checkbox_edits_reopen_in_json_and_excel_without_adding_vml() {
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
        .unwrap();
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&bytes).unwrap();
    assert!(!parts.iter().any(|p| p.name.ends_with(".vml")));
    assert!(parts.iter().any(|p| {
        let xml = String::from_utf8_lossy(&p.content);
        xml.contains("<formControlPr") && xml.contains("checked=\"Checked\"")
    }));
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let controls = reopened.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls[0].checked, Some(true));
    assert_eq!(controls[1].checked, Some(false));
}

fn modified(part: &str, before: &str, after: &str) -> Vec<u8> {
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let xml = parts.iter_mut().find(|p| p.name == part).unwrap();
    let source = String::from_utf8(xml.content.clone()).unwrap();
    assert!(source.contains(before));
    xml.content = source.replace(before, after).into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn modern_linked_controls_follow_ast_references_and_structural_edits() {
    let bytes = modified(
        "xl/ctrlProps/ctrlProp1.xml",
        " lockText=",
        " fmlaLink=\"$A$10\" lockText=",
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls[0].target, Some((0, 11, 0)));
    assert_eq!(controls[0].bounds[1], 46.);
    book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 11, 0, LIMIT).unwrap(), "TRUE");
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let controls = reopened.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls[0].target, Some((0, 11, 0)));
    assert_eq!(controls[0].checked, Some(true));
    assert_eq!(controls[0].bounds[1], 46.);
}

fn printable(book: &Spreadsheet) -> Option<[usize; 4]> {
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
fn modern_control_flags_apply_to_interaction_and_printing() {
    let normal = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    assert!(printable(&normal).is_some());
    let bytes = modified(
        "xl/worksheets/sheet1.xml",
        "<controlPr ",
        "<controlPr disabled=\"1\" print=\"0\" ",
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let before = book.to_json();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    assert!(
        controls
            .iter()
            .all(|c| c.visible && !c.enabled && !c.printable)
    );
    assert!(
        book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
            .is_err()
    );
    assert_eq!(printable(&book), None);
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn modern_captions_do_not_require_legacy_compatibility_ids() {
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let mut xml = String::from_utf8(drawing.content.clone()).unwrap();
    for id in [1025, 1026] {
        xml = xml.replace(&format!("<a14:compatExt spid=\"_x0000_s{id}\"/>"), "");
    }
    assert!(!xml.contains("compatExt"));
    drawing.content = xml.into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    for (control, label) in controls.iter().zip(["All effects", "Underlined"]) {
        assert_eq!(control.label, label);
        assert!(
            control
                .render(&book, 0, [180., 40.], LIMIT)
                .unwrap()
                .contains(label)
        );
    }
}

#[test]
fn controls_without_a_caption_drawing_still_render_and_remain_bounded() {
    let bytes = modified("xl/worksheets/sheet1.xml", "<drawing r:id=\"rId1\"/>", "");
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    assert_eq!(controls[0].label, "Check Box 1");
    assert!(
        controls[0]
            .render(&book, 0, [180., 40.], LIMIT)
            .unwrap()
            .contains("form-checkbox")
    );
    let before = book.to_json();
    assert!(book.form_checkboxes(0, 1).is_err());
    assert!(book.set_form_checkbox(0, &controls[0].id, true, 1).is_err());
    assert_eq!(book.to_json(), before);
}
