//! The unchanged LibreOffice tdf111980 fixture also contains an Excel form group box.
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/libreoffice-radio-buttons.xlsx");

#[test]
fn imported_group_box_has_its_own_caption_border_and_bounds() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let group = controls
        .iter()
        .find(|c| c.id == "_x0000_s1031")
        .expect("group box must render");
    assert_eq!(group.label, "Group Box 7");
    for (actual, expected) in group.bounds.into_iter().zip([588., 10., 279., 117.]) {
        assert!((actual - expected).abs() < 0.01, "{actual} != {expected}");
    }
    let svg = group.render(&book, 0, [279., 117.], LIMIT).unwrap();
    assert!(svg.contains("Group Box 7"));
    assert!(svg.contains("class=\"form-group-box\""));
    assert!(svg.contains("<path"));
    assert!(!svg.contains("<circle"));
    assert!(book.form_checkboxes(0, LIMIT).unwrap().is_empty());
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), FIXTURE);
}

fn fixture(empty: bool, hidden: bool, printable: bool) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let part = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    let mut xml = String::from_utf8(part.content.clone()).unwrap();
    if empty {
        xml = xml.replace("ObjectType=\"Radio\"", "ObjectType=\"Button\"");
    }
    xml = xml.replace(
        "<x:ClientData ObjectType=\"GBox\">",
        &format!("<x:ClientData ObjectType=\"GBox\"><x:PrintObject>{printable}</x:PrintObject>"),
    );
    if hidden {
        xml = xml.replace("margin-left:441pt", "visibility:hidden;margin-left:441pt");
    }
    part.content = xml.into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn empty_group_boxes_keep_visibility_print_settings_and_survive_edits() {
    for (hidden, printable) in [(false, true), (true, true), (false, false)] {
        let bytes = fixture(true, hidden, printable);
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls.len(), 1);
        assert_eq!(controls[0].visible, !hidden);
        assert_eq!(controls[0].printable, printable);
        let original = book.to_json();
        assert!(
            book.set_form_checkbox(0, "_x0000_s1031", true, LIMIT)
                .is_err()
        );
        assert!(book.select_form_radio(0, "_x0000_s1031", LIMIT).is_err());
        assert_eq!(book.to_json(), original);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
        let after = book.form_controls(0, LIMIT).unwrap()[0].bounds;
        assert!(after[1] > controls[0].bounds[1]);
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        let group = book.form_controls(0, LIMIT).unwrap().remove(0);
        assert_eq!(group.label, "Group Box 7");
        assert_eq!(group.visible, !hidden);
        assert_eq!(group.printable, printable);
        assert_eq!(group.bounds, after);
    }
}

#[test]
fn modern_group_boxes_render_without_legacy_vml() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/checkbox-modern-only.xlsx")).unwrap();
    for part in &mut parts {
        if part.name.contains("ctrlProps/") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("objectType=\"CheckBox\"", "objectType=\"GroupBox\"")
                .into_bytes();
        }
    }
    let bytes = serialize_zip_archive(&parts);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    assert!(book.form_checkboxes(0, LIMIT).unwrap().is_empty());
    for group in &controls {
        let svg = group.render(&book, 0, [240., 100.], LIMIT).unwrap();
        assert!(svg.contains("class=\"form-group-box\""));
        assert!(svg.contains(&group.label));
        assert!(!svg.contains("<circle"));
        assert!(book.set_form_checkbox(0, &group.id, true, LIMIT).is_err());
    }
    book.edit(&[(0, 30, 0, "edited")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(reopened.form_controls(0, LIMIT).unwrap().len(), 2);
    assert!(reopened.form_checkboxes(0, LIMIT).unwrap().is_empty());
}

#[test]
fn group_boxes_extend_the_print_area_only_when_visible_and_printable() {
    use safe_bash_rust::commands::spreadsheet::DrawingCoordinates;
    for (hidden, printable) in [(false, true), (true, true), (false, false)] {
        let mut book = Spreadsheet::import_xlsx(&fixture(true, hidden, printable), LIMIT).unwrap();
        book.sheets[0].drawing = None;
        book.sheets[0].cells.clear();
        let source = &book.sheets[0];
        let coordinates = DrawingCoordinates::new(
            &source.columns,
            &source.rows,
            [48., 15.],
            &Default::default(),
            &mut { LIMIT },
        )
        .unwrap();
        assert_eq!(
            book.print_range(0, &coordinates, LIMIT).unwrap().is_some(),
            !hidden && printable
        );
    }
}

#[test]
fn group_box_caption_gap_uses_rich_text_metrics_and_rendering_is_bounded() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let part = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("Group\r\n   Box 7", "<b>Wide &amp; bold</b>")
        .replace("<x:NoThreeD/>", "")
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.sheets[0].drawing = None; // Exercise the authored VML rich caption.
    let group = book
        .form_controls(0, LIMIT)
        .unwrap()
        .into_iter()
        .find(|c| c.id == "_x0000_s1031")
        .unwrap();
    let before = book.to_json();
    let svg = group.render(&book, 0, [279., 117.], LIMIT).unwrap();
    assert!(svg.contains("Wide &amp; bold"), "{svg}");
    assert!(svg.contains("font-weight=\"700\""));
    assert!(svg.contains("translate(1 1)"));
    assert!(!svg.contains("<b>"));
    assert!(group.render(&book, 0, [279., 117.], 32).is_err());
    assert!(group.render(&book, 0, [f64::NAN, 117.], LIMIT).is_err());
    assert!(group.render(&book, 0, [0.1, 0.1], LIMIT).is_ok());
    assert_eq!(book.to_json(), before);
}

#[test]
fn composed_controls_do_not_share_caption_clipping_ids() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let mut ids = std::collections::BTreeSet::new();
    for c in book.form_controls(0, LIMIT).unwrap() {
        let svg = c
            .render(&book, 0, [c.bounds[2], c.bounds[3]], LIMIT)
            .unwrap();
        for definition in svg.split("<clipPath id=\"").skip(1) {
            let id = definition.split('"').next().unwrap();
            assert!(ids.insert(id.to_owned()), "Repeated clipping ID {id}");
            assert!(svg.contains(&format!("url(#{id})")));
        }
    }
    assert_eq!(ids.len(), 6);
}
