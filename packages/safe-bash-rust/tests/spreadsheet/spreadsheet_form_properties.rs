use safe_bash_rust::commands::spreadsheet::{
    DrawingAnchor, FormControlDefinition, FormControlKind, FormListSelection, Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
const LEGACY: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx");
const MODERN: &[u8] = include_bytes!("../fixtures/checkbox-modern-only.xlsx");

#[test]
fn legacy_and_modern_controls_edit_labels_and_links_without_losing_peers_or_geometry() {
    for bytes in [LEGACY, MODERN] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let old = book.form_controls(0, LIMIT).unwrap();
        let mut properties = old[0].properties();
        properties.label = "Ready & reviewed <yes>".into();
        properties.link = Some("$Z$3".into());
        book.edit_form_control_properties(0, &[(&old[0].id, &properties)], LIMIT)
            .unwrap();
        book.edit(&[(0, 2, 25, "TRUE")], LIMIT).unwrap();
        let updated = book.form_controls(0, LIMIT).unwrap();
        assert_eq!(updated.len(), old.len());
        assert_eq!(updated[0].label, properties.label);
        assert_eq!(updated[0].checked, Some(true));
        assert_eq!(updated[0].bounds, old[0].bounds);
        for (a, b) in updated.iter().zip(&old).skip(1) {
            assert_eq!(a.label, b.label);
            assert_eq!(a.bounds, b.bounds);
        }
        let excel = book.export_xlsx(LIMIT).unwrap();
        for restored in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&excel, LIMIT).unwrap(),
        ] {
            let c = restored.form_controls(0, LIMIT).unwrap();
            assert_eq!(c[0].label, properties.label);
            assert_eq!(c[0].link, properties.link);
            assert_eq!(c[0].checked, Some(true));
        }
    }
}

