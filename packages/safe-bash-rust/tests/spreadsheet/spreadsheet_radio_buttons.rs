//! Group assertions adapted from LibreOffice testActiveXOptionButtonGroup,
//! sc/qa/unit/subsequent_filters_test4.cxx at d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a.
//! Fixture is the unchanged sc/qa/unit/data/xlsx/tdf111980_radioButtons.xlsx.
//! LibreOffice contributors, MPL-2.0 (src/commands/spreadsheet/LICENSE.LibreOffice).
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/libreoffice-radio-buttons.xlsx");

#[test]
fn original_libreoffice_form_radios_use_full_containment_and_exclude_activex() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let controls = book
        .form_controls(0, LIMIT)
        .unwrap()
        .into_iter()
        .filter(|c| c.radio.is_some())
        .collect::<Vec<_>>();
    assert_eq!(controls.len(), 5);
    assert!(book.form_checkboxes(0, LIMIT).unwrap().is_empty());
    assert_eq!(
        controls
            .iter()
            .map(|c| c.label.as_str())
            .collect::<Vec<_>>(),
        [
            "Form button1",
            "Form button2",
            "Form groupbox1",
            "Form groupbox2",
            "Form outside groupbox3"
        ]
    );
    let groups = controls
        .iter()
        .map(|c| c.radio.as_ref().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(groups[0].id, groups[1].id);
    assert_eq!(groups[2].id, groups[3].id);
    assert_ne!(groups[0].id, groups[2].id);
    assert_eq!(groups[0].id, groups[4].id);
    assert_eq!(
        groups.iter().map(|g| g.index).collect::<Vec<_>>(),
        [1, 2, 1, 2, 3]
    );
    assert_eq!(
        controls.iter().map(|c| c.checked).collect::<Vec<_>>(),
        [
            Some(true),
            Some(false),
            Some(false),
            Some(true),
            Some(false)
        ]
    );
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), FIXTURE);
}

#[test]
fn selecting_radios_is_exclusive_and_survives_json_and_excel_reopening() {
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    for id in ["_x0000_s1030", "_x0000_s1034", "_x0000_s1032"] {
        book.select_form_radio(0, id, LIMIT).unwrap();
        let controls = book
            .form_controls(0, LIMIT)
            .unwrap()
            .into_iter()
            .filter(|c| c.radio.is_some())
            .collect::<Vec<_>>();
        let selected = controls.iter().find(|c| c.id == id).unwrap();
        assert_eq!(selected.checked, Some(true));
        assert_eq!(
            controls.iter().filter(|c| c.checked == Some(true)).count(),
            2
        );
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let exported = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        let controls = book
            .form_controls(0, LIMIT)
            .unwrap()
            .into_iter()
            .filter(|c| c.radio.is_some())
            .collect::<Vec<_>>();
        assert_eq!(
            controls.iter().find(|c| c.id == id).unwrap().checked,
            Some(true)
        );
        assert_eq!(
            controls.iter().filter(|c| c.checked == Some(true)).count(),
            2
        );
    }
}

fn linked_fixture(link: &str) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replacen(
            "<x:FirstButton/>",
            &format!("<x:FirstButton/><x:FmlaLink>{link}</x:FmlaLink>"),
            1,
        )
        .into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn group_link_is_shared_and_uses_numeric_selection_and_formula_recalculation() {
    let mut book = Spreadsheet::import_xlsx(&linked_fixture("$A$20"), LIMIT).unwrap();
    book.edit(&[(0, 19, 1, "=A20*10")], LIMIT).unwrap();
    for (id, index) in [("_x0000_s1030", 2), ("_x0000_s1034", 3)] {
        book.select_form_radio(0, id, LIMIT).unwrap();
        assert_eq!(book.display(0, 19, 0, LIMIT).unwrap(), index.to_string());
        assert_eq!(
            book.display(0, 19, 1, LIMIT).unwrap(),
            (index * 10).to_string()
        );
        let controls = book
            .form_controls(0, LIMIT)
            .unwrap()
            .into_iter()
            .filter(|c| c.radio.is_some())
            .collect::<Vec<_>>();
        assert_eq!(
            controls.iter().find(|c| c.id == id).unwrap().target,
            Some((0, 19, 0))
        );
        assert_eq!(
            controls.iter().filter(|c| c.checked == Some(true)).count(),
            2
        );
    }
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let controls = book
        .form_controls(0, LIMIT)
        .unwrap()
        .into_iter()
        .filter(|c| c.radio.is_some())
        .collect::<Vec<_>>();
    assert_eq!(controls[0].target, Some((0, 20, 0)));
    book.select_form_radio(0, "_x0000_s1029", LIMIT).unwrap();
    assert_eq!(book.display(0, 20, 0, LIMIT).unwrap(), "1");
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened.form_controls(0, LIMIT).unwrap()[0].checked,
        Some(true)
    );
}

