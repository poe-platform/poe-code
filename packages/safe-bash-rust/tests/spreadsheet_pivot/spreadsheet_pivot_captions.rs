use safe_bash_rust::commands::spreadsheet::{PivotCaptions, Spreadsheet};

const LIMIT: usize = 128 * 1024 * 1024;

fn fixture() -> Spreadsheet {
    // Unmodified ClosedXML 057f5976 (MIT):
    // Resource/Other/PivotTableReferenceFiles/RenamedFieldIsRemovedFromPivotTable-output.xlsx.
    Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-renamed-field.xlsx"),
        LIMIT,
    )
    .unwrap()
}
#[test]
fn original_closedxml_custom_field_name_survives_json_and_excel() {
    let book = fixture();
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for book in [&book, &json, &excel] {
        let pivot = book.options.pivots.values().next().unwrap();
        assert_eq!(pivot.captions.fields, vec![(0, "Pastry".into())]);
    }
}
#[test]
fn closedxml_custom_name_can_be_changed_without_changing_source_headers() {
    // XLPivotTableAxisFieldTests.CustomName_can_be_changed; also exercises the
    // save/reload custom-name assertion from PivotFieldOptionsSaveTest.
    let mut book = fixture();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    pivot.layout.as_mut().unwrap().compact = false;
    for field in &mut pivot.layout.as_mut().unwrap().fields {
        field.compact = false;
    }
    pivot.captions.fields = vec![(0, "Changed color".into())];
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = &book.options.pivots[&id];
        assert_eq!(
            book.display(pivot.sheet, pivot.row, pivot.column, LIMIT)
                .unwrap(),
            "Changed color"
        );
        assert_ne!(
            book.display(pivot.source_sheet, pivot.source[0], pivot.source[1], LIMIT)
                .unwrap(),
            "Changed color"
        );
    }
}
#[test]
fn report_captions_roundtrip_and_reject_invalid_edits_atomically() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-layout-compact.xlsx"),
        LIMIT,
    )
    .unwrap();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    pivot.captions = PivotCaptions {
        error: None,
        measure_total: None,
        subtotals: vec![],
        fields: vec![(0, "Region renamed".into()), (5, "Dormant field".into())],
        row_header: Some("row header".into()),
        column_header: Some("clmn header".into()),
        data: Some("Measures & totals".into()),
        grand_total: Some("All <sales>".into()),
    };
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    let expected = pivot.captions.clone();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(book.options.pivots[&id].captions, expected);
        let mut cells = Vec::new();
        for r in 0..30 {
            for c in 0..20 {
                cells.push(
                    book.display(pivot.sheet, pivot.row + r, pivot.column + c, LIMIT)
                        .unwrap(),
                );
            }
        }
        assert!(cells.iter().any(|s| s == "row header"));
        assert!(cells.iter().any(|s| s == "clmn header"));
        assert!(cells.iter().any(|s| s == "All <sales>"));
    }
    let before = book.to_json();
    for fields in [
        vec![(999, "Bad".into())],
        vec![(0, "One".into()), (0, "Two".into())],
        vec![(0, "bad\0name".into())],
    ] {
        let mut invalid = pivot.clone();
        invalid.captions.fields = fields;
        assert!(book.set_pivot(&id, Some(invalid), LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
    let mut invalid = pivot.clone();
    invalid.captions.data = Some("x".repeat(32768));
    assert!(book.set_pivot(&id, Some(invalid), LIMIT).is_err());
    assert_eq!(book.to_json(), before);
    assert!(book.set_pivot(&id, Some(pivot), 1).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn caption_text_and_values_heading_keep_unicode_line_breaks_and_literal_xstring_sequences() {
    let mut book = fixture();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    let name = "項目 _x0041_\tline\nnext\r終";
    pivot.captions.fields = vec![(0, name.into())];
    pivot.captions.data = Some("Measures _x0041_\t\n".into());
    pivot.layout = None;
    pivot.data_axis = Some(safe_bash_rust::commands::spreadsheet::PivotDataAxis {
        rows: true,
        position: 1,
    });
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(excel.options.pivots[&id].captions, pivot.captions);
    assert_eq!(
        excel
            .display(pivot.sheet, pivot.row, pivot.column, LIMIT)
            .unwrap(),
        name
    );
    assert_eq!(
        excel
            .display(pivot.sheet, pivot.row, pivot.column + 1, LIMIT)
            .unwrap(),
        "Measures _x0041_\t\n"
    );
    // The caption follows the source field, not its old numeric coordinate.
    book.edit_axis(pivot.source_sheet, true, pivot.source[1], 1, LIMIT)
        .unwrap();
    assert_eq!(
        book.options.pivots[&id].captions.fields,
        vec![(0, name.into())]
    );
    book.edit_axis(pivot.source_sheet, true, pivot.source[1] + 1, -1, LIMIT)
        .unwrap();
    assert!(book.options.pivots[&id].captions.fields.is_empty());
}

#[test]
fn captions_follow_inserted_and_deleted_fields_including_unused_fields() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-layout-compact.xlsx"),
        LIMIT,
    )
    .unwrap();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    pivot.captions.fields = vec![(0, "Region".into()), (5, "Dormant currency".into())];
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    book.edit_axis(pivot.source_sheet, true, pivot.source[1] + 1, 1, LIMIT)
        .unwrap();
    assert_eq!(
        book.options.pivots[&id].captions.fields,
        vec![(0, "Region".into()), (6, "Dormant currency".into())]
    );
    book.edit_axis(pivot.source_sheet, true, pivot.source[1] + 6, -1, LIMIT)
        .unwrap();
    assert_eq!(
        book.options.pivots[&id].captions.fields,
        vec![(0, "Region".into())]
    );
}
