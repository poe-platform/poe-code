use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{PivotCaptions, PivotFilter, PivotTable, PivotValue, Spreadsheet, Value},
};
const LIMIT: usize = 16 * 1024 * 1024;
const LAST: usize = 1_048_575;

fn setup() -> (Spreadsheet, PivotTable) {
    let mut book = Spreadsheet::new();
    book.add_sheet("Report").unwrap();
    book.edit(
        &[
            (0, 0, 0, "Item"),
            (0, 0, 1, "Amount"),
            (0, 1, 0, "Apple"),
            (0, 1, 1, "10"),
            (0, 2, 0, "Apple"),
            (0, 2, 1, "20"),
            (0, 3, 0, "Pear"),
            (0, 3, 1, "30"),
            (0, 4, 0, "Plum"),
            (0, 4, 1, "40"),
        ],
        LIMIT,
    )
    .unwrap();
    let pivot = PivotTable {
        calculated_items: Vec::new(),
        calculated_fields: Vec::new(),
        groupings: Vec::new(),
        captions: PivotCaptions::default(),
        collapsed: Vec::new(),
        name: "Sales".into(),
        sheet: 1,
        row: 0,
        column: 0,
        source_sheet: 0,
        source: [0, 0, 4, 1],
        source_binding: None,
        rows: vec![0],
        columns: vec![],
        values: vec![PivotValue {
            field: 1,
            aggregate: "sum".into(),
            name: "Amount".into(),
            calculation: None,
        }],
        data_axis: None,
        subtotals: vec![],
        layout: None,
        filters: vec![],
        row_totals: true,
        column_totals: true,
    };
    (book, pivot)
}

fn cells(book: &Spreadsheet) -> Vec<String> {
    (0..12)
        .flat_map(|r| (0..8).map(move |c| book.display(1, r, c, LIMIT).unwrap()))
        .collect()
}

#[test]
fn whole_column_pivots_refresh_after_far_away_edits_and_roundtrips() {
    let (mut book, mut pivot) = setup();
    pivot.source[2] = LAST;
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "30");
    let exported = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&exported).unwrap();
    let xml = String::from_utf8(
        parts
            .iter()
            .find(|p| p.name == "xl/pivotCache/pivotCacheDefinition1.xml")
            .unwrap()
            .content
            .clone(),
    )
    .unwrap();
    assert!(xml.contains("A1:B1048576"), "{xml}");
    assert!(xml.contains("recordCount=\"1048575\""), "{xml}");
    for mut saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&exported, LIMIT).unwrap(),
    ] {
        assert_eq!(saved.options.pivots.len(), 1);
        assert_eq!(cells(&saved), cells(&book));
        saved
            .edit(&[(0, LAST, 0, "Apple"), (0, LAST, 1, "70")], LIMIT)
            .unwrap();
        assert_eq!(saved.display(1, 1, 1, LIMIT).unwrap(), "100");
        saved
            .edit(&[(0, LAST, 0, ""), (0, LAST, 1, "")], LIMIT)
            .unwrap();
        assert_eq!(cells(&saved), cells(&book));
    }
}

#[test]
fn importing_entire_columns_promotes_cached_results_to_live_pivots() {
    let (mut book, pivot) = setup();
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let cache = parts
        .iter_mut()
        .find(|p| p.name == "xl/pivotCache/pivotCacheDefinition1.xml")
        .unwrap();
    let xml = String::from_utf8(cache.content.clone()).unwrap();
    assert!(xml.contains("A1:B5"));
    cache.content = xml.replace("A1:B5", "A1:B1048576").into_bytes();
    let mut imported = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert_eq!(imported.options.pivots.len(), 1);
    imported
        .edit(&[(0, LAST, 0, "Apple"), (0, LAST, 1, "70")], LIMIT)
        .unwrap();
    assert_eq!(imported.display(1, 1, 1, LIMIT).unwrap(), "100");
}

