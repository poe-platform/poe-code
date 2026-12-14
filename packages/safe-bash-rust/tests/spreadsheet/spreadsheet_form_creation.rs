//! New controls must behave like the imported LibreOffice form-control fixtures.
use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{
        DrawingAnchor, FormControlDefinition, FormControlKind, FormListSelection, Spreadsheet,
    },
};
const LIMIT: usize = 64 * 1024 * 1024;
fn definition(kind: FormControlKind) -> FormControlDefinition {
    FormControlDefinition {
        kind,
        label: "Ready & reviewed <yes>".into(),
        link: None,
        anchor: DrawingAnchor::Absolute {
            x: 190500,
            y: 285750,
            width: 1905000,
            height: 285750,
        },
    }
}
#[test]
fn authored_checkbox_is_a_real_excel_control_with_round_trippable_text_and_state() {
    let mut book = Spreadsheet::new();
    book.insert_form_controls(
        0,
        &[("form-a", &definition(FormControlKind::Checkbox))],
        LIMIT,
    )
    .unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 1);
    assert_eq!(controls[0].label, "Ready & reviewed <yes>");
    assert!(
        controls[0]
            .bounds
            .into_iter()
            .zip([20., 30., 200., 30.])
            .all(|(actual, expected)| (actual - expected).abs() < 1e-8)
    );
    book.set_form_checkbox(0, "form-a", true, LIMIT).unwrap();
    let xlsx = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&xlsx).unwrap();
    let vml = parts.iter().find(|p| p.name.ends_with(".vml")).unwrap();
    assert!(String::from_utf8_lossy(&vml.content).contains("ObjectType=\"Checkbox\""));
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap();
    for restored in [json, excel] {
        let controls = restored.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls[0].label, "Ready & reviewed <yes>");
        assert_eq!(controls[0].checked, Some(true));
        assert!(
            controls[0]
                .bounds
                .into_iter()
                .zip([20., 30., 200., 30.])
                .all(|(actual, expected)| (actual - expected).abs() < 1e-8)
        );
    }
}
#[test]
fn creation_rejects_duplicate_invalid_and_over_budget_requests_atomically() {
    let mut book = Spreadsheet::new();
    let control = definition(FormControlKind::Checkbox);
    book.insert_form_controls(0, &[("form-a", &control)], LIMIT)
        .unwrap();
    let before = book.to_json();
    assert!(
        book.insert_form_controls(0, &[("form-a", &control)], LIMIT)
            .is_err()
    );
    assert!(
        book.insert_form_controls(5, &[("form-b", &control)], LIMIT)
            .is_err()
    );
    for id in ["", "bad id", "<xml>"] {
        assert!(
            book.insert_form_controls(0, &[(id, &control)], LIMIT)
                .is_err()
        );
    }
    assert!(
        book.insert_form_controls(0, &[("form-b", &control)], 1)
            .is_err()
    );
    let mut invalid = definition(FormControlKind::Checkbox);
    invalid.label = "bad\u{1}text".into();
    assert!(
        book.insert_form_controls(0, &[("form-b", &invalid)], LIMIT)
            .is_err()
    );
    invalid = definition(FormControlKind::Checkbox);
    invalid.link = Some("A1:B3".into());
    assert!(
        book.insert_form_controls(0, &[("form-b", &invalid)], LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
#[test]
fn authoring_each_control_type_uses_the_existing_live_engine() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Design"),
            (0, 1, 0, "Engineering"),
            (0, 2, 0, "Support"),
        ],
        LIMIT,
    )
    .unwrap();
    let kinds = [
        FormControlKind::Checkbox,
        FormControlKind::Radio,
        FormControlKind::GroupBox,
        FormControlKind::List {
            source: "$A$1:$A$3".into(),
            dropdown: false,
            selection: FormListSelection::Multiple,
            drop_lines: 8,
        },
        FormControlKind::List {
            source: "$A$1:$A$3".into(),
            dropdown: true,
            selection: FormListSelection::Single,
            drop_lines: 8,
        },
        FormControlKind::Spinner {
            scrollbar: false,
            min: 1,
            max: 20,
            increment: 2,
            page: 5,
            horizontal: false,
        },
        FormControlKind::Spinner {
            scrollbar: true,
            min: 0,
            max: 100,
            increment: 5,
            page: 20,
            horizontal: true,
        },
    ];
    let definitions: Vec<_> = kinds.into_iter().map(definition).collect();
    let ids: Vec<_> = (0..definitions.len())
        .map(|i| format!("form-{i}"))
        .collect();
    let batch: Vec<_> = ids
        .iter()
        .zip(&definitions)
        .map(|(id, definition)| (id.as_str(), definition))
        .collect();
    book.insert_form_controls(0, &batch, LIMIT).unwrap();
    book.set_form_checkbox(0, "form-0", true, LIMIT).unwrap();
    book.select_form_radio(0, "form-1", LIMIT).unwrap();
    book.select_form_list(0, "form-3", &[1, 3], LIMIT).unwrap();
    book.select_form_list(0, "form-4", &[2], LIMIT).unwrap();
    book.set_form_spinner(0, "form-5", 7, LIMIT).unwrap();
    book.set_form_spinner(0, "form-6", 55, LIMIT).unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let controls = restored.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 7);
    assert_eq!(controls[0].checked, Some(true));
    assert_eq!(controls[1].checked, Some(true));
    assert!(controls[2].group_box);
    assert_eq!(controls[1].radio.as_ref().unwrap().id, "form-2");
    assert_eq!(controls[3].list.as_ref().unwrap().selected, [1, 3]);
    assert_eq!(controls[4].list.as_ref().unwrap().selected, [2]);
    assert_eq!(controls[5].spinner.as_ref().unwrap().value, 7);
    assert_eq!(controls[6].spinner.as_ref().unwrap().value, 55);
}
#[test]
fn appending_controls_preserves_imported_resources_values_and_shared_sheet_copies() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-empty-dropdown.xlsx"),
        LIMIT,
    )
    .unwrap();
    let original = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(original.len(), 1);
    let copied = book.add_sheet("Copy").unwrap();
    book.sheets[copied].legacy_drawing = book.sheets[0].legacy_drawing.clone();
    book.sheets[copied].control_state = book.sheets[0].control_state.clone();
    book.insert_form_controls(
        0,
        &[("form-new", &definition(FormControlKind::Checkbox))],
        LIMIT,
    )
    .unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls.len(), 2);
    assert_eq!(controls[0].id, original[0].id);
    assert_eq!(controls[0].bounds, original[0].bounds);
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(restored.form_controls(0, LIMIT).unwrap().len(), 2);
    assert_eq!(restored.form_controls(copied, LIMIT).unwrap().len(), 1);
    assert_eq!(
        restored.form_controls(copied, LIMIT).unwrap()[0].id,
        original[0].id
    );
}

