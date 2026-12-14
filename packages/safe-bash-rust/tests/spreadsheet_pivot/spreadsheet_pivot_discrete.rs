use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn closedxml_original_discrete_groups_keep_numbers_and_named_groups() {
    // Unmodified ClosedXML 057f5976c788d97e8eac86d1a528bd5411d9386e (MIT),
    // Resource/TryToLoad/LO/xlsx/pivot-table/shared-group-field.xlsx.
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-discrete.xlsx"),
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
            assert_eq!(
                (pivot.row + 1..pivot.row + 7)
                    .map(|r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap())
                    .collect::<Vec<_>>(),
                ["Csoport1", "Csoport2", "Csoport3", "16", "17", "18"]
            );
            for (label, first, second) in [
                ("Csoport1", "15", "20"),
                ("Csoport2", "40", "45"),
                ("Csoport3", "65", "70"),
                ("16", "16", "17"),
                ("17", "17", "18"),
                ("18", "18", "19"),
            ] {
                let row = (pivot.row..pivot.row + 8)
                    .find(|&r| saved.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == label)
                    .expect(label);
                assert_eq!(
                    saved
                        .display(pivot.sheet, row, pivot.column + 1, LIMIT)
                        .unwrap(),
                    first
                );
                assert_eq!(
                    saved
                        .display(pivot.sheet, row, pivot.column + 2, LIMIT)
                        .unwrap(),
                    second
                );
            }
        }
    }
}

use safe_bash_rust::commands::spreadsheet::{
    PivotFieldGroup, PivotFilter, PivotTable, PivotValue, Value,
};
fn text(s: &str) -> Value<String> {
    Value::Text(s.into())
}
fn grouped(values: &[&str], items: Vec<(Value<String>, Vec<Value<String>>)>) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.add_sheet("Summary").unwrap();
    let mut edits = vec![(0, 0, 0, "Source"), (0, 0, 1, "Amount")];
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
            name: "Grouped".into(),
            sheet: 1,
            row: 0,
            column: 0,
            source_sheet: 0,
            source: [0, 0, values.len(), 1],
            source_binding: None,
            rows: vec![16384],
            columns: vec![],
            values: vec![PivotValue {
                field: 1,
                aggregate: "sum".into(),
                name: "Total".into(),
                calculation: None,
            }],
            filters: vec![],
            row_totals: true,
            column_totals: true,
            layout: None,
            data_axis: None,
            subtotals: vec![],
            captions: Default::default(),
            collapsed: vec![],
            groupings: vec![PivotFieldGroup {
                field: 16384,
                base: 0,
                name: Some("Group".into()),
                parent: None,
                group_by: "discrete".into(),
                start: 0.,
                end: 0.,
                interval: 1.,
                auto_start: false,
                auto_end: false,
                labels: vec![],
                items,
            }],
        }),
        LIMIT,
    )
    .unwrap();
    book
}
fn filter() -> PivotFilter {
    PivotFilter {
        field: 16384,
        selected: None,
        label: None,
        date: None,
        value: None,
    }
}

#[test]
fn typed_group_labels_and_members_do_not_coerce_numbers_text_booleans_or_blanks() {
    let book = grouped(
        &["1", "2", "'1", "'2", "TRUE", "FALSE", ""],
        vec![
            (
                Value::Number(42.),
                vec![Value::Number(1.), Value::Number(2.)],
            ),
            (text("42"), vec![text("1"), text("2")]),
            (
                Value::Bool(true),
                vec![Value::Bool(true), Value::Bool(false)],
            ),
            (Value::Empty, vec![Value::Empty]),
        ],
    );
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = saved.options.pivots.values().next().unwrap();
        let values = saved
            .pivot_filter_values(0, pivot.source, &filter(), Some(&pivot.groupings[0]), &[], LIMIT)
            .unwrap();
        assert_eq!(
            values
                .iter()
                .map(|(_, s, n, b)| (s.as_str(), *n, *b))
                .collect::<Vec<_>>(),
            [
                ("42", 2, true),
                ("42", 2, true),
                ("TRUE", 2, true),
                ("(blank)", 1, true)
            ]
        );
        assert!(matches!(&values[0].0,Value::Number(n) if *n==42.));
        assert!(matches!(&values[1].0,Value::Text(s) if s=="42"));
        assert!(matches!(&values[2].0, Value::Bool(true)));
        assert!(matches!(&values[3].0, Value::Empty));
        let rows: Vec<_> = (1..5).map(|r| (
            saved.display(1, r, 0, LIMIT).unwrap(),
            saved.display(1, r, 1, LIMIT).unwrap(),
        )).collect();
        assert_eq!(rows.iter().filter(|(label, value)| label == "42" && value == "2").count(), 2);
        assert!(rows.contains(&("TRUE".into(), "2".into())));
    }
}