#[test]
fn filter_counts_include_every_absent_record_and_keep_empty_text_distinct() {
    let (mut book, _) = setup();
    book.edit(&[(0, 9, 0, "=\"\""), (0, LAST, 0, "=\"Apple\"")], LIMIT)
        .unwrap();
    let filter = PivotFilter {
        field: 0,
        selected: None,
        date: None,
        label: None,
        value: None,
    };
    let values = book
        .pivot_filter_values(0, [0, 0, LAST, 1], &filter, None, &[], LIMIT)
        .unwrap();
    let count = |wanted| values.iter().find(|(v, _, _, _)| *v == wanted).unwrap().2;
    assert_eq!(count(Value::Empty), LAST - 6);
    assert_eq!(count(Value::Text("".into())), 1);
    assert_eq!(count(Value::Text("Apple".into())), 3);
    assert_eq!(values.iter().map(|v| v.2).sum::<usize>(), LAST);
}

#[test]
fn missing_records_do_not_change_any_aggregate_or_calculated_field() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    let (mut reference, mut pivot) = setup();
    // One entirely absent row represents the blank category. Explicit empty
    // text, zero, an error, and booleans remain real, independent records.
    reference
        .edit(
            &[
                (0, 6, 0, "Apple"),
                (0, 6, 1, "=\"\""),
                (0, 7, 0, "Pear"),
                (0, 7, 1, "0"),
                (0, 8, 0, "Plum"),
                (0, 8, 1, "TRUE"),
                (0, 9, 0, "Error"),
                (0, 9, 1, "=1/0"),
            ],
            LIMIT,
        )
        .unwrap();
    pivot.source[2] = 10;
    for aggregate in [
        "sum",
        "count",
        "countNums",
        "average",
        "min",
        "max",
        "product",
        "stdDev",
        "stdDevp",
        "var",
        "varp",
    ] {
        pivot.values[0].aggregate = aggregate.into();
        reference
            .set_pivot("sales", Some(pivot.clone()), LIMIT)
            .unwrap();
        let mut sparse = Spreadsheet::from_json(&reference.to_json(), LIMIT).unwrap();
        let mut full = pivot.clone();
        full.source[2] = LAST;
        sparse.set_pivot("sales", Some(full), LIMIT).unwrap();
        assert_eq!(cells(&sparse), cells(&reference), "{aggregate}");
    }
    let mut remaining = LIMIT;
    pivot.calculated_fields.push(
        PivotCalculatedField::new(
            16_384,
            "Adjusted".into(),
            "=Amount+7".into(),
            &[(1, "Amount".into())],
            &mut remaining,
        )
        .unwrap(),
    );
    pivot.values = vec![PivotValue {
        field: 16_384,
        aggregate: "sum".into(),
        name: "Adjusted".into(),
        calculation: None,
    }];
    reference
        .set_pivot("sales", Some(pivot.clone()), LIMIT)
        .unwrap();
    let mut sparse = Spreadsheet::from_json(&reference.to_json(), LIMIT).unwrap();
    pivot.source[2] = LAST;
    sparse.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(cells(&sparse), cells(&reference));
}

#[test]
fn formula_spills_and_future_spill_growth_participate_in_the_source() {
    let (mut book, mut pivot) = setup();
    book.edit(&[(0, 5, 0, "=\"Apple\""), (0, 5, 1, "=SEQUENCE(3)")], LIMIT)
        .unwrap();
    pivot.source[2] = LAST;
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "31");
    let filter = PivotFilter {
        field: 1,
        selected: None,
        date: None,
        label: None,
        value: None,
    };
    let values = book
        .pivot_filter_values(0, [0, 0, LAST, 1], &filter, None, &[], LIMIT)
        .unwrap();
    assert_eq!(
        values.iter().find(|v| v.0 == Value::Empty).unwrap().2,
        LAST - 7
    );
    book.edit(&[(0, 5, 1, "=SEQUENCE(5)")], LIMIT).unwrap();
    let total = (1..10)
        .find(|&r| book.display(1, r, 0, LIMIT).unwrap() == "Grand Total")
        .unwrap();
    assert_eq!(book.display(1, total, 1, LIMIT).unwrap(), "115");
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(cells(&saved), cells(&book));
}

