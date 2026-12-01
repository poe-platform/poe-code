use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn closedxml_original_year_groups_recalculate_and_survive_json_and_excel() {
    // Unmodified ClosedXML 057f5976c788d97e8eac86d1a528bd5411d9386e,
    // Resource/TryToLoad/LO/xlsx/pivot-table/shared-dategroup.xlsx (MIT).
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/closedxml-pivot-dategroup.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.options.pivots.len(), 2);
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for pivot in saved.options.pivots.values() {
            for (year, sum) in [
                ("1965", "163877"),
                ("1989", "181467"),
                ("2000", "40298"),
                ("2004", "327502"),
                ("2007", "399988"),
            ] {
                let row = (pivot.row..pivot.row + 20)
                    .find(|&r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == year)
                    .expect(year);
                assert_eq!(
                    saved
                        .display(pivot.sheet, row, pivot.column + 1, LIMIT)
                        .unwrap(),
                    sum
                );
            }
        }
    }
}

#[test]
fn closedxml_original_nested_date_groups_keep_localized_labels_and_calendar_order() {
    // Unmodified sibling shared-nested-dategroup.xlsx, including the two
    // synthetic cache fields, Hungarian quarter captions, and shared cache.
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/closedxml-pivot-nested-dategroup.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.options.pivots.len(), 2);
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for pivot in saved.options.pivots.values() {
            let labels = (pivot.row..pivot.row + 80)
                .map(|r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap())
                .collect::<Vec<_>>();
            let first = labels.iter().position(|s| s == "1965").unwrap();
            assert_eq!(
                &labels[first..first + 8],
                [
                    "1965", "N.év1", "Jan", "N.év2", "May", "N.év3", "Aug", "1989"
                ]
            );
            let row = pivot.row + first + 2;
            assert_eq!(
                saved
                    .display(pivot.sheet, row, pivot.column + 1, LIMIT)
                    .unwrap(),
                "53274"
            );
        }
    }
}

use safe_bash_rust::commands::spreadsheet::{
    PivotDateFilter, PivotFieldGroup, PivotTable, PivotValue,
};
fn setup(values: &[&str], group_by: &str, start: f64, end: f64, interval: f64) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.add_sheet("Report").unwrap();
    let mut edits = vec![(0, 0, 0, "Value"), (0, 0, 1, "Amount")];
    for (i, value) in values.iter().enumerate() {
        edits.push((0, i + 1, 0, *value));
        edits.push((0, i + 1, 1, "1"));
    }
    book.edit(&edits, LIMIT).unwrap();
    book.set_pivot(
        "groups",
        Some(PivotTable {
            calculated_items: Vec::new(),
            calculated_fields: Vec::new(),
            groupings: vec![PivotFieldGroup {
                items: vec![],
                field: 0,
                base: 0,
                name: None,
                parent: None,
                group_by: group_by.into(),
                start,
                end,
                interval,
                auto_start: false,
                auto_end: false,
                labels: vec![],
            }],
            name: "Groups".into(),
            sheet: 1,
            row: 0,
            column: 0,
            source_sheet: 0,
            source: [0, 0, values.len(), 1],
            source_binding: None,
            rows: vec![0],
            columns: vec![],
            values: vec![PivotValue {
                field: 1,
                aggregate: "sum".into(),
                name: "Amount".into(),
                calculation: None,
            }],
            captions: Default::default(),
            collapsed: vec![],
            data_axis: None,
            subtotals: vec![],
            layout: None,
            filters: vec![],
            row_totals: true,
            column_totals: true,
        }),
        LIMIT,
    )
    .unwrap();
    book
}
fn output(book: &Spreadsheet) -> Vec<(String, String)> {
    (1..40)
        .map(|r| {
            (
                book.display(1, r, 0, LIMIT).unwrap(),
                book.display(1, r, 1, LIMIT).unwrap(),
            )
        })
        .take_while(|(a, _)| !a.is_empty())
        .collect()
}
#[test]
fn libreoffice_numeric_groups_keep_fractional_boundaries_and_inclusive_final_endpoint() {
    // ScDPUtil::getNumGroupStartValue: approximate floor, with the exact end
    // included in the preceding bucket instead of making a one-item bucket.
    let book = setup(
        &["-1", "0", "0.3", "0.4", "0.9", "1", "2"],
        "range",
        0.,
        1.,
        0.1,
    );
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            output(saved),
            [
                ("<0", "1"),
                ("0-0.1", "1"),
                ("0.3-0.4", "1"),
                ("0.4-0.5", "1"),
                ("0.9-1", "2"),
                (">1", "1"),
                ("Grand Total", "7")
            ]
            .map(|(a, b)| (a.into(), b.into()))
        );
    }
}
#[test]
fn libreoffice_calendar_parts_group_across_years_and_keep_leap_day_separate() {
    let serial = |s| PivotDateFilter::parse_input(s, false, LIMIT).unwrap();
    for (part, expected) in [
        ("years", vec![("2023", "2"), ("2024", "2")]),
        ("quarters", vec![("Q1", "4")]),
        ("months", vec![("Feb", "2"), ("Mar", "2")]),
        (
            "days",
            vec![("28-Feb", "1"), ("29-Feb", "1"), ("1-Mar", "2")],
        ),
    ] {
        let book = setup(
            &["2023-02-28", "2023-03-01", "2024-02-29", "2024-03-01"],
            part,
            serial("2023-01-01"),
            serial("2024-12-31"),
            1.,
        );
        for saved in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            let mut expected: Vec<_> = expected
                .iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect();
            expected.push(("Grand Total".into(), "4".into()));
            assert_eq!(output(saved), expected, "{part}");
        }
    }
}