#[test]
fn unchanged_property_batches_keep_exact_original_excel_bytes() {
    for bytes in [
        LEGACY,
        MODERN,
        include_bytes!("../fixtures/libreoffice-empty-dropdown.xlsx").as_slice(),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let properties = controls.iter().map(|c| c.properties()).collect::<Vec<_>>();
        let updates = controls
            .iter()
            .zip(&properties)
            .map(|(c, p)| (c.id.as_str(), p))
            .collect::<Vec<_>>();
        book.edit_form_control_properties(0, &updates, LIMIT)
            .unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

fn add(book: &mut Spreadsheet, id: &str, kind: FormControlKind, link: Option<&str>) {
    book.insert_form_controls(
        0,
        &[(
            id,
            &FormControlDefinition {
                kind,
                label: id.into(),
                link: link.map(str::to_owned),
                anchor: DrawingAnchor::Absolute {
                    x: 0,
                    y: 381000,
                    width: 1905000,
                    height: 285750,
                },
            },
        )],
        LIMIT,
    )
    .unwrap();
}
#[test]
fn unlinking_keeps_the_visible_value_and_relinking_does_not_write_cells() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "TRUE"), (0, 0, 1, "FALSE")], LIMIT)
        .unwrap();
    add(&mut book, "check", FormControlKind::Checkbox, Some("A1"));
    let mut properties = book.form_controls(0, LIMIT).unwrap()[0].properties();
    properties.link = None;
    book.edit_form_control_properties(0, &[("check", &properties)], LIMIT)
        .unwrap();
    assert_eq!(book.form_controls(0, LIMIT).unwrap()[0].checked, Some(true));
    properties.link = Some("B1".into());
    book.edit_form_control_properties(0, &[("check", &properties)], LIMIT)
        .unwrap();
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0].checked,
        Some(false)
    );
    assert_eq!(book.input(0, 0, 0), "TRUE");
    assert_eq!(book.input(0, 0, 1), "FALSE");
}
#[test]
fn list_sources_and_numeric_limits_change_without_replacing_control_values_or_anchors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "Alpha"), (0, 1, 0, "Beta"), (0, 0, 1, "New")],
        LIMIT,
    )
    .unwrap();
    add(
        &mut book,
        "list",
        FormControlKind::List {
            source: "A1:A2".into(),
            dropdown: false,
            selection: FormListSelection::Multiple,
            drop_lines: 8,
        },
        None,
    );
    add(
        &mut book,
        "spin",
        FormControlKind::Spinner {
            scrollbar: false,
            min: 0,
            max: 100,
            increment: 1,
            page: 10,
            horizontal: false,
        },
        None,
    );
    let old = book.form_controls(0, LIMIT).unwrap();
    let mut list = old[0].properties();
    let mut spin = old[1].properties();
    let FormControlKind::List {
        source, drop_lines, ..
    } = &mut list.kind
    else {
        panic!()
    };
    *source = "B1".into();
    *drop_lines = 4;
    let FormControlKind::Spinner {
        min,
        max,
        increment,
        ..
    } = &mut spin.kind
    else {
        panic!()
    };
    *min = 5;
    *max = 20;
    *increment = 3;
    book.edit_form_control_properties(0, &[("list", &list), ("spin", &spin)], LIMIT)
        .unwrap();
    let result = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(result[0].list.as_ref().unwrap().items, ["New"]);
    assert_eq!(result[0].bounds, old[0].bounds);
    assert_eq!(result[1].spinner.as_ref().unwrap().min, 5);
    let mut restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    restored.edit(&[(0, 0, 1, "Changed")], LIMIT).unwrap();
    assert_eq!(
        restored.form_controls(0, LIMIT).unwrap()[0]
            .list
            .as_ref()
            .unwrap()
            .items,
        ["Changed"]
    );
}
#[test]
fn invalid_batches_are_atomic_and_preserve_the_original_package() {
    let mut book = Spreadsheet::import_xlsx(LEGACY, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut valid = controls[0].properties();
    valid.label = "First".into();
    for (id, kind, link, label, limit) in [
        (
            controls[1].id.as_str(),
            FormControlKind::Checkbox,
            Some("A1:B2"),
            "Second",
            LIMIT,
        ),
        ("missing", FormControlKind::Checkbox, None, "Second", LIMIT),
        (
            controls[1].id.as_str(),
            FormControlKind::Radio,
            None,
            "Second",
            LIMIT,
        ),
        (
            controls[1].id.as_str(),
            FormControlKind::Checkbox,
            None,
            "Invalid\u{0001}",
            LIMIT,
        ),
        (
            controls[1].id.as_str(),
            FormControlKind::Checkbox,
            None,
            "Second",
            1,
        ),
    ] {
        let mut invalid = controls[1].properties();
        invalid.kind = kind;
        invalid.link = link.map(str::to_owned);
        invalid.label = label.into();
        let before = book.to_json();
        assert!(
            book.edit_form_control_properties(
                0,
                &[(&controls[0].id, &valid), (id, &invalid)],
                limit
            )
            .is_err()
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), LEGACY);
    }
}