#[test]
fn existing_upstream_grouping_and_calculated_item_fixtures_allow_sparse_sources() {
    // Extend the original, already ported LibreOffice/ClosedXML/Formulon
    // workbooks. An extra absent row and a million absent rows must have the
    // same category/aggregate output, including automatic bounds and formulas.
    for bytes in [
        &include_bytes!("../fixtures/closedxml-pivot-dategroup.xlsx")[..],
        &include_bytes!("../fixtures/closedxml-pivot-numgroup.xlsx")[..],
        &include_bytes!("../fixtures/closedxml-pivot-nested-dategroup.xlsx")[..],
        &include_bytes!("../fixtures/libreoffice-pivot-grouped-calculated.xlsx")[..],
        &include_bytes!("../fixtures/libreoffice-pivot-calculated.xlsx")[..],
        &include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx")[..],
        &include_bytes!("../fixtures/formulon-pivot-item-intersections.xlsx")[..],
        &include_bytes!("../fixtures/pivot-calculated-item.xlsx")[..],
    ] {
        let mut reference = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let pivots: Vec<_> = reference
            .options
            .pivots
            .iter()
            .map(|(id, p)| (id.clone(), p.clone()))
            .collect();
        assert!(!pivots.is_empty());
        for (id, mut pivot) in pivots {
            assert!(pivot.source_sheet != pivot.sheet || pivot.column > pivot.source[3]);
            pivot.source[2] = reference.sheets[pivot.source_sheet]
                .cells
                .keys()
                .filter(|(_, c)| *c >= pivot.source[1] && *c <= pivot.source[3])
                .map(|(r, _)| *r)
                .max()
                .unwrap()
                + 1;
            reference.set_pivot(&id, Some(pivot), LIMIT).unwrap();
        }
        let mut sparse = Spreadsheet::from_json(&reference.to_json(), LIMIT).unwrap();
        let pivots: Vec<_> = sparse
            .options
            .pivots
            .iter()
            .map(|(id, p)| (id.clone(), p.clone()))
            .collect();
        for (id, mut pivot) in pivots {
            pivot.source[2] = LAST;
            sparse.set_pivot(&id, Some(pivot), LIMIT).unwrap();
        }
        let exported = sparse.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        assert_eq!(
            reopened.options.pivots.len(),
            reference.options.pivots.len()
        );
        for saved in [&sparse, &reopened] {
            for pivot in reference.options.pivots.values() {
                for r in pivot.row..pivot.row + 60 {
                    for c in pivot.column..pivot.column + 20 {
                        assert_eq!(
                            saved.display(pivot.sheet, r, c, LIMIT).unwrap(),
                            reference.display(pivot.sheet, r, c, LIMIT).unwrap(),
                            "{} {r},{c}",
                            pivot.name
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn grouping_checklists_and_value_filters_preserve_blank_multiplicity() {
    use safe_bash_rust::commands::spreadsheet::{PivotFieldGroup, PivotValueFilter};
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 1, 0, "10"),
            (0, 2, 0, "20"),
            (0, 3, 0, "25"),
            (0, 4, 0, "35"),
        ],
        LIMIT,
    )
    .unwrap();
    let group = PivotFieldGroup {
        field: 0,
        base: 0,
        name: None,
        parent: None,
        group_by: "range".into(),
        start: 0.,
        end: 40.,
        interval: 10.,
        auto_start: true,
        auto_end: true,
        items: vec![],
        labels: vec![],
    };
    let mut filter = PivotFilter {
        field: 0,
        selected: None,
        date: None,
        label: None,
        value: None,
    };
    let values = book
        .pivot_filter_values(0, [0, 0, LAST, 1], &filter, Some(&group), &[], LIMIT)
        .unwrap();
    assert_eq!(
        values.iter().find(|v| v.0 == Value::Empty).unwrap().2,
        LAST - 4
    );
    assert_eq!(values.iter().map(|v| v.2).sum::<usize>(), LAST);
    pivot.groupings.push(group);
    filter.value = Some(PivotValueFilter {
        operator: "greaterThan".into(),
        measure: Some(0),
        value: 30.,
        second: None,
    });
    pivot.filters.push(filter);
    pivot.source[2] = 5;
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    let expected = cells(&book);
    pivot.source[2] = LAST;
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(cells(&book), expected);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(cells(&reopened), expected);
}