use safe_bash_rust::commands::spreadsheet::Value;
use safe_bash_rust::commands::spreadsheet::{PivotCalculation, PivotFilter, PivotItem};
#[test]
fn grouped_checklists_filter_labels_and_keep_standard_excel_item_indexes() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/closedxml-pivot-nested-dategroup.xlsx"),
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
    let group = pivot
        .groupings
        .iter()
        .find(|g| g.group_by == "years")
        .unwrap();
    assert!(group.field >= 16384);
    let filter = PivotFilter {
        field: group.field,
        selected: None,
        label: None,
        value: None,
        date: None,
    };
    let values = book
        .pivot_filter_values(
            pivot.source_sheet,
            pivot.source,
            &filter,
            Some(group), &[],
            LIMIT,
        )
        .unwrap();
    assert_eq!(
        values
            .iter()
            .map(|(_, label, count, _)| (label.as_str(), *count))
            .collect::<Vec<_>>(),
        [
            ("1965", 3),
            ("1989", 4),
            ("2000", 1),
            ("2004", 7),
            ("2007", 9)
        ]
    );
    let filter = book
        .pivot_filter_selection(
            pivot.source_sheet,
            pivot.source,
            &filter,
            &[(Value::Text("1989".into()), false)],
            Some(group), &[],
            LIMIT,
        )
        .unwrap();
    pivot.filters = vec![filter];
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = &saved.options.pivots[&id];
        let labels = (pivot.row..pivot.row + 80)
            .map(|r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap())
            .collect::<Vec<_>>();
        assert!(!labels.iter().any(|s| s == "1989"));
        assert!(labels.iter().any(|s| s == "1965"));
        assert_eq!(pivot.filters[0].selected.as_ref().unwrap().len(), 4);
    }
}
#[test]
fn derived_groups_collapse_and_keep_named_relative_calculations() {
    let mut book = setup(
        &["2023-01-01", "2023-03-01", "2024-01-01", "2024-03-01"],
        "months",
        44927.,
        45657.,
        1.,
    );
    let mut pivot = book.options.pivots["groups"].clone();
    let mut year = pivot.groupings[0].clone();
    year.field = 16384;
    year.name = Some("Year".into());
    year.group_by = "years".into();
    pivot.groupings.push(year);
    pivot.rows = vec![16384, 0];
    pivot.values[0].calculation = Some(PivotCalculation {
        kind: "difference".into(),
        base_field: Some(16384),
        base_item: Some(PivotItem::Value(Value::Text("2023".into()))),
    });
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    assert!((1..15).any(|r| book.display(1, r, 2, LIMIT).unwrap() == "0"));
    book.set_pivot_expanded("groups", 16384, Value::Text("2023".into()), false, LIMIT)
        .unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let group = saved.options.pivots.values().next().unwrap();
        assert_eq!(group.collapsed[0].field, 16384);
        assert!(
            matches!(group.values[0].calculation.as_ref().unwrap().base_item.as_ref(),Some(PivotItem::Value(Value::Text(s))) if s=="2023")
        );
    }
}
#[test]
fn grouping_validation_and_resource_limits_leave_previous_data_unchanged() {
    let mut book = setup(&["1", "2", "3"], "range", 0., 10., 1.);
    let before = book.to_json();
    for kind in 0..8 {
        let mut pivot = book.options.pivots["groups"].clone();
        let g = &mut pivot.groupings[0];
        match kind {
            0 => g.interval = 0.,
            1 => g.start = f64::NAN,
            2 => g.base = 5,
            3 => g.labels = vec!["wrong count".into()],
            4 => g.parent = Some(0),
            5 => g.field = 16384,
            6 => g.interval = 1e-100,
            _ => {
                g.field = 16384;
                g.name = Some("bad\u{1}".into());
            }
        }
        assert!(
            book.set_pivot("groups", Some(pivot), LIMIT).is_err(),
            "{kind}"
        );
        assert_eq!(book.to_json(), before);
    }
    assert!(
        book.set_pivot("groups", Some(book.options.pivots["groups"].clone()), 100)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn grouped_fields_follow_source_edits_without_becoming_worksheet_columns() {
    let mut book = setup(
        &["2023-01-01", "2024-02-01", "2024-03-01"],
        "months",
        44927.,
        45657.,
        1.,
    );
    let mut pivot = book.options.pivots["groups"].clone();
    let mut year = pivot.groupings[0].clone();
    year.field = 16384;
    year.name = Some("Year".into());
    year.group_by = "years".into();
    pivot.groupings.push(year);
    pivot.rows = vec![16384, 0];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    let before = book.sheets[0].cells.len();
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "Peer")], LIMIT).unwrap();
    let pivot = &book.options.pivots["groups"];
    assert_eq!(pivot.groupings[1].field, 16384);
    assert_eq!(pivot.groupings[1].base, 0);
    assert_eq!(pivot.values[0].field, 2);
    assert_eq!(book.sheets[0].cells.len(), before + 1);
    assert!((1..15).any(|r| book.display(1, r, 0, LIMIT).unwrap() == "2024"));
    book.edit_axis(0, true, 0, -1, LIMIT).unwrap();
    assert!(book.options.pivots["groups"].groupings.is_empty());
    assert!(book.options.pivots["groups"].rows.is_empty());
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "Peer");
}