#[test]
fn invalid_links_and_budget_failures_do_not_mutate() {
    for link in ["#REF!", "$A$1:$B$2", "1+1"] {
        let mut book = Spreadsheet::import_xlsx(&linked_fixture(link), LIMIT).unwrap();
        let before = book.to_json();
        assert!(!book.form_controls(0, LIMIT).unwrap()[1].enabled);
        assert!(book.select_form_radio(0, "_x0000_s1030", LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let before = book.to_json();
    assert!(book.select_form_radio(0, "_x0000_s1030", 32).is_err());
    assert!(book.select_form_radio(0, "missing", LIMIT).is_err());
    assert!(
        book.set_form_checkbox(0, "_x0000_s1030", false, LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn radio_captions_render_with_circular_selection_marks() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let controls = book
        .form_controls(0, LIMIT)
        .unwrap()
        .into_iter()
        .filter(|c| c.radio.is_some())
        .collect::<Vec<_>>();
    let svg = controls[0].render(&book, 0, [220., 24.], LIMIT).unwrap();
    assert!(svg.contains("Form button1"));
    assert_eq!(svg.matches("<circle").count(), 2);
    assert!(!svg.contains("<script"));
    assert_eq!(
        controls[1]
            .render(&book, 0, [220., 24.], LIMIT)
            .unwrap()
            .matches("<circle")
            .count(),
        1
    );
}

#[test]
fn modern_radios_work_without_vml_and_preserve_activex_parts_in_legacy_files() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/checkbox-modern-only.xlsx")).unwrap();
    for part in &mut parts {
        if part.name.contains("ctrlProps/") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("objectType=\"CheckBox\"", "objectType=\"Radio\"")
                .into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let controls = book
        .form_controls(0, LIMIT)
        .unwrap()
        .into_iter()
        .filter(|c| c.radio.is_some())
        .collect::<Vec<_>>();
    assert_eq!(controls.len(), 2);
    assert!(controls.iter().all(|c| c.radio.is_some()));
    let id = controls[1].id.clone();
    book.select_form_radio(0, &id, LIMIT).unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    assert!(
        !parse_zip_archive(&bytes)
            .unwrap()
            .iter()
            .any(|p| p.name.ends_with(".vml"))
    );
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(
        reopened.form_controls(0, LIMIT).unwrap()[1].checked,
        Some(true)
    );

    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    book.select_form_radio(0, "_x0000_s1030", LIMIT).unwrap();
    let original = parse_zip_archive(FIXTURE).unwrap();
    let output = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let active = original
        .iter()
        .filter(|p| p.name.starts_with("xl/activeX/") && !p.name.ends_with(".rels"))
        .collect::<Vec<_>>();
    assert!(!active.is_empty());
    for part in active {
        // Export relocates retained resources and rewrites relationships.
        assert!(
            output.iter().any(|p| p.content == part.content),
            "Lost ActiveX resource {}",
            part.name
        );
    }
}

#[test]
fn invalid_native_selections_are_rejected_and_spill_cells_are_not_overwritten() {
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    book.sheets[0]
        .control_state
        .as_mut()
        .unwrap()
        .radios
        .insert("default".into(), "missing".into());
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
    let mut book = Spreadsheet::import_xlsx(&linked_fixture("$A$20"), LIMIT).unwrap();
    book.edit(&[(0, 18, 0, "=SEQUENCE(3)")], LIMIT).unwrap();
    let before = book.to_json();
    assert!(book.select_form_radio(0, "_x0000_s1034", LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}
