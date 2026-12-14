use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control.xlsx");

#[test]
fn original_checkbox_has_its_caption_position_and_state() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 1);
    let c = &controls[0];
    assert_eq!(c.id, "_x0000_s1025");
    assert_eq!(c.label, "Check Box 1");
    assert_eq!(c.checked, Some(false));
    assert_eq!(c.bounds, [86., 63., 136., 58.]);
    assert!(c.enabled);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), FIXTURE);
}

#[test]
fn checkbox_toggles_survive_native_and_excel_reopening_without_changing_resources() {
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    for checked in [true, false] {
        let graph = book.sheets[0].controls.as_ref().unwrap().clone();
        book.set_form_checkbox(0, "_x0000_s1025", checked, LIMIT)
            .unwrap();
        assert_eq!(
            book.form_checkboxes(0, LIMIT).unwrap()[0].checked,
            Some(checked)
        );
        assert!(std::sync::Arc::ptr_eq(
            book.sheets[0].controls.as_ref().unwrap(),
            &graph
        ));
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let exported = book.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&exported).unwrap();
        let vml = parts.iter().find(|p| p.name.ends_with(".vml")).unwrap();
        assert!(
            String::from_utf8_lossy(&vml.content)
                .contains(&format!("<x:Checked>{}</x:Checked>", u8::from(checked)))
        );
        let props = parts
            .iter()
            .find(|p| String::from_utf8_lossy(&p.content).contains("<formControlPr"))
            .unwrap();
        assert!(
            String::from_utf8_lossy(&props.content).contains(if checked {
                "checked=\"Checked\""
            } else {
                "checked=\"Unchecked\""
            })
        );
        book = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        assert_eq!(
            book.form_checkboxes(0, LIMIT).unwrap()[0].checked,
            Some(checked)
        );
    }
}

fn linked_fixture(link: &str) -> Vec<u8> {
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace(
            "</x:ClientData>",
            &format!("<x:FmlaLink>{link}</x:FmlaLink></x:ClientData>"),
        )
        .into_bytes();
    let props = parts
        .iter_mut()
        .find(|p| p.name.contains("ctrlProps/"))
        .unwrap();
    props.content = String::from_utf8(props.content.clone())
        .unwrap()
        .replace(" lockText=", &format!(" fmlaLink=\"{link}\" lockText="))
        .into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn linked_cells_drive_checkboxes_and_toggling_updates_formulas() {
    let mut book = Spreadsheet::import_xlsx(&linked_fixture("$A$10"), LIMIT).unwrap();
    book.edit(&[(0, 9, 1, "=IF(A10,42,0)")], LIMIT).unwrap();
    for checked in [true, false] {
        book.set_form_checkbox(0, "_x0000_s1025", checked, LIMIT)
            .unwrap();
        assert_eq!(
            book.display(0, 9, 0, LIMIT).unwrap(),
            if checked { "TRUE" } else { "FALSE" }
        );
        assert_eq!(
            book.display(0, 9, 1, LIMIT).unwrap(),
            if checked { "42" } else { "0" }
        );
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            reopened.form_checkboxes(0, LIMIT).unwrap()[0].checked,
            Some(checked)
        );
    }
    book.edit(&[(0, 9, 0, "TRUE")], LIMIT).unwrap();
    assert_eq!(
        book.form_checkboxes(0, LIMIT).unwrap()[0].checked,
        Some(true)
    );
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened.form_checkboxes(0, LIMIT).unwrap()[0].checked,
        Some(true)
    );
}