#[test]
fn time_groups_use_the_formula_clock_in_both_excel_date_systems() {
    let serial = |s, date1904| PivotDateFilter::parse_input(s, date1904, LIMIT).unwrap();
    for date1904 in [false, true] {
        for (part, expected) in [
            ("hours", vec![("01", "2"), ("02", "1")]),
            ("minutes", vec![("02", "2"), ("03", "1")]),
            ("seconds", vec![("03", "2"), ("04", "1")]),
        ] {
            let values = [
                "2024-01-01T01:02:03",
                "2024-01-01T01:02:04",
                "2024-01-01T02:03:03",
            ]
            .map(|s| serial(s, date1904).to_string());
            let mut book = setup(
                &values.iter().map(String::as_str).collect::<Vec<_>>(),
                part,
                serial("2024-01-01", date1904),
                serial("2024-01-02", date1904),
                1.,
            );
            book.options.date1904 = date1904;
            book.edit(&[], LIMIT).unwrap();
            for saved in [
                &book,
                &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            ] {
                let mut expected: Vec<_> = expected
                    .iter()
                    .map(|(a, b)| (a.to_string(), b.to_string()))
                    .collect();
                expected.push(("Grand Total".into(), "3".into()));
                assert_eq!(output(saved), expected, "{part} {date1904}");
            }
        }
    }
}

#[test]
fn interleaved_derived_cache_fields_map_to_original_worksheet_columns() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut book = setup(&["2023-01-01", "2024-01-01"], "years", 44927., 45657., 1.);
    let mut pivot = book.options.pivots["groups"].clone();
    pivot.groupings[0].field = 16384;
    pivot.groupings[0].name = Some("Year".into());
    pivot.rows = vec![16384];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    fn swap(xml: &str, tag: &str) -> String {
        let start = xml.find(&format!("<{tag} ")).unwrap();
        let end_tag = format!("</{tag}>");
        let mut rest = &xml[start..];
        let mut fields = Vec::new();
        for _ in 0..3 {
            let end = rest.find(&end_tag).unwrap() + end_tag.len();
            fields.push(&rest[..end]);
            rest = &rest[end..];
        }
        format!(
            "{}{}{}{}{}",
            &xml[..start],
            fields[0],
            fields[2],
            fields[1],
            rest
        )
    }
    for part in &mut parts {
        if part.name.contains("pivotCacheDefinition") && part.name.ends_with(".xml") {
            part.content =
                swap(std::str::from_utf8(&part.content).unwrap(), "cacheField").into_bytes();
        }
        if part.name.contains("pivotTables/pivotTable") && part.name.ends_with(".xml") {
            let xml = swap(std::str::from_utf8(&part.content).unwrap(), "pivotField")
                .replace("<field x=\"2\"/>", "<field x=\"1\"/>")
                .replace("fld=\"1\" subtotal=", "fld=\"2\" subtotal=");
            part.content = xml.into_bytes();
        }
    }
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let pivot = book.options.pivots.values().next().unwrap();
    assert_eq!(pivot.rows, [16384]);
    assert_eq!(pivot.values[0].field, 1);
    assert_eq!(
        output(&book),
        [("2023", "1"), ("2024", "1"), ("Grand Total", "2")].map(|(a, b)| (a.into(), b.into()))
    );
}

#[test]
fn closedxml_original_numeric_groups_keep_interval_captions_and_totals() {
    // Same pinned ClosedXML TryToLoad corpus: shared-numgroup.xlsx, unmodified.
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/closedxml-pivot-numgroup.xlsx"),
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.options.pivots.len(), 2);
        for pivot in saved.options.pivots.values() {
            for (label, sum) in [
                ("32674-47673", "193380"),
                ("47674-62673", "213655"),
                ("62674-77673", "185522"),
                ("77674-92673", "250150"),
                ("92674-107673", "270425"),
            ] {
                let row = (pivot.row..pivot.row + 15)
                    .find(|&r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == label)
                    .expect(label);
                assert_eq!(
                    saved
                        .display(pivot.sheet, row, pivot.column + 1, LIMIT)
                        .unwrap(),
                    sum
                );
            }
        }
    }
}