#[test]
fn batch_failures_do_not_leave_earlier_creations_or_cells_behind() {
    let mut book = Spreadsheet::new();
    let before = book.to_json();
    let valid = definition(FormControlKind::Checkbox);
    let mut invalid = definition(FormControlKind::Checkbox);
    invalid.link = Some("Missing!A1".into());
    assert!(
        book.insert_form_controls(0, &[("one", &valid), ("two", &invalid)], LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    assert!(
        book.insert_form_controls(0, &[("one", &valid), ("one", &valid)], LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
#[test]
fn new_control_links_recalculate_and_follow_row_insertion() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 1, "FALSE"), (0, 0, 2, "=IF(B1,10,20)")], LIMIT)
        .unwrap();
    let mut control = definition(FormControlKind::Checkbox);
    control.link = Some("$B$1".into());
    control.anchor = DrawingAnchor::OneCell {
        from: safe_bash_rust::commands::spreadsheet::DrawingMarker {
            row: 2,
            column: 1,
            row_offset: 0,
            column_offset: 0,
        },
        width: 1905000,
        height: 285750,
    };
    book.insert_form_controls(0, &[("linked", &control)], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "FALSE");
    book.set_form_checkbox(0, "linked", true, LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "10");
    let top = book.form_controls(0, LIMIT).unwrap()[0].bounds[1];
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls[0].target, Some((0, 1, 1)));
    assert!(controls[0].bounds[1] > top);
    book.set_form_checkbox(0, "linked", false, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "20");
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        restored.form_controls(0, LIMIT).unwrap()[0].target,
        Some((0, 1, 1))
    );
}

#[test]
fn adding_controls_retains_moved_notes_and_their_authored_text() {
    use safe_bash_rust::commands::spreadsheet::{Comment, TextRun};
    let mut book = Spreadsheet::new();
    book.sheets[0].comments.push(Comment {
        row: 4,
        column: 2,
        author: "Ada".into(),
        runs: vec![TextRun {
            text: "Keep this review".into(),
            attributes: Default::default(),
        }],
        vml: None,
    });
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    book.insert_form_controls(
        0,
        &[("reviewed", &definition(FormControlKind::Checkbox))],
        LIMIT,
    )
    .unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(restored.sheets[0].comments.len(), 1);
    let note = &restored.sheets[0].comments[0];
    assert_eq!((note.row, note.column), (6, 2));
    assert_eq!(note.author, "Ada");
    assert_eq!(note.runs[0].text, "Keep this review");
    assert!(note.vml.is_some());
    assert_eq!(restored.form_controls(0, LIMIT).unwrap().len(), 1);
}