fn round_trips(book: &Spreadsheet) -> Vec<Spreadsheet> {
    vec![
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ]
}
#[test]
fn radio_link_edits_apply_to_the_group_and_unlink_preserves_selection() {
    for selected in [0, 2] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, "1"), (0, 0, 1, &selected.to_string())], LIMIT)
            .unwrap();
        add(&mut book, "first", FormControlKind::Radio, Some("A1"));
        add(&mut book, "second", FormControlKind::Radio, None);
        let mut edit = book.form_controls(0, LIMIT).unwrap()[1].properties();
        edit.link = Some("B1".into());
        book.edit_form_control_properties(0, &[("second", &edit)], LIMIT)
            .unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        assert!(
            controls
                .iter()
                .all(|c| c.enabled && c.link.as_deref() == Some("B1"))
        );
        assert_eq!(controls[1].checked, Some(selected == 2));
        edit.link = None;
        book.edit_form_control_properties(0, &[("second", &edit)], LIMIT)
            .unwrap();
        for restored in round_trips(&book) {
            let controls = restored.form_controls(0, LIMIT).unwrap();
            assert!(controls.iter().all(|c| c.enabled && c.link.is_none()));
            assert_eq!(controls[0].checked, Some(false));
            assert_eq!(controls[1].checked, Some(selected == 2));
            assert_eq!(restored.input(0, 0, 0), "1");
            assert_eq!(restored.input(0, 0, 1), selected.to_string());
        }
    }
}
#[test]
fn conflicting_radio_batch_and_duplicate_controls_are_rejected_atomically() {
    let mut book = Spreadsheet::new();
    add(&mut book, "first", FormControlKind::Radio, None);
    add(&mut book, "second", FormControlKind::Radio, None);
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut first = controls[0].properties();
    let mut second = controls[1].properties();
    first.link = Some("A1".into());
    second.link = Some("B1".into());
    let before = book.to_json();
    for updates in [
        vec![("first", &first), ("second", &second)],
        vec![("first", &first), ("first", &first)],
    ] {
        assert!(
            book.edit_form_control_properties(0, &updates, LIMIT)
                .is_err()
        );
        assert_eq!(book.to_json(), before);
    }
}
#[test]
fn unlinked_mixed_checkbox_remains_indeterminate_after_round_trips() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "unrecognized")], LIMIT).unwrap();
    add(&mut book, "check", FormControlKind::Checkbox, Some("A1"));
    let mut edit = book.form_controls(0, LIMIT).unwrap()[0].properties();
    edit.link = None;
    book.edit_form_control_properties(0, &[("check", &edit)], LIMIT)
        .unwrap();
    for restored in round_trips(&book) {
        assert_eq!(restored.form_controls(0, LIMIT).unwrap()[0].checked, None);
    }
}
#[test]
fn unlinked_list_and_spinner_values_survive_setting_changes() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "One"), (0, 1, 0, "Two"), (0, 2, 0, "Three")],
        LIMIT,
    )
    .unwrap();
    add(
        &mut book,
        "list",
        FormControlKind::List {
            source: "A1:A3".into(),
            dropdown: false,
            selection: FormListSelection::Multiple,
            drop_lines: 8,
        },
        None,
    );
    add(
        &mut book,
        "spin",
        FormControlKind::Spinner {
            scrollbar: true,
            min: 0,
            max: 100,
            increment: 1,
            page: 10,
            horizontal: true,
        },
        None,
    );
    book.select_form_list(0, "list", &[1, 3], LIMIT).unwrap();
    book.set_form_spinner(0, "spin", 90, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut list = controls[0].properties();
    let mut spin = controls[1].properties();
    let FormControlKind::List { selection, .. } = &mut list.kind else {
        panic!()
    };
    *selection = FormListSelection::Single;
    let FormControlKind::Spinner { max, .. } = &mut spin.kind else {
        panic!()
    };
    *max = 20;
    book.edit_form_control_properties(0, &[("list", &list), ("spin", &spin)], LIMIT)
        .unwrap();
    for restored in round_trips(&book) {
        let controls = restored.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls[0].list.as_ref().unwrap().selected, [1]);
        assert_eq!(controls[1].spinner.as_ref().unwrap().value, 20);
    }
}
#[test]
fn caption_edits_preserve_vml_font_and_unrelated_parts() {
    use safe_bash_rust::commands::codecs::parse_zip_archive;
    let mut book = Spreadsheet::import_xlsx(LEGACY, LIMIT).unwrap();
    book.edit(&[(0, 30, 30, "Unrelated cell")], LIMIT).unwrap();
    let baseline = book.export_xlsx(LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut edit = controls[0].properties();
    edit.label = "Reviewed Ω & ready".into();
    book.edit_form_control_properties(0, &[(&controls[0].id, &edit)], LIMIT)
        .unwrap();
    let before = parse_zip_archive(&baseline).unwrap();
    let after = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let old = before.iter().find(|p| p.name.ends_with(".vml")).unwrap();
    let new = after.iter().find(|p| p.name.ends_with(".vml")).unwrap();
    let fonts = |data: &[u8]| {
        let doc = office_package_rust::xml::parse(std::str::from_utf8(data).unwrap(), None, None)
            .unwrap();
        fn scan(nodes: &[office_package_rust::xml::Node], out: &mut Vec<Vec<(String, String)>>) {
            for n in nodes {
                if let office_package_rust::xml::Node::Element(e) = n {
                    if e.tag.rsplit(':').next() == Some("font") {
                        out.push(e.attrs.clone());
                    }
                    scan(&e.children, out);
                }
            }
        }
        let mut out = vec![];
        scan(&doc.nodes, &mut out);
        out
    };
    assert!(!fonts(&old.content).is_empty());
    assert_eq!(fonts(&new.content), fonts(&old.content));
    for part in before
        .iter()
        .filter(|p| p.name.starts_with("xl/media/") || p.name == "xl/styles.xml")
    {
        assert_eq!(
            after.iter().find(|p| p.name == part.name).unwrap().content,
            part.content
        );
    }
}

#[test]
fn edited_references_follow_row_insertions_and_removed_links_stay_removed() {
    for bytes in [LEGACY, MODERN] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let id = controls[0].id.clone();
        let mut edit = controls[0].properties();
        edit.link = Some("$Z$3".into());
        book.edit_form_control_properties(0, &[(&id, &edit)], LIMIT)
            .unwrap();
        book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
        let updated = book.form_controls(0, LIMIT).unwrap();
        assert_eq!(
            updated.iter().find(|c| c.id == id).unwrap().target,
            Some((0, 4, 25))
        );
        edit.link = None;
        book.edit_form_control_properties(0, &[(&id, &edit)], LIMIT)
            .unwrap();
        book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
        for restored in round_trips(&book) {
            assert!(
                restored
                    .form_controls(0, LIMIT)
                    .unwrap()
                    .iter()
                    .find(|c| c.id == id)
                    .unwrap()
                    .link
                    .is_none()
            );
        }
    }
}
#[test]
fn bounded_failures_after_validation_do_not_partially_commit_package_edits() {
    let mut book = Spreadsheet::import_xlsx(LEGACY, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut edit = controls[0].properties();
    edit.label = "Changed caption".into();
    edit.link = Some("Z3".into());
    let before = book.to_json();
    let mut failures = 0;
    for limit in [1024, 8192, 32768, 65536, 131072, 262144, 524288, 1048576] {
        if book
            .edit_form_control_properties(0, &[(&controls[0].id, &edit)], limit)
            .is_err()
        {
            failures += 1;
            assert_eq!(book.to_json(), before);
        } else {
            break;
        }
    }
    assert!(failures >= 3);
}

#[test]
fn caption_edit_keeps_unchanged_imported_list_settings_and_ignored_links() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut source = Spreadsheet::new();
    add(
        &mut source,
        "list",
        FormControlKind::List {
            source: "A1:A3".into(),
            dropdown: false,
            selection: FormListSelection::Multiple,
            drop_lines: 8,
        },
        None,
    );
    let mut parts = parse_zip_archive(&source.export_xlsx(LIMIT).unwrap()).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace(
            "<x:DropLines>8</x:DropLines>",
            "<x:DropLines>0</x:DropLines><x:FmlaLink>A1</x:FmlaLink>",
        )
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let mut edit = book.form_controls(0, LIMIT).unwrap()[0].properties();
    edit.label = "Reviewed list".into();
    book.edit_form_control_properties(0, &[("list", &edit)], LIMIT)
        .unwrap();
    for restored in round_trips(&book) {
        let controls = restored.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls[0].label, edit.label);
        assert_eq!(controls[0].link.as_deref(), Some("A1"));
        assert_eq!(controls[0].list.as_ref().unwrap().drop_lines, 0);
    }
    let FormControlKind::List {
        source, selection, ..
    } = &mut edit.kind
    else {
        panic!("Expected list");
    };
    *source = "B1:B3".into();
    *selection = FormListSelection::Extended;
    book.edit_form_control_properties(0, &[("list", &edit)], LIMIT)
        .unwrap();
    for restored in round_trips(&book) {
        assert!(restored.form_controls(0, LIMIT).unwrap()[0].properties() == edit);
    }
}
#[test]
fn vml_cdata_captions_accept_xml_delimiters_as_plain_text() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut source = Spreadsheet::new();
    add(&mut source, "check", FormControlKind::Checkbox, None);
    let mut parts = parse_zip_archive(&source.export_xlsx(LIMIT).unwrap()).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace("<div>check</div>", "<div><![CDATA[check]]></div>")
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let mut edit = book.form_controls(0, LIMIT).unwrap()[0].properties();
    edit.label = "Caption ]]> & <text>".into();
    book.edit_form_control_properties(0, &[("check", &edit)], LIMIT)
        .unwrap();
    for restored in round_trips(&book) {
        assert_eq!(
            restored.form_controls(0, LIMIT).unwrap()[0].label,
            edit.label
        );
    }
}

