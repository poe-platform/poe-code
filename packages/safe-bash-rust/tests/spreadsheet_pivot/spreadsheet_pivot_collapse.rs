use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;
#[test]
fn closedxml_collapsed_fields_show_group_aggregates_without_child_items() {
    // Unchanged ClosedXML 057f5976 Examples/PivotTables/PivotTables.xlsx;
    // PivotTables.cs sets Name and Month collapsed. Preserve its pastries,
    // case-variant Scone records and blank Month when summing whole groups.
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-collapsed-fields.xlsx"),
        LIMIT,
    )
    .unwrap();
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for book in [&book, &json, &excel] {
        let pivot = book
            .options
            .pivots
            .values()
            .find(|p| p.name == "pvtCollapsedFields")
            .unwrap();
        let values = (pivot.row..pivot.row + 35)
            .filter_map(|r| {
                book.display(pivot.sheet, r, pivot.column + 1, LIMIT)
                    .unwrap()
                    .parse::<f64>()
                    .ok()
            })
            .collect::<Vec<_>>();
        // Explicit manual items: Croissant, Doughnut, Bearclaw, Danish, Scone.
        assert_eq!(values, vec![534., 685., 442., 805., 755., 3221.]);
    }
}

use safe_bash_rust::commands::spreadsheet::{
    PivotCollapsed, PivotDataAxis, PivotLayout, PivotTable, PivotValue, Value,
};