#[test]
fn new_source_items_remain_ungrouped_and_absent_members_survive_excel_refresh() {
    let mut book = grouped(
        &["East", "West", "North"],
        vec![(text("Region"), vec![text("East"), text("West")])],
    );
    book.edit(&[(0, 1, 0, "South")], LIMIT).unwrap();
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let pivot = book.options.pivots.values().next().unwrap();
    let values = book
        .pivot_filter_values(0, pivot.source, &filter(), Some(&pivot.groupings[0]), &[], LIMIT)
        .unwrap();
    assert_eq!(
        values
            .iter()
            .map(|(_, s, n, _)| (s.as_str(), *n))
            .collect::<Vec<_>>(),
        // The exported pivot item order follows first source occurrence.
        [("South", 1), ("Region", 1), ("North", 1)]
    );
    book.edit(&[(0, 1, 0, "EAST")], LIMIT).unwrap();
    let row = (1..4).find(|&r| book.display(1, r, 0, LIMIT).unwrap() == "Region").unwrap();
    assert_eq!(book.display(1, row, 1, LIMIT).unwrap(), "2");
}

#[test]
fn discrete_filter_selection_and_collapsed_members_remain_typed_after_roundtrip() {
    let mut book = grouped(
        &["1", "2", "'1", "'2", "5"],
        vec![
            (
                Value::Number(42.),
                vec![Value::Number(1.), Value::Number(2.)],
            ),
            (text("42"), vec![text("1"), text("2")]),
        ],
    );
    let mut pivot = book.options.pivots["groups"].clone();
    pivot.rows.push(0);
    pivot.filters = vec![
        book.pivot_filter_selection(
            0,
            pivot.source,
            &filter(),
            &[(text("42"), false)],
            Some(&pivot.groupings[0]), &[],
            LIMIT,
        )
        .unwrap(),
    ];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    book.set_pivot_expanded("groups", 16384, Value::Number(42.), false, LIMIT)
        .unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = saved.options.pivots.values().next().unwrap();
        assert!(matches!(pivot.collapsed[0].items.as_slice(),[Value::Number(n)] if *n==42.));
        assert!(
            !pivot.filters[0]
                .selected
                .as_ref()
                .unwrap()
                .iter()
                .any(|v| matches!(v,Value::Text(s) if s=="42"))
        );
        let row = (1..5).find(|&r| saved.display(1, r, 0, LIMIT).unwrap() == "42").unwrap();
        assert_eq!(saved.display(1, row, 2, LIMIT).unwrap(), "2");
    }
}

#[test]
fn nested_manual_cache_groups_flatten_to_source_members_and_keep_hierarchy() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut book = grouped(
        &["East", "West", "North"],
        vec![
            (text("Coast"), vec![text("East"), text("West")]),
            (text("Inland"), vec![text("North")]),
        ],
    );
    let mut pivot = book.options.pivots["groups"].clone();
    let mut upper = pivot.groupings[0].clone();
    upper.field = 16385;
    upper.name = Some("Upper".into());
    upper.items = vec![(
        text("Everywhere"),
        vec![text("East"), text("West"), text("North")],
    )];
    pivot.groupings[0].parent = Some(16385);
    pivot.groupings.push(upper);
    pivot.rows = vec![16385, 16384, 0];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    for part in &mut parts {
        if part.name.contains("pivotCacheDefinition") && part.name.ends_with(".xml") {
            let xml = std::str::from_utf8(&part.content).unwrap();
            let start = xml.find("<cacheField name=\"Upper\"").unwrap();
            let (prefix, group) = xml.split_at(start);
            let group = group
                .replacen("<fieldGroup base=\"0\">", "<fieldGroup base=\"2\">", 1)
                .replacen(
                    "<discretePr count=\"3\"><x v=\"0\"/><x v=\"0\"/><x v=\"0\"/>",
                    "<discretePr count=\"2\"><x v=\"0\"/><x v=\"0\"/>",
                    1,
                );
            assert_ne!(group, &xml[start..]);
            part.content = format!("{prefix}{group}").into_bytes();
        }
    }
    let imported = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    for saved in [
        &imported,
        &Spreadsheet::import_xlsx(&imported.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = saved.options.pivots.values().next().unwrap();
        assert_eq!(pivot.groupings[1].base, 0);
        assert_eq!(pivot.groupings[0].parent, Some(16385));
        assert_eq!(saved.display(1, 1, 0, LIMIT).unwrap(), "Everywhere");
        assert_eq!(saved.display(1, 1, 1, LIMIT).unwrap(), "Coast");
        assert_eq!(saved.display(1, 1, 3, LIMIT).unwrap(), "1");
    }
}