#[test]
fn caption_edits_keep_text_inside_its_font_when_vml_contains_indentation() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut source = Spreadsheet::new();
    add(&mut source, "check", FormControlKind::Checkbox, None);
    let mut parts = parse_zip_archive(&source.export_xlsx(LIMIT).unwrap()).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace(
            "<div>check</div>",
            "<div>\n<font face=\"Courier New\" color=\"#aa0000\">check</font>\n</div>",
        )
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let mut edit = book.form_controls(0, LIMIT).unwrap()[0].properties();
    edit.label = "Reviewed".into();
    book.edit_form_control_properties(0, &[("check", &edit)], LIMIT)
        .unwrap();
    let parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let vml = parts.iter().find(|p| p.name.ends_with(".vml")).unwrap();
    let xml = std::str::from_utf8(&vml.content).unwrap();
    assert!(
        xml.contains("color=\"#aa0000\">Reviewed</font>"),
        "Edited caption lost its font: {xml}"
    );
}

#[test]
fn changing_modern_caption_preserves_the_programmatic_control_name() {
    let mut book = Spreadsheet::import_xlsx(MODERN, LIMIT).unwrap();
    let names = |bytes: &[u8]| {
        let parts = safe_bash_rust::commands::codecs::parse_zip_archive(bytes).unwrap();
        let sheet = parts
            .iter()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        let xml = office_package_rust::xml::parse(
            std::str::from_utf8(&sheet.content).unwrap(),
            None,
            None,
        )
        .unwrap();
        fn visit(nodes: &[office_package_rust::xml::Node], names: &mut Vec<String>) {
            for n in nodes {
                if let office_package_rust::xml::Node::Element(e) = n {
                    if e.tag.rsplit(':').next() == Some("control") {
                        names.push(e.attrs.iter().find(|(k, _)| k == "name").unwrap().1.clone());
                    }
                    visit(&e.children, names);
                }
            }
        }
        let mut names = vec![];
        visit(&xml.nodes, &mut names);
        names
    };
    let original = names(MODERN);
    let controls = book.form_controls(0, LIMIT).unwrap();
    let mut edit = controls[0].properties();
    edit.label = "Visible caption".into();
    book.edit_form_control_properties(0, &[(&controls[0].id, &edit)], LIMIT)
        .unwrap();
    assert_eq!(names(&book.export_xlsx(LIMIT).unwrap()), original);
    assert_eq!(
        book.form_controls(0, LIMIT).unwrap()[0].label,
        "Visible caption"
    );
}

