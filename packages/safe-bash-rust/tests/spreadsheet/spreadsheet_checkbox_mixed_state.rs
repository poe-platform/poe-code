use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
#[test]
fn explicit_mixed_values_survive_json_excel_and_later_boolean_edits() {
    for bytes in [
        include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx").as_slice(),
        include_bytes!("../fixtures/checkbox-modern-only.xlsx").as_slice(),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let id = controls[0].id.clone();
        let mut properties = controls[0].properties();
        properties.link = None;
        book.edit_form_control_properties(0, &[(&id, &properties)], LIMIT)
            .unwrap();
        book.sheets[0]
            .control_state
            .as_mut()
            .unwrap()
            .checks
            .insert(id.clone(), None);
        for mut restored in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(restored.form_controls(0, LIMIT).unwrap()[0].checked, None);
            restored.set_form_checkbox(0, &id, true, LIMIT).unwrap();
            assert_eq!(
                restored.form_controls(0, LIMIT).unwrap()[0].checked,
                Some(true)
            );
        }
    }
}
#[test]
fn linked_cells_take_precedence_over_stored_mixed_values() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/checkbox-modern-only.xlsx"), LIMIT)
            .unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let id = controls[0].id.clone();
    let mut properties = controls[0].properties();
    properties.link = Some("Z3".into());
    book.edit_form_control_properties(0, &[(&id, &properties)], LIMIT)
        .unwrap();
    book.sheets[0]
        .control_state
        .as_mut()
        .unwrap()
        .checks
        .insert(id, None);
    book.edit(&[(0, 2, 25, "TRUE")], LIMIT).unwrap();
    assert_eq!(book.form_controls(0, LIMIT).unwrap()[0].checked, Some(true));
}