#[test]
fn malformed_discrete_mappings_are_rejected_without_partial_import() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for (from, to) in [
        ("<discretePr count=\"18\">", "<discretePr count=\"17\">"),
        ("<x v=\"3\"/>", "<x v=\"99\"/>"),
        ("<fieldGroup base=\"0\">", "<fieldGroup base=\"14\">"),
        ("<groupItems count=\"6\">", "<groupItems count=\"5\">"),
        ("<s v=\"Csoport2\"/>", "<s v=\"Csoport1\"/>"),
    ] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/closedxml-pivot-discrete.xlsx")).unwrap();
        for part in &mut parts {
            if part.name.contains("pivotCacheDefinition") && part.name.ends_with(".xml") {
                let xml = std::str::from_utf8(&part.content).unwrap();
                assert!(xml.contains(from));
                part.content = xml.replacen(from, to, 1).into_bytes();
            }
        }
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err(),
            "{from}"
        );
    }
}

#[test]
fn ambiguous_members_and_invalid_labels_do_not_replace_a_valid_group() {
    let mut book = grouped(
        &["East", "West"],
        vec![(text("Both"), vec![text("East"), text("West")])],
    );
    for mutation in 0..5 {
        let before = book.to_json();
        let mut pivot = book.options.pivots["groups"].clone();
        let group = &mut pivot.groupings[0];
        match mutation {
            0 => group.items.push((text("both"), vec![text("North")])),
            1 => group.items.push((text("Other"), vec![text("EAST")])),
            2 => group.items[0].0 = text("Bad\u{0}label"),
            3 => group.items[0].1.push(Value::Number(f64::NAN)),
            _ => group.items.clear(),
        }
        assert!(book.set_pivot("groups", Some(pivot), LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
    let pivot = &book.options.pivots["groups"];
    assert!(
        book.pivot_filter_values(0, pivot.source, &filter(), Some(&pivot.groupings[0]), &[], 64)
            .is_err()
    );
}

#[test]
fn discrete_fields_follow_column_insertions_and_deletion_without_capturing_peers() {
    let mut book = grouped(
        &["East", "West"],
        vec![(text("Both"), vec![text("East"), text("West")])],
    );
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    assert_eq!(book.options.pivots["groups"].groupings[0].base, 0);
    book.edit(&[(0, 0, 0, "Peer")], LIMIT).unwrap();
    assert_eq!(book.display(1, 1, 0, LIMIT).unwrap(), "Both");
    book.edit_axis(0, true, 1, -1, LIMIT).unwrap();
    assert!(book.options.pivots["groups"].groupings.is_empty());
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "Peer");
}

#[test]
fn numeric_group_indexes_do_not_capture_raw_numbers_or_text_calculation_bases() {
    use safe_bash_rust::commands::spreadsheet::{PivotCalculation, PivotItem};
    let mut book = grouped(
        &["1", "2", "'1", "'2", "0"],
        vec![
            (
                Value::Number(42.),
                vec![Value::Number(1.), Value::Number(2.)],
            ),
            (text("42"), vec![text("1"), text("2")]),
        ],
    );
    book.edit(&[(0, 3, 1, "3"), (0, 4, 1, "3")], LIMIT).unwrap();
    let mut pivot = book.options.pivots["groups"].clone();
    pivot.values[0].calculation = Some(PivotCalculation {
        kind: "difference".into(),
        base_field: Some(16384),
        base_item: Some(PivotItem::Value(Value::Number(42.))),
    });
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            (1..4)
                .map(|row| saved.display(1, row, 1, LIMIT).unwrap())
                .collect::<Vec<_>>(),
            ["-1", "", "4"]
        );
        assert_eq!(saved.display(1, 1, 0, LIMIT).unwrap(), "0");
    }
}