fn setup() -> (Spreadsheet, PivotTable) {
    let mut book = Spreadsheet::new();
    book.add_sheet("Report").unwrap();
    book.edit(
        &[
            (0, 0, 0, "Region"),
            (0, 0, 1, "Item"),
            (0, 0, 2, "Amount"),
            (0, 1, 0, "A"),
            (0, 1, 1, "x"),
            (0, 1, 2, "10"),
            (0, 2, 0, "a"),
            (0, 2, 1, "y"),
            (0, 2, 2, "30"),
            (0, 3, 0, "B"),
            (0, 3, 1, "x"),
            (0, 3, 2, "7"),
            (0, 4, 0, "B"),
            (0, 4, 1, "y"),
            (0, 4, 2, "9"),
        ],
        LIMIT,
    )
    .unwrap();
    let pivot = PivotTable {
        calculated_items: Vec::new(),
        calculated_fields: Vec::new(),
        groupings: Vec::new(),
        name: "Report".into(),
        sheet: 1,
        row: 0,
        column: 0,
        source_sheet: 0,
        source: [0, 0, 4, 2],
        source_binding: None,
        rows: vec![0, 1],
        columns: vec![],
        values: vec![PivotValue {
            field: 2,
            aggregate: "sum".into(),
            name: "Sum".into(),
            calculation: None,
        }],
        captions: Default::default(),
        collapsed: vec![PivotCollapsed {
            field: 0,
            items: vec![Value::Text("a".into())],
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
fn amounts(book: &Spreadsheet) -> Vec<String> {
    (1..12)
        .map(|r| book.display(1, r, 2, LIMIT).unwrap())
        .filter(|s| !s.is_empty())
        .collect()
}
#[test]
fn collapsed_items_are_case_insensitive_and_recalculate_original_records() {
    let (mut book, pivot) = setup();
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    assert_eq!(amounts(&book), ["40", "7", "9", "56"]);
    book.edit(&[(0, 1, 2, "20")], LIMIT).unwrap();
    assert_eq!(amounts(&book), ["50", "7", "9", "66"]);
    for restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(amounts(&restored), ["50", "7", "9", "66"]);
    }
    book.set_pivot_expanded("report", 0, Value::Text("A".into()), true, LIMIT)
        .unwrap();
    assert_eq!(amounts(&book), ["20", "30", "7", "9", "66"]);
    assert!(book.options.pivots["report"].collapsed.is_empty());
    book.set_pivot_expanded("report", 0, Value::Text("a".into()), false, LIMIT)
        .unwrap();
    assert_eq!(amounts(&book), ["50", "7", "9", "66"]);
}

#[test]
fn collapsing_preserves_values_before_between_and_after_hidden_fields_on_both_axes() {
    for on_rows in [false, true] {
        for position in 0..=2 {
            for mode in [
                None,
                Some((false, false)),
                Some((false, true)),
                Some((true, true)),
            ] {
                let (mut book, mut pivot) = setup();
                if !on_rows {
                    pivot.columns = std::mem::take(&mut pivot.rows);
                }
                pivot.values.push(PivotValue {
                    field: 2,
                    aggregate: "average".into(),
                    name: "Average".into(),
                    calculation: None,
                });
                pivot.data_axis = Some(PivotDataAxis {
                    rows: on_rows,
                    position,
                });
                pivot.layout = mode.map(|(compact, outline)| PivotLayout { hide_values_row: false,
                    compact,
                    outline,
                    compact_data: compact,
                    outline_data: outline,
                    indent: 1,
                    fields: vec![],
                });
                book.set_pivot("report", Some(pivot), LIMIT).unwrap();
                let mut controls = std::collections::BTreeSet::new();
                for row in 0..25 {
                    for column in 0..25 {
                        if let Some((_, group)) = book.pivot_group_at(1, row, column) {
                            let Value::Text(value) = &group.value else {
                                panic!("unexpected group type")
                            };
                            assert_eq!(book.display(1, row, column, LIMIT).unwrap(), *value);
                            controls.insert((value.clone(), group.expanded));
                        }
                    }
                }
                assert_eq!(
                    controls,
                    [("A".into(), false), ("B".into(), true)]
                        .into_iter()
                        .collect()
                );
                for restored in [
                    Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                    Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
                ] {
                    let mut values = (0..25)
                        .flat_map(|r| (0..25).map(move |c| (r, c)))
                        .filter_map(|(r, c)| {
                            restored
                                .display(1, r, c, LIMIT)
                                .unwrap()
                                .parse::<f64>()
                                .ok()
                        })
                        .collect::<Vec<_>>();
                    values.sort_by(f64::total_cmp);
                    assert_eq!(
                        values,
                        vec![7., 7., 9., 9., 14., 20., 40., 56.],
                        "rows={on_rows} position={position} layout={mode:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn absent_and_dormant_collapsed_items_follow_column_edits() {
    let (mut book, mut pivot) = setup();
    pivot.collapsed.push(PivotCollapsed {
        field: 1,
        items: vec![Value::Text("x".into()), Value::Text("future".into())],
    });
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "Unused")], LIMIT).unwrap();
    assert_eq!(
        book.options.pivots["report"]
            .collapsed
            .iter()
            .map(|c| c.field)
            .collect::<Vec<_>>(),
        [0, 2]
    );
    assert_eq!(amounts(&book), ["40", "7", "9", "56"]);
    book.edit_axis(0, true, 2, -1, LIMIT).unwrap();
    assert_eq!(book.options.pivots["report"].collapsed.len(), 1);
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        restored
            .options
            .pivots
            .values()
            .next()
            .unwrap()
            .collapsed
            .len(),
        1
    );
}

#[test]
fn visible_group_controls_keep_typed_blank_text_numeric_boolean_and_error_items() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 1, 0, ""),
            (0, 2, 0, "'(blank)"),
            (0, 3, 0, "1"),
            (0, 4, 0, "'1"),
            (0, 5, 0, "TRUE"),
            (0, 5, 1, "x"),
            (0, 5, 2, "3"),
            (0, 6, 0, "=1/0"),
            (0, 6, 1, "x"),
            (0, 6, 2, "5"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.source[2] = 6;
    pivot.collapsed = vec![PivotCollapsed {
        field: 0,
        items: vec![
            Value::Empty,
            Value::Number(1.),
            Value::Bool(true),
            Value::Error("#DIV/0!".into()),
        ],
    }];
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    let mut kinds = Vec::new();
    let mut blank = None;
    for row in 0..12 {
        if let Some((id, group)) = book.pivot_group_at(1, row, 0) {
            assert_eq!(id, "report");
            assert_eq!(group.field, 0);
            let kind = match &group.value {
                Value::Empty => {
                    blank = Some(row);
                    "blank".to_owned()
                }
                Value::Number(_) => "number".into(),
                Value::Bool(_) => "boolean".into(),
                Value::Error(_) => "error".into(),
                Value::Text(s) => format!("text:{s}"),
                Value::Image(_) => panic!("fixture contains no image values"),
            };
            assert_eq!(group.expanded, kind.starts_with("text:"));
            kinds.push(kind);
        }
        assert!(book.pivot_group_at(1, row, 1).is_none());
    }
    kinds.sort();
    assert_eq!(
        kinds,
        [
            "blank",
            "boolean",
            "error",
            "number",
            "text:(blank)",
            "text:1"
        ]
    );
    let row = blank.unwrap();
    assert_eq!(book.display(1, row, 0, LIMIT).unwrap(), "(blank)");
    book.set_pivot_expanded("report", 0, Value::Empty, true, LIMIT)
        .unwrap();
    assert!(book.pivot_group_at(1, row, 0).unwrap().1.expanded);
    let before = book.to_json();
    assert!(
        book.set_pivot_expanded("report", 100, Value::Empty, false, LIMIT)
            .is_err()
    );
    assert!(
        book.set_pivot_expanded("report", 0, Value::Number(f64::NAN), false, LIMIT)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn obstructed_pivots_publish_no_group_controls() {
    let (mut book, pivot) = setup();
    book.edit(&[(1, 2, 1, "Keep")], LIMIT).unwrap();
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 0, 0, LIMIT).unwrap(), "#SPILL!");
    for row in 0..12 {
        for col in 0..6 {
            assert!(book.pivot_group_at(1, row, col).is_none());
        }
    }
    assert_eq!(book.display(1, 2, 1, LIMIT).unwrap(), "Keep");
}

#[test]
fn relative_and_running_calculations_skip_hidden_details_on_each_axis() {
    use safe_bash_rust::commands::spreadsheet::{PivotCalculation, PivotItem};
    // LibreOffice abf91474804c dptabres.cxx UpdateRunningTotals and
    // GetRow/ColReferenceMember: collapsed details are not reference siblings;
    // an innermost no-details member displays an error for relative comparisons.
    for rows in [true, false] {
        for (kind, item, expected) in [
            (
                "difference",
                Some(PivotItem::Previous),
                vec!["", "", "#VALUE!", "40", "30", ""],
            ),
            (
                "difference",
                Some(PivotItem::Next),
                vec!["-40", "-30", "#VALUE!", "", "", ""],
            ),
            (
                "runTotal",
                None,
                vec!["10", "30", "#VALUE!", "60", "90", ""],
            ),
        ] {
            let (mut book, mut pivot) = setup();
            book.edit(
                &[
                    (0, 5, 0, "C"),
                    (0, 5, 1, "x"),
                    (0, 5, 2, "50"),
                    (0, 6, 0, "C"),
                    (0, 6, 1, "y"),
                    (0, 6, 2, "60"),
                ],
                LIMIT,
            )
            .unwrap();
            pivot.source[2] = 6;
            pivot.collapsed[0].items = vec![Value::Text("B".into())];
            pivot.values[0].calculation = Some(PivotCalculation {
                kind: kind.into(),
                base_field: Some(0),
                base_item: item,
            });
            if !rows {
                pivot.columns = std::mem::take(&mut pivot.rows);
            }
            book.set_pivot("report", Some(pivot), LIMIT).unwrap();
            let values = (1..7)
                .map(|n| {
                    if rows {
                        book.display(1, n, 2, LIMIT)
                    } else {
                        book.display(1, 2, n, LIMIT)
                    }
                    .unwrap()
                })
                .collect::<Vec<_>>();
            assert_eq!(values, expected, "{kind} rows={rows}");
        }
    }
}

#[test]
fn non_olap_detail_state_uses_sd_and_ignores_the_d_flag() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let (mut book, pivot) = setup();
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    let exported = book.export_xlsx(LIMIT).unwrap();
    for (replacement, expected) in [
        ("sd=\"0\" d=\"1\"", vec!["40", "7", "9", "56"]),
        ("d=\"0\"", vec!["10", "30", "7", "9", "56"]),
    ] {
        let mut entries = parse_zip_archive(&exported).unwrap();
        let part = entries
            .iter_mut()
            .find(|e| e.name.starts_with("xl/pivotTables/") && e.name.ends_with(".xml"))
            .unwrap();
        let xml = String::from_utf8(part.content.clone()).unwrap();
        assert!(xml.contains("sd=\"0\""));
        part.content = xml.replace("sd=\"0\"", replacement).into_bytes();
        let restored = Spreadsheet::import_xlsx(&serialize_zip_archive(&entries), LIMIT).unwrap();
        assert_eq!(amounts(&restored), expected);
    }
}

#[test]
fn dormant_choices_are_preserved_until_their_field_is_used_as_an_axis() {
    let (mut book, mut pivot) = setup();
    pivot.rows = vec![1];
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    let mut book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    assert_eq!(pivot.collapsed.len(), 1);
    assert_eq!(pivot.collapsed[0].field, 0);
    pivot.rows = vec![0, 1];
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    assert_eq!(amounts(&book), ["40", "7", "9", "56"]);
}

#[test]
fn collapsed_groups_replace_custom_subtotals_and_keep_weighted_grand_totals() {
    use safe_bash_rust::commands::spreadsheet::{PivotFieldLayout, PivotSubtotal};
    let (mut book, mut pivot) = setup();
    pivot.values[0].aggregate = "average".into();
    pivot.subtotals = vec![PivotSubtotal {
        field: 0,
        aggregates: vec!["sum".into(), "average".into()],
        at_top: false,
    }];
    pivot.layout = Some(PivotLayout { hide_values_row: false,
        compact: false,
        outline: false,
        compact_data: false,
        outline_data: false,
        indent: 1,
        fields: vec![PivotFieldLayout {
            show_all: false,
            sort: "ascending".into(),
            items: std::sync::Arc::new(Vec::new()),
            value_sort: None,
            field: 0,
            compact: false,
            outline: false,
            repeat_labels: false,
            blank_row: true,
        }],
    });
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    assert_eq!(amounts(&book), ["20", "7", "9", "16", "8", "14"]);
    assert_eq!(book.display(1, 2, 0, LIMIT).unwrap(), "");
    assert_eq!(book.display(1, 2, 2, LIMIT).unwrap(), "");
}

#[test]
fn collapsed_rows_and_columns_aggregate_the_intersections_of_original_records() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 0, 3, "Channel"),
            (0, 0, 4, "Month"),
            (0, 1, 3, "Retail"),
            (0, 1, 4, "Jan"),
            (0, 2, 3, "Retail"),
            (0, 2, 4, "Feb"),
            (0, 3, 3, "Web"),
            (0, 3, 4, "Jan"),
            (0, 4, 3, "Web"),
            (0, 4, 4, "Feb"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.source[3] = 4;
    pivot.columns = vec![3, 4];
    pivot.collapsed.push(PivotCollapsed {
        field: 3,
        items: vec![Value::Text("Retail".into())],
    });
    book.set_pivot("report", Some(pivot), LIMIT).unwrap();
    let mut values = (0..20)
        .flat_map(|r| (0..20).map(move |c| (r, c)))
        .filter_map(|(r, c)| book.display(1, r, c, LIMIT).unwrap().parse::<f64>().ok())
        .collect::<Vec<_>>();
    values.sort_by(f64::total_cmp);
    assert_eq!(values, [7., 7., 7., 9., 9., 9., 40., 40., 40., 56.]);
}