#[test]
fn invalid_control_settings_reject_the_entire_batch() {
    let mut book = Spreadsheet::new();
    let before = book.to_json();
    let valid = definition(FormControlKind::Checkbox);
    for kind in [
        FormControlKind::Spinner {
            scrollbar: true,
            min: 10,
            max: 1,
            increment: 1,
            page: 2,
            horizontal: true,
        },
        FormControlKind::Spinner {
            scrollbar: false,
            min: i64::MIN,
            max: 10,
            increment: 1,
            page: 2,
            horizontal: false,
        },
        FormControlKind::List {
            source: "A1".into(),
            dropdown: true,
            selection: FormListSelection::Multiple,
            drop_lines: 8,
        },
        FormControlKind::List {
            source: "A1".into(),
            dropdown: false,
            selection: FormListSelection::Single,
            drop_lines: 32_768,
        },
    ] {
        assert!(
            book.insert_form_controls(0, &[("one", &valid), ("two", &definition(kind))], LIMIT)
                .is_err()
        );
        assert_eq!(book.to_json(), before);
    }
    let mut linked = definition(FormControlKind::GroupBox);
    linked.link = Some("A1".into());
    assert!(
        book.insert_form_controls(0, &[("group", &linked)], LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn zero_visible_rows_survive_list_creation_and_excel_round_trips() {
    for dropdown in [false, true] {
        let mut book = Spreadsheet::new();
        book.insert_form_controls(
            0,
            &[(
                "list",
                &definition(FormControlKind::List {
                    source: "A1:A3".into(),
                    dropdown,
                    selection: FormListSelection::Single,
                    drop_lines: 0,
                }),
            )],
            LIMIT,
        )
        .unwrap();
        for restored in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            let controls = restored.form_controls(0, LIMIT).unwrap();
            let list = controls[0].list.as_ref().unwrap();
            assert_eq!(list.drop_lines, 0);
            assert_eq!(list.dropdown, dropdown);
        }
    }
}

#[test]
fn adding_controls_does_not_stop_existing_drawings_following_row_edits() {
    use safe_bash_rust::commands::spreadsheet::{Drawing, DrawingMarker};
    let mut book = Spreadsheet::new();
    let mut drawing = Drawing::default();
    drawing
        .append_shape(
            &book.sheets[0],
            "rect",
            "Existing drawing",
            DrawingAnchor::OneCell {
                from: DrawingMarker {
                    row: 3,
                    column: 1,
                    row_offset: 0,
                    column_offset: 0,
                },
                width: 952500,
                height: 476250,
            },
            &mut { LIMIT },
        )
        .unwrap();
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing));
    book.insert_form_controls(0, &[("new", &definition(FormControlKind::Checkbox))], LIMIT)
        .unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let anchor = restored.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .anchors(&restored.sheets[0], &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert!(matches!(anchor,DrawingAnchor::OneCell{from,..} if from.row==4));
}

#[test]
fn controls_support_fixed_negative_origins_and_custom_grid_dimensions() {
    use safe_bash_rust::commands::spreadsheet::DrawingMarker;
    let mut book = Spreadsheet::new();
    book.sheets[0].columns.entry(0).or_default().size = Some(90.);
    book.sheets[0].rows.entry(0).or_default().size = Some(30.);
    let mut fixed = definition(FormControlKind::Checkbox);
    fixed.anchor = DrawingAnchor::Absolute {
        x: -95250,
        y: -47625,
        width: 1905000,
        height: 285750,
    };
    let mut placed = definition(FormControlKind::Checkbox);
    placed.anchor = DrawingAnchor::OneCell {
        from: DrawingMarker {
            row: 1,
            column: 1,
            row_offset: 0,
            column_offset: 0,
        },
        width: 1905000,
        height: 285750,
    };
    book.insert_form_controls(0, &[("fixed", &fixed), ("placed", &placed)], LIMIT)
        .unwrap();
    let controls = book.form_controls(0, LIMIT).unwrap();
    assert_eq!(controls[0].bounds, [-10., -5., 200., 30.]);
    assert_eq!(controls[1].bounds, [120., 40., 200., 30.]);
}

#[test]
fn authored_controls_preserve_deleted_references_as_disabled_links() {
    for source in ["#REF!", "#NAME?"] {
        let mut book = Spreadsheet::new();
        let mut checkbox = definition(FormControlKind::Checkbox);
        checkbox.link = Some(source.into());
        let list = definition(FormControlKind::List {
            source: source.into(),
            dropdown: false,
            selection: FormListSelection::Single,
            drop_lines: 8,
        });
        book.insert_form_controls(0, &[("form-check", &checkbox), ("form-list", &list)], LIMIT)
            .unwrap();
        let controls = book.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls.len(), 2);
        assert!(!controls[0].enabled);
        assert_eq!(controls[0].link.as_deref(), Some(source));
        let exported = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        let controls = reopened.form_controls(0, LIMIT).unwrap();
        assert_eq!(controls[0].link.as_deref(), Some(source));
        assert!(!controls[0].enabled);
    }
}
