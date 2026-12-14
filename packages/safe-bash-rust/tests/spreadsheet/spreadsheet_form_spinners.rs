//! Spin/Scroll controls use the same retained VML package as LibreOffice's
//! tdf165655.xlsx (d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a).
//! LibreOffice contributors, MPL-2.0 (src/commands/spreadsheet/LICENSE.LibreOffice).
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
fn fixture(kind: &str, fields: &str) -> Vec<u8> {
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/libreoffice-empty-dropdown.xlsx")).unwrap();
    let part = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("ObjectType=\"Drop\"", &format!("ObjectType=\"{kind}\""))
        .replace("<x:Val>0</x:Val>", "")
        .replace("<x:Min>0</x:Min>", "")
        .replace("<x:Max>0</x:Max>", "")
        .replace("<x:Inc>1</x:Inc>", "")
        .replace("<x:Page>1</x:Page>", "")
        .replace("<x:Sel>0</x:Sel>", fields)
        .replace("height:0", "height:60pt")
        .replace("0, 0, 3, 0, 1, 25, 3, 0", "0, 0, 3, 0, 1, 25, 7, 0")
        .into_bytes();
    serialize_zip_archive(&parts)
}
#[test]
fn scrollbar_and_spin_button_are_discovered_separately_from_checkboxes() {
    for kind in ["Scroll", "Spin"] {
        let data = fixture(
            kind,
            "<x:Val>6</x:Val><x:Min>2</x:Min><x:Max>25</x:Max><x:Inc>2</x:Inc><x:Page>8</x:Page>",
        );
        let book = Spreadsheet::import_xlsx(&data, LIMIT).unwrap();
        assert_eq!(
            book.form_controls(0, LIMIT).unwrap().len(),
            1,
            "Missing {kind} control"
        );
        assert!(book.form_checkboxes(0, LIMIT).unwrap().is_empty());
    }
}

