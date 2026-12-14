//! LibreOffice tdf165655.xlsx, unchanged, revision
//! d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a, sc/qa/unit/data/xlsx.
//! LibreOffice contributors, MPL-2.0 (src/commands/spreadsheet/LICENSE.LibreOffice).
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/libreoffice-empty-dropdown.xlsx");

#[test]
fn original_empty_dropdown_is_discovered_without_becoming_a_checkbox() {
    let book = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 1, "Excel drop-down is missing");
    assert_eq!(controls[0].id, "_x0000_s1214");
    assert!(!controls[0].printable);
    assert_eq!(controls[0].bounds[3], 0.);
    assert!(book.form_checkboxes(0, LIMIT).unwrap().is_empty());
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), FIXTURE);
}

fn fixture(kind: &str, fields: &str) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(FIXTURE).unwrap();
    let part = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("ObjectType=\"Drop\"", &format!("ObjectType=\"{kind}\""))
        .replace("<x:Sel>0</x:Sel>", fields)
        .replace("<x:SelType>Single</x:SelType>", "")
        .replace("height:0", "height:60pt")
        .replace("0, 0, 3, 0, 1, 25, 3, 0", "0, 0, 3, 0, 1, 25, 7, 0")
        .into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn list_selection_is_one_based_and_round_trips_in_json_and_excel() {
    for kind in ["List", "Drop"] {
        let mut book = Spreadsheet::import_xlsx(&fixture(kind,
            "<x:ListItem>Alpha &amp; Beta</x:ListItem><x:ListItem>Second</x:ListItem><x:ListItem></x:ListItem><x:Sel>2</x:Sel>"), LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let list = controls[0].list.as_ref().unwrap();
        assert_eq!(list.items, ["Alpha & Beta", "Second", ""]);
        assert_eq!(list.selected, [2]);
        assert_eq!(list.dropdown, kind == "Drop");
        assert!(!list.multiple);
        for selected in [vec![1], vec![], vec![3]] {
            book.select_form_list(0, "_x0000_s1214", &selected, LIMIT)
                .unwrap();
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            assert_eq!(
                book.form_controls(0, LIMIT).unwrap()[0]
                    .list
                    .as_ref()
                    .unwrap()
                    .selected,
                selected
            );
        }
        let before = book.to_json();
        for bad in [&[0][..], &[4], &[1, 2], &[1, 1]] {
            assert!(
                book.select_form_list(0, "_x0000_s1214", bad, LIMIT)
                    .is_err()
            );
            assert_eq!(book.to_json(), before);
        }
        assert!(
            book.set_form_checkbox(0, "_x0000_s1214", true, LIMIT)
                .is_err()
        );
        assert!(book.select_form_radio(0, "_x0000_s1214", LIMIT).is_err());
    }
}

#[test]
fn list_sources_and_links_follow_formula_calculation_and_structural_edits() {
    let mut book = Spreadsheet::import_xlsx(
        &fixture(
            "Drop",
            "<x:FmlaRange>$A$1:$B$3</x:FmlaRange><x:FmlaLink>$D$1</x:FmlaLink><x:Sel>2</x:Sel>",
        ),
        LIMIT,
    )
    .unwrap();
    book.edit(
        &[
            (0, 0, 0, "First"),
            (0, 1, 0, "=1+2"),
            (0, 0, 1, "Ignored column"),
            (0, 0, 4, "=D1*10"),
        ],
        LIMIT,
    )
    .unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls[0].list.as_ref().unwrap().items, ["First", "3", ""]);
    assert!(controls[0].list.as_ref().unwrap().selected.is_empty());
    assert_eq!(controls[0].target, Some((0, 0, 3)));
    book.select_form_list(0, "_x0000_s1214", &[2], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "2");
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "20");
    book.edit(&[(0, 0, 3, "3")], LIMIT).unwrap();
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0]
            .list
            .as_ref()
            .unwrap()
            .selected,
        [3]
    );
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls[0].target, Some((0, 1, 3)));
    assert_eq!(controls[0].list.as_ref().unwrap().items, ["First", "3", ""]);
    book.select_form_list(0, "_x0000_s1214", &[], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "0");
    book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0]
            .list
            .as_ref()
            .unwrap()
            .items,
        ["First", "3", ""]
    );
}