#[test]
fn regrouping_existing_groups_flattens_members_and_keeps_unselected_groups() {
    // LibreOffice abf91474804c, ScDBFunc::GroupDataPilot: AddElementsFromGroup
    // copies selected members; unselected groups retain their labels/members.
    let mut book = grouped(
        &["A", "a", "B", "C", "D", "1", "'1"],
        vec![
            (text("First"), vec![text("A"), text("B")]),
            (text("Second"), vec![text("C")]),
            (text("Other"), vec![text("D"), text("Absent")]),
        ],
    );
    let mut pivot = book.options.pivots["groups"].clone();
    let outer = pivot.groupings[0]
        .regroup(
            &[text("FIRST"), text("Second"), text("first")],
            text("Combined"),
            16385,
            "Outer".into(),
            LIMIT,
        )
        .unwrap();
    assert_eq!(outer.base, 0);
    let mut expected = outer.clone();
    expected.items = vec![
        (text("Other"), vec![text("D"), text("Absent")]),
        (text("Combined"), vec![text("A"), text("B"), text("C")]),
    ];
    assert_eq!(outer.to_json(), expected.to_json());
    pivot.groupings[0].parent = Some(outer.field);
    pivot.groupings.push(outer);
    pivot.rows = vec![16385, 16384];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let pivot = saved.options.pivots.values().next().unwrap();
        assert_eq!(pivot.groupings.len(), 2);
        let parent = pivot
            .groupings
            .iter()
            .find(|g| g.name.as_deref() == Some("Outer"))
            .unwrap();
        assert!(parent.items.iter().any(|(label, members)| {
            matches!(label, Value::Text(s) if s == "Other")
                && members
                    .iter()
                    .any(|v| matches!(v, Value::Text(s) if s == "Absent"))
        }));
        let labels = (0..30)
            .map(|row| saved.display(1, row, 0, LIMIT).unwrap())
            .collect::<Vec<_>>();
        assert!(labels.contains(&"Combined".into()), "{labels:?}");
        assert!(labels.contains(&"Other".into()), "{labels:?}");
        assert!(labels.contains(&"Grand Total".into()), "{labels:?}");
    }
}

#[test]
fn regrouping_keeps_number_text_blank_boolean_and_error_selections_distinct() {
    let book = grouped(
        &["1", "'1", "TRUE", "", "=NA()"],
        vec![
            (Value::Number(7.), vec![Value::Number(1.)]),
            (text("7"), vec![text("1")]),
        ],
    );
    let source = &book.options.pivots["groups"].groupings[0];
    let outer = source
        .regroup(
            &[
                Value::Number(7.),
                Value::Bool(true),
                Value::Empty,
                Value::Error("#N/A".into()),
            ],
            text("Selected"),
            16385,
            "Typed".into(),
            LIMIT,
        )
        .unwrap();
    assert!(matches!(&outer.items[0].0, Value::Text(s) if s == "7"));
    assert!(matches!(outer.items[0].1.as_slice(), [Value::Text(s)] if s == "1"));
    let members = &outer.items[1].1;
    assert_eq!(members.len(), 4);
    assert!(
        members
            .iter()
            .any(|v| matches!(v, Value::Number(n) if *n == 1.))
    );
    assert!(members.iter().any(|v| matches!(v, Value::Bool(true))));
    assert!(members.iter().any(|v| matches!(v, Value::Empty)));
    assert!(
        members
            .iter()
            .any(|v| matches!(v, Value::Error(s) if s == "#N/A"))
    );
    let before = source.to_json();
    assert!(
        source
            .regroup(&[], text("Empty"), 16385, "Typed".into(), LIMIT)
            .is_err()
    );
    assert!(
        source
            .regroup(
                &[Value::Number(7.)],
                text("7"),
                16385,
                "Typed".into(),
                LIMIT
            )
            .is_err()
    );
    assert!(
        source
            .regroup(
                &[Value::Number(7.)],
                text("Tiny budget"),
                16385,
                "Typed".into(),
                32
            )
            .is_err()
    );
    assert!(
        source
            .regroup(
                &[Value::Number(7.)],
                text("Bad field"),
                16384,
                "Typed".into(),
                LIMIT
            )
            .is_err()
    );
    assert_eq!(source.to_json(), before);
}