#[test]
fn numeric_controls_preserve_ranges_steps_orientation_and_state() {
    for kind in ["Scroll", "Spin"] {
        let mut book=Spreadsheet::import_xlsx(&fixture(kind,"<x:Val>6</x:Val><x:Min>2</x:Min><x:Max>25</x:Max><x:Inc>2</x:Inc><x:Page>8</x:Page><x:Horiz>True</x:Horiz>"),LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let value = controls[0].spinner.as_ref().unwrap();
        assert_eq!(
            (
                value.min,
                value.max,
                value.value,
                value.increment,
                value.page
            ),
            (2, 25, 6, 2, 8)
        );
        assert!(value.horizontal);
        assert_eq!(value.scrollbar, kind == "Scroll");
        assert_eq!(value.next("increase").unwrap(), 8);
        assert_eq!(value.next("decrease").unwrap(), 4);
        assert_eq!(value.next("page-increase").unwrap(), 14);
        assert_eq!(value.next("page-decrease").unwrap(), 2);
        for value in [2, 25, 13] {
            book.set_form_spinner(0, "_x0000_s1214", value, LIMIT)
                .unwrap();
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            assert_eq!(
                book.form_controls(0, LIMIT).unwrap()[0]
                    .spinner
                    .as_ref()
                    .unwrap()
                    .value,
                value
            );
        }
        let before = book.to_json();
        for value in [-1, 1, 26, i64::MAX] {
            assert!(
                book.set_form_spinner(0, "_x0000_s1214", value, LIMIT)
                    .is_err()
            );
            assert_eq!(book.to_json(), before);
        }
        assert!(
            book.set_form_checkbox(0, "_x0000_s1214", true, LIMIT)
                .is_err()
        );
        assert!(
            book.select_form_list(0, "_x0000_s1214", &[1], LIMIT)
                .is_err()
        );
        let svg = book.form_controls(0, LIMIT).unwrap()[0]
            .render(&book, 0, [120., 24.], LIMIT)
            .unwrap();
        assert!(svg.contains("<path"));
        assert!(!svg.contains("NaN"));
    }
}
#[test]
fn linked_values_round_clamp_and_follow_structural_edits_without_rewriting_cells() {
    // LibreOffice forms/source/component/scrollbar.cxx
    // translateExternalDoubleToControlIntValue, same pinned revision as above.
    let mut book=Spreadsheet::import_xlsx(&fixture("Spin","<x:Min>2</x:Min><x:Max>25</x:Max><x:Inc>3</x:Inc><x:Val>5</x:Val><x:FmlaLink>$D$1</x:FmlaLink>"),LIMIT).unwrap();
    for (input, expected) in [("=2+4.5", 7), ("100", 25), ("-30", 2), ("text", 2)] {
        book.edit(&[(0, 0, 3, input)], LIMIT).unwrap();
        let before = book.to_json();
        assert_eq!(
            book.form_controls(0, LIMIT).unwrap()[0]
                .spinner
                .as_ref()
                .unwrap()
                .value,
            expected
        );
        assert_eq!(book.to_json(), before);
    }
    book.edit(&[(0, 0, 4, "=D1*10")], LIMIT).unwrap();
    book.set_form_spinner(0, "_x0000_s1214", 8, LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "80");
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0].target,
        Some((0, 1, 3))
    );
    book.set_form_spinner(0, "_x0000_s1214", 11, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "11");
    book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0]
            .spinner
            .as_ref()
            .unwrap()
            .value,
        11
    );
}
#[test]
fn disabled_and_invalid_links_do_not_change_documents() {
    for fields in [
        "<x:Disabled/>",
        "<x:FmlaLink>#REF!</x:FmlaLink>",
        "<x:FmlaLink>A1:B2</x:FmlaLink>",
    ] {
        let mut book = Spreadsheet::import_xlsx(
            &fixture("Scroll", &format!("<x:Max>100</x:Max>{fields}")),
            LIMIT,
        )
        .unwrap();
        let before = book.to_json();
        assert!(!book.form_controls(0, LIMIT).unwrap()[0].enabled);
        assert!(book.set_form_spinner(0, "_x0000_s1214", 5, LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn modern_properties_round_trip_without_a_vml_fallback() {
    for kind in ["Spin", "Scroll"] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/checkbox-modern-only.xlsx")).unwrap();
        for part in &mut parts {
            if part.name.contains("ctrlProps/") {
                part.content=String::from_utf8(part.content.clone()).unwrap().replace("objectType=\"CheckBox\"",&format!("objectType=\"{kind}\" min=\"3\" max=\"100\" val=\"17\" inc=\"4\" page=\"20\" horiz=\"0\"")).into_bytes();
            }
        }
        let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls.len(), 2);
        let id = controls[0].id.clone();
        let spinner = controls[0].spinner.as_ref().unwrap();
        assert_eq!(spinner.value, 17);
        assert!(!spinner.horizontal);
        book.set_form_spinner(0, &id, 45, LIMIT).unwrap();
        let exported = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        assert!(reopened.sheets[0].legacy_drawing.is_none());
        assert_eq!(
            reopened.form_controls(0, LIMIT).unwrap()[0]
                .spinner
                .as_ref()
                .unwrap()
                .value,
            45
        );
    }
}
#[test]
fn limits_zero_increments_and_numeric_boundaries_are_safe() {
    for fields in [
        "",
        "<x:Min>8</x:Min><x:Max>8</x:Max>",
        "<x:Min>-2147483648</x:Min><x:Max>4294967295</x:Max><x:Val>4294967295</x:Val><x:Inc>4294967295</x:Inc><x:Page>4294967295</x:Page>",
    ] {
        let book = Spreadsheet::import_xlsx(&fixture("Scroll", fields), LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let spinner = controls[0].spinner.as_ref().unwrap();
        for action in [
            "increase",
            "decrease",
            "page-increase",
            "page-decrease",
            "first",
            "last",
        ] {
            assert!((spinner.min..=spinner.max).contains(&spinner.next(action).unwrap()));
        }
        assert!(spinner.next("unknown").is_err());
        for size in [[1., 1.], [120., 18.], [18., 120.]] {
            let svg = controls[0].render(&book, 0, size, LIMIT).unwrap();
            assert!(!svg.contains("NaN"));
            assert!(!svg.contains("inf"));
        }
        assert!(controls[0].render(&book, 0, [120., 18.], 8).is_err());
        assert!(book.form_controls(0, 8).is_err());
    }
    for fields in [
        "<x:Min>10</x:Min><x:Max>2</x:Max>",
        "<x:Inc>-1</x:Inc>",
        "<x:Max>999999999999999999</x:Max>",
        "<x:Val>NaN</x:Val>",
    ] {
        let book = Spreadsheet::import_xlsx(&fixture("Spin", fields), LIMIT).unwrap();
        assert!(book.form_controls(0, LIMIT).is_err());
    }
}

#[test]
fn scrollbar_pointer_dragging_and_page_steps_use_the_same_geometry_as_preview() {
    let book=Spreadsheet::import_xlsx(&fixture("Scroll","<x:Min>0</x:Min><x:Max>100</x:Max><x:Val>40</x:Val><x:Inc>3</x:Inc><x:Page>20</x:Page><x:Horiz/>"),LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let spinner = controls[0].spinner.as_ref().unwrap();
    assert_eq!(
        spinner.pointer([200., 16.], [4., 8.], None).unwrap(),
        (37, None)
    );
    assert_eq!(
        spinner.pointer([200., 16.], [196., 8.], None).unwrap(),
        (43, None)
    );
    assert_eq!(
        spinner.pointer([200., 16.], [25., 8.], None).unwrap(),
        (20, None)
    );
    assert_eq!(
        spinner.pointer([200., 16.], [170., 8.], None).unwrap(),
        (60, None)
    );
    let (value, offset) = spinner.pointer([200., 16.], [80., 8.], None).unwrap();
    assert_eq!(value, 40);
    assert!(offset.is_some());
    assert_eq!(
        spinner.pointer([200., 16.], [200., 8.], offset).unwrap().0,
        100
    );
    assert_eq!(
        spinner.pointer([200., 16.], [-30., 8.], offset).unwrap().0,
        0
    );
    assert!(spinner.pointer([f64::NAN, 16.], [0., 0.], None).is_err());
    assert!(
        spinner
            .pointer([200., 16.], [f64::INFINITY, 0.], None)
            .is_err()
    );
}
#[test]
fn vertical_spin_buttons_increase_upward_and_horizontal_buttons_increase_rightward() {
    for horizontal in [true, false] {
        let book=Spreadsheet::import_xlsx(&fixture("Spin",&format!("<x:Min>0</x:Min><x:Max>20</x:Max><x:Val>10</x:Val><x:Inc>2</x:Inc><x:Horiz>{horizontal}</x:Horiz>")),LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let spinner = controls[0].spinner.as_ref().unwrap();
        let (size, first, last) = if horizontal {
            ([40., 20.], [4., 10.], [36., 10.])
        } else {
            ([20., 40.], [10., 4.], [10., 36.])
        };
        assert_eq!(
            spinner.pointer(size, first, None).unwrap(),
            (if horizontal { 8 } else { 12 }, None)
        );
        assert_eq!(
            spinner.pointer(size, last, None).unwrap(),
            (if horizontal { 12 } else { 8 }, None)
        );
    }
}