#[test]
fn multiple_selection_overrides_single_selection_and_never_writes_the_linked_cell() {
    for kind in ["Multi", "Extend"] {
        let mut book = Spreadsheet::import_xlsx(&fixture("List", &format!(
            "<x:ListItem>A</x:ListItem><x:ListItem>B</x:ListItem><x:ListItem>C</x:ListItem><x:SelType>{kind}</x:SelType><x:Sel>2</x:Sel><x:MultiSel>1, 3</x:MultiSel><x:FmlaLink>#REF!</x:FmlaLink>")), LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        assert!(controls[0].enabled);
        assert!(controls[0].target.is_none());
        assert_eq!(controls[0].list.as_ref().unwrap().selected, [1, 3]);
        assert!(controls[0].list.as_ref().unwrap().multiple);
        book.select_form_list(0, "_x0000_s1214", &[2, 3], LIMIT)
            .unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            book.form_controls(0, LIMIT).unwrap()[0]
                .list
                .as_ref()
                .unwrap()
                .selected,
            [2, 3]
        );
        book.select_form_list(0, "_x0000_s1214", &[], LIMIT)
            .unwrap();
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert!(
            book.form_controls(0, LIMIT).unwrap()[0]
                .list
                .as_ref()
                .unwrap()
                .selected
                .is_empty()
        );
    }
}

#[test]
fn invalid_list_sources_fail_gracefully_and_large_ranges_are_bounded() {
    for source in ["#REF!", "A1:A1048576"] {
        let mut book = Spreadsheet::import_xlsx(
            &fixture("List", &format!("<x:FmlaRange>{source}</x:FmlaRange>")),
            LIMIT,
        )
        .unwrap();
        if source == "#REF!" {
            let controls = book.form_controls(0, LIMIT).unwrap();
            assert!(!controls[0].enabled);
            assert!(controls[0].error.is_some());
            assert!(
                book.select_form_list(0, "_x0000_s1214", &[1], LIMIT)
                    .is_err()
            );
        } else {
            assert!(
                book.form_controls(0, 1_000_000)
                    .err()
                    .unwrap()
                    .contains("limit")
            );
        }
    }
}

#[test]
fn modern_lists_preserve_selection_without_vml() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/checkbox-modern-only.xlsx")).unwrap();
    for part in &mut parts {
        if part.name.contains("ctrlProps/") {
            part.content = String::from_utf8(part.content.clone()).unwrap()
                .replace("objectType=\"CheckBox\"", "objectType=\"List\" seltype=\"multi\" sel=\"2\" multiSel=\"1,3\"")
                .replace("/>", "><itemLst><item val=\"First\"/><item val=\"Second\"/><item val=\"Third\"/></itemLst></formControlPr>")
                .into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    assert_eq!(
        controls[0].list.as_ref().unwrap().items,
        ["First", "Second", "Third"]
    );
    assert_eq!(controls[0].list.as_ref().unwrap().selected, [1, 3]);
    let id = controls[0].id.clone();
    book.select_form_list(0, &id, &[2], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(reopened.sheets[0].legacy_drawing.is_none());
    assert_eq!(
        reopened.form_controls(0, LIMIT).unwrap()[0]
            .list
            .as_ref()
            .unwrap()
            .selected,
        [2]
    );
}

#[test]
fn list_preview_escapes_items_and_shows_selection_without_changing_the_book() {
    for kind in ["List", "Drop"] {
        let book = Spreadsheet::import_xlsx(&fixture(kind,
            "<x:ListItem>&lt;script&gt; &amp; Item</x:ListItem><x:ListItem>Second</x:ListItem><x:Sel>1</x:Sel>"), LIMIT).unwrap();
        let before = book.to_json();
        let control = book.form_controls(0, LIMIT).unwrap().remove(0);
        let svg = control.render(&book, 0, [200., 70.], LIMIT).unwrap();
        assert!(svg.contains("class=\"form-list\""), "{svg}");
        assert!(svg.contains("&lt;script&gt; &amp; Item"));
        assert!(!svg.contains("<script>"));
        assert_eq!(svg.contains("Second"), kind == "List");
        assert!(control.render(&book, 0, [200., 70.], 8).is_err());
        assert_eq!(book.to_json(), before);
    }
}