#[test]
fn original_closedxml_groups_can_be_combined_without_losing_absent_cache_items() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-discrete.xlsx"),
        LIMIT,
    )
    .unwrap();
    let pivot = book.options.pivots.values().next().unwrap();
    let group = &pivot.groupings[0];
    let outer = group
        .regroup(
            &[text("Csoport1"), text("Csoport2")],
            text("Combined"),
            16385,
            "Combined field".into(),
            LIMIT,
        )
        .unwrap();
    assert_eq!(outer.items.len(), 5);
    assert_eq!(outer.items.last().unwrap().1.len(), 10);
    assert!(outer.items.iter().any(
        |(label, members)| matches!(label, Value::Number(n) if *n == 16.)
            && matches!(members.as_slice(), [Value::Number(n)] if *n == 16.)
    ));
}

// LibreOffice abf91474804c dptabres.cxx ScDPGroupCompare and dpgroup.cxx
// IsInGroup/HasCommonElement restrict empty members to their own groups.
#[test]
fn empty_manual_groups_keep_membership_filters_and_source_edits() {
    let mut book = grouped(
        &["A", "B", "C", "D", "Unassigned"],
        vec![
            (text("First"), vec![text("A"), text("B")]),
            (text("Second"), vec![text("C"), text("D")]),
            (text("Dormant"), vec![text("Z")]),
            (text("Empty"), vec![]),
        ],
    );
    book.edit(&[(0, 2, 1, "0"), (0, 4, 1, "0")], LIMIT).unwrap();
    let mut pivot = book.options.pivots["groups"].clone();
    pivot.rows = vec![16384, 0];
    let mut layout = safe_bash_rust::commands::spreadsheet::PivotLayout {
        compact: false,
        outline: false,
        compact_data: false,
        outline_data: false,
        hide_values_row: true,
        indent: 1,
        fields: vec![],
    };
    for field in [16384, 0] {
        let mut options = layout.field(field);
        options.show_all = true;
        options.repeat_labels = true;
        layout.fields.push(options);
    }
    pivot.layout = Some(layout);
    pivot.filters = vec![PivotFilter {
        field: 1,
        selected: Some(vec![Value::Number(1.)]),
        label: None,
        date: None,
        value: None,
    }];
    book.set_pivot("groups", Some(pivot.clone()), LIMIT)
        .unwrap();
    let rows = |book: &Spreadsheet| {
        (1..12)
            .map(|r| {
                (0..3)
                    .map(|c| book.display(1, r, c, LIMIT).unwrap())
                    .collect::<Vec<_>>()
            })
            .filter(|r| r.iter().any(|s| !s.is_empty()))
            .collect::<Vec<_>>()
    };
    let expected = vec![
        vec!["Dormant", "Z", ""],
        vec!["Empty", "", ""],
        vec!["First", "A", "1"],
        vec!["First", "B", ""],
        vec!["Second", "C", "1"],
        vec!["Second", "D", ""],
        vec!["Unassigned", "Unassigned", "1"],
        vec!["Grand Total", "", "3"],
    ];
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(rows(saved), expected);
    }
    // The base field's own selection still wins over show-all.
    pivot.filters.push(PivotFilter {
        field: 0,
        selected: Some(vec![text("A"), text("C")]),
        label: None,
        date: None,
        value: None,
    });
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    assert_eq!(
        rows(&book),
        vec![
            vec!["Dormant", "", ""],
            vec!["Empty", "", ""],
            vec!["First", "A", "1"],
            vec!["Second", "C", "1"],
            vec!["Unassigned", "", ""],
            vec!["Grand Total", "", "2"]
        ]
    );
    book.edit(&[(0, 2, 0, "A"), (0, 2, 1, "1")], LIMIT).unwrap();
    assert!(rows(&book).contains(&vec!["First".into(), "A".into(), "2".into()]));
}