#[test]
fn modern_only_lists_and_numeric_controls_retain_edited_settings() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for kind in ["List", "Drop", "Spin", "Scroll"] {
        let mut parts = parse_zip_archive(MODERN).unwrap();
        for part in parts
            .iter_mut()
            .filter(|p| p.name.starts_with("xl/ctrlProps/") && p.name.ends_with(".xml"))
        {
            part.content=format!(r#"<formControlPr xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" objectType="{kind}" min="0" max="100" val="50" inc="1" page="10" horiz="1" seltype="single" dropLines="8" fmlaRange="H1:H2"/>"#).into_bytes();
        }
        let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        book.edit(
            &[(0, 0, 7, "Old"), (0, 0, 9, "New"), (0, 1, 9, "Next")],
            LIMIT,
        )
        .unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        let mut edit = controls[0].properties();
        match &mut edit.kind {
            FormControlKind::List {
                source, drop_lines, ..
            } => {
                *source = "J1:J2".into();
                *drop_lines = 0;
            }
            FormControlKind::Spinner {
                min,
                max,
                increment,
                page,
                horizontal,
                ..
            } => {
                *min = 10;
                *max = 30;
                *increment = 3;
                *page = 6;
                *horizontal = false;
            }
            _ => panic!("Wrong imported type"),
        }
        book.edit_form_control_properties(0, &[(&controls[0].id, &edit)], LIMIT)
            .unwrap();
        for restored in round_trips(&book) {
            let controls = restored.form_controls(0, LIMIT).unwrap();
            assert!(controls[0].properties() == edit);
            if let Some(list) = &controls[0].list {
                assert_eq!(list.items, ["New", "Next"]);
            }
            if let Some(spinner) = &controls[0].spinner {
                assert_eq!(spinner.value, 30);
            }
        }
    }
}