#[test]
fn invalid_links_and_unknown_controls_fail_without_changing_the_workbook() {
    for link in ["#REF!", "$A$1:$B$2", "1+1"] {
        let mut book = Spreadsheet::import_xlsx(&linked_fixture(link), LIMIT).unwrap();
        let before = book.to_json();
        let view = book.form_checkboxes(0, LIMIT).unwrap();
        assert!(!view[0].enabled);
        assert!(
            book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
                .is_err()
        );
        assert!(book.set_form_checkbox(0, "missing", true, LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn property_only_links_follow_structural_edits() {
    let mut parts = parse_zip_archive(&linked_fixture("$A$10")).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace("<x:FmlaLink>$A$10</x:FmlaLink>", "")
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let c = book.form_checkboxes(0, LIMIT).unwrap().remove(0);
    assert_eq!(c.target, Some((0, 10, 0)));
    book.set_form_checkbox(0, &c.id, true, LIMIT).unwrap();
    assert_eq!(book.display(0, 10, 0, LIMIT).unwrap(), "TRUE");
}

#[test]
fn named_links_and_reference_functions_use_the_existing_ast() {
    use safe_bash_rust::commands::spreadsheet::NamedExpression;
    for link in ["Flag", "INDEX(A10:A12,2)"] {
        let mut book = Spreadsheet::import_xlsx(&linked_fixture(link), LIMIT).unwrap();
        book.set_named_expression(
            None,
            NamedExpression {
                name: "Flag".into(),
                sheet: None,
                expression: "$A$11".into(),
                openformula: None,
                position: (0, 0, 0),
                compiled: None,
            },
            LIMIT,
        )
        .unwrap();
        assert_eq!(
            book.form_checkboxes(0, LIMIT).unwrap()[0].target,
            Some((0, 10, 0))
        );
        book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 10, 0, LIMIT).unwrap(), "TRUE");
    }
}

#[test]
fn failed_linked_edits_and_limits_leave_checkbox_and_cell_unchanged() {
    let mut book = Spreadsheet::import_xlsx(&linked_fixture("$A$10"), LIMIT).unwrap();
    book.merge_cells(0, &[[8, 0, 1, 2]], false, LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    assert!(book.set_form_checkbox(0, "_x0000_s1025", true, 32).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn disabled_controls_reject_changes_and_mixed_controls_retain_their_state() {
    for (xml, checked, enabled) in [
        ("<x:Checked>2</x:Checked>", None, true),
        ("<x:Disabled/>", Some(false), false),
    ] {
        let mut parts = parse_zip_archive(FIXTURE).unwrap();
        let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
        vml.content = String::from_utf8(vml.content.clone())
            .unwrap()
            .replace("</x:ClientData>", &format!("{xml}</x:ClientData>"))
            .into_bytes();
        let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        let before = book.to_json();
        let c = book.form_checkboxes(0, LIMIT).unwrap().remove(0);
        assert_eq!(c.checked, checked);
        assert_eq!(c.enabled, enabled);
        if enabled {
            book.set_form_checkbox(0, &c.id, true, LIMIT).unwrap();
            assert_eq!(
                book.form_checkboxes(0, LIMIT).unwrap()[0].checked,
                Some(true)
            );
        } else {
            assert!(book.set_form_checkbox(0, &c.id, true, LIMIT).is_err());
            assert_eq!(book.to_json(), before);
        }
    }
}

#[test]
fn original_libreoffice_captions_render_with_their_fonts_and_effects() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx"),
        LIMIT,
    )
    .unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    let svg = controls[0].render(&book, 0, [160., 23.], LIMIT).unwrap();
    assert!(svg.contains("All effects"));
    assert!(svg.contains("DejaVu Sans"));
    assert!(svg.contains("font-size=\"10.667\""));
    assert!(svg.contains("font-weight=\"700\""));
    assert!(svg.contains("font-style=\"italic\""));
    assert!(svg.to_ascii_lowercase().contains("#c9211e"));
    assert!(svg.contains("line-through"));
    assert!(!svg.contains("<script"));
    assert!(
        svg.contains("text[fill=\"#000000\"]"),
        "Black captions need automatic dark-mode contrast"
    );
}

#[test]
fn vml_only_captions_reuse_font_effects_and_escape_untrusted_text() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.sheets[0].drawing = None;
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    let svg = controls[0].render(&book, 0, [160., 23.], LIMIT).unwrap();
    for expected in [
        "All effects",
        "DejaVu Sans",
        "font-size=\"10.667\"",
        "font-weight=\"700\"",
        "font-style=\"italic\"",
        "#C9211E",
        "line-through",
        "underline",
    ] {
        assert!(svg.contains(expected), "Missing {expected}: {svg}");
    }
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace("Check\r\n   Box 1", "&lt;script&gt; &amp; Label")
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.sheets[0].drawing = None;
    let svg = book.form_checkboxes(0, LIMIT).unwrap()[0]
        .render(&book, 0, [300., 40.], LIMIT)
        .unwrap();
    assert!(svg.contains("&lt;script&gt;"));
    assert!(!svg.contains("<script>"));
}

#[test]
fn independent_checkbox_changes_survive_structure_and_native_reopening() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.set_form_checkbox(0, "_x0000_s1025", true, LIMIT)
        .unwrap();
    book.set_form_checkbox(0, "_x0000_s1026", true, LIMIT)
        .unwrap();
    book.set_form_checkbox(0, "_x0000_s1025", false, LIMIT)
        .unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let controls = book.form_checkboxes(0, LIMIT).unwrap();
    assert_eq!(
        controls.iter().map(|c| c.checked).collect::<Vec<_>>(),
        [Some(false), Some(true)]
    );
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened
            .form_checkboxes(0, LIMIT)
            .unwrap()
            .iter()
            .map(|c| c.checked)
            .collect::<Vec<_>>(),
        [Some(false), Some(true)]
    );
}

#[test]
fn spill_child_link_refuses_edits_and_render_is_bounded() {
    let mut book = Spreadsheet::import_xlsx(&linked_fixture("$A$10"), LIMIT).unwrap();
    book.edit(&[(0, 8, 0, "=SEQUENCE(3)")], LIMIT).unwrap();
    assert_eq!(
        book.form_checkboxes(0, LIMIT).unwrap()[0].checked,
        Some(true)
    );
    let before = book.to_json();
    assert!(
        book.set_form_checkbox(0, "_x0000_s1025", false, LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    let c = book.form_checkboxes(0, LIMIT).unwrap().remove(0);
    assert!(c.render(&book, 0, [160., 23.], 32).is_err());
    assert!(c.render(&book, 0, [f64::NAN, 23.], LIMIT).is_err());
}

#[test]
fn native_checkbox_state_cannot_reference_a_missing_control() {
    let mut book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    book.sheets[0]
        .control_state
        .as_mut()
        .unwrap()
        .checks
        .insert("missing".into(), Some(true));
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
}