#[test]
fn nested_empty_manual_groups_share_members_in_either_axis_order() {
    let mut book = grouped(
        &["A", "B", "C"],
        vec![
            (text("First"), vec![text("A")]),
            (text("Second"), vec![text("B")]),
            (text("Third"), vec![text("C")]),
        ],
    );
    book.edit(&[(0, 2, 1, "0")], LIMIT).unwrap();
    let mut pivot = book.options.pivots["groups"].clone();
    let outer = pivot.groupings[0]
        .regroup(
            &[text("First"), text("Second")],
            text("Combined"),
            16385,
            "Outer".into(),
            LIMIT,
        )
        .unwrap();
    pivot.groupings[0].parent = Some(16385);
    pivot.groupings.push(outer);
    pivot.filters = vec![PivotFilter {
        field: 1,
        selected: Some(vec![Value::Number(1.)]),
        label: None,
        date: None,
        value: None,
    }];
    let mut layout = safe_bash_rust::commands::spreadsheet::PivotLayout {
        compact: false,
        outline: false,
        compact_data: false,
        outline_data: false,
        hide_values_row: true,
        indent: 1,
        fields: vec![],
    };
    for field in [16384, 16385, 0] {
        let mut f = layout.field(field);
        f.show_all = true;
        f.repeat_labels = true;
        layout.fields.push(f);
    }
    pivot.layout = Some(layout);
    for columns in [false, true] {
        for fields in [
            vec![16385, 16384, 0],
            vec![0, 16384, 16385],
            vec![16384, 16385, 0],
        ] {
            pivot.rows = if columns { vec![] } else { fields.clone() };
            pivot.columns = if columns { fields.clone() } else { vec![] };
            book.set_pivot("groups", Some(pivot.clone()), LIMIT)
                .unwrap();
            let reopened =
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            for saved in [
                &book,
                &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                &reopened,
            ] {
                let actual = (1..5)
                    .map(|r| {
                        (0..4)
                            .map(|c| {
                                saved
                                    .display(
                                        1,
                                        if columns { c + 1 } else { r },
                                        if columns { r } else { c },
                                        LIMIT,
                                    )
                                    .unwrap()
                            })
                            .collect::<Vec<_>>()
                    })
                    .collect::<Vec<_>>();
                let expected = [
                    ("A", "First", "Combined", "1"),
                    ("B", "Second", "Combined", ""),
                    ("C", "Third", "Third", "1"),
                ]
                .into_iter()
                .map(|(base, inner, outer, amount)| {
                    let mut row = fields
                        .iter()
                        .map(|f| match f {
                            0 => base,
                            16384 => inner,
                            _ => outer,
                        })
                        .collect::<Vec<_>>();
                    row.push(amount);
                    row
                })
                .chain([vec!["Grand Total", "", "", "2"]])
                .collect::<Vec<_>>();
                assert_eq!(actual, expected, "fields={fields:?}");
            }
        }
    }
}

#[test]
fn empty_manual_members_preserve_number_text_and_boolean_identity() {
    let mut book = grouped(
        &["1", "'1", "TRUE"],
        vec![
            (text("Number"), vec![Value::Number(1.)]),
            (text("Text"), vec![text("1")]),
            (text("Boolean"), vec![Value::Bool(true)]),
        ],
    );
    book.edit(&[(0, 2, 1, "0"), (0, 3, 1, "0")], LIMIT).unwrap();
    let mut pivot = book.options.pivots["groups"].clone();
    pivot.rows = vec![16384, 0];
    let mut layout = safe_bash_rust::commands::spreadsheet::PivotLayout {
        compact: false,
        outline: false,
        compact_data: false,
        outline_data: false,
        hide_values_row: true,
        indent: 1,
        fields: vec![],
    };
    for field in [16384, 0] {
        let mut f = layout.field(field);
        f.show_all = true;
        f.repeat_labels = true;
        layout.fields.push(f);
    }
    pivot.layout = Some(layout);
    pivot.filters = vec![PivotFilter {
        field: 1,
        selected: Some(vec![Value::Number(1.)]),
        label: None,
        date: None,
        value: None,
    }];
    book.set_pivot("groups", Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let actual = (1..5)
            .map(|r| {
                (0..3)
                    .map(|c| saved.display(1, r, c, LIMIT).unwrap())
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        assert_eq!(
            actual,
            vec![
                vec!["Boolean", "TRUE", ""],
                vec!["Number", "1", "1"],
                vec!["Text", "1", ""],
                vec!["Grand Total", "", "1"]
            ]
        );
    }
}
