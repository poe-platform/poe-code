use safe_bash_rust::commands::spreadsheet::{
    PivotCaptions, PivotFilter, PivotTable, PivotValue, PivotValueFilter, Spreadsheet, Value,
};
const LIMIT: usize = 64 * 1024 * 1024;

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

fn condition(operator: &str, value: f64, second: Option<f64>) -> PivotFilter {
    PivotFilter {
        date: None,
        field: 0,
        selected: None,
        label: None,
        value: Some(PivotValueFilter {
            operator: operator.into(),
            measure: Some(0),
            value,
            second,
        }),
    }
}
fn labels(book: &Spreadsheet) -> Vec<String> {
    (1..6)
        .map(|r| book.display(1, r, 0, LIMIT).unwrap())
        .filter(|s| !s.is_empty() && s != "Grand Total")
        .collect()
}

#[test]
fn aggregate_conditions_filter_items_and_recalculate_after_json_and_excel() {
    let (mut book, mut pivot) = setup();
    pivot.filters = vec![condition("greaterThanOrEqual", 35., None)];
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
    for mut saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(labels(&saved), ["Plum"]);
        saved.edit(&[(0, 1, 1, "20")], LIMIT).unwrap();
        assert_eq!(labels(&saved), ["Apple", "Plum"]);
        assert_eq!(saved.display(1, 3, 1, LIMIT).unwrap(), "80");
    }
}

#[test]
fn all_numeric_condition_operators_use_group_totals() {
    let (mut book, mut pivot) = setup();
    for (op, value, second, want) in [
        ("equal", 30., None, vec!["Apple", "Pear"]),
        ("notEqual", 30., None, vec!["Plum"]),
        ("greaterThan", 30., None, vec!["Plum"]),
        (
            "greaterThanOrEqual",
            30.,
            None,
            vec!["Apple", "Pear", "Plum"],
        ),
        ("lessThan", 40., None, vec!["Apple", "Pear"]),
        ("lessThanOrEqual", 40., None, vec!["Apple", "Pear", "Plum"]),
        ("between", 29., Some(30.), vec!["Apple", "Pear"]),
        ("notBetween", 29., Some(30.), vec!["Plum"]),
    ] {
        pivot.filters = vec![condition(op, value, second)];
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(labels(&book), want, "{op}");
        let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(labels(&saved), want, "Excel {op}");
    }
}

#[test]
fn value_condition_intersects_manual_selection_and_uses_selected_measure() {
    let (mut book, mut pivot) = setup();
    pivot.values.push(PivotValue {
        field: 1,
        aggregate: "average".into(),
        name: "Average".into(),
        calculation: None,
    });
    let mut filter = condition("greaterThan", 20., None);
    filter.value.as_mut().unwrap().measure = Some(1);
    filter.selected = Some(vec![
        Value::Text("Apple".into()),
        Value::Text("Pear".into()),
    ]);
    pivot.filters = vec![filter];
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Pear"]);
    let before = book.to_json();
    pivot.filters[0].value.as_mut().unwrap().measure = Some(2);
    assert!(book.set_pivot("sales", Some(pivot.clone()), LIMIT).is_err());
    assert_eq!(before, book.to_json());
    pivot.filters[0].value.as_mut().unwrap().measure = Some(1);
    pivot.filters[0].value.as_mut().unwrap().value = f64::NAN;
    assert!(book.set_pivot("sales", Some(pivot), LIMIT).is_err());
    assert_eq!(before, book.to_json());
}

#[test]
fn value_filters_use_original_aggregates_before_show_values_as() {
    let (mut book, mut pivot) = setup();
    pivot.filters = vec![condition("greaterThanOrEqual", 35., None)];
    pivot.values[0].calculation = Some(safe_bash_rust::commands::spreadsheet::PivotCalculation {
        kind: "totalPercent".into(),
        base_field: None,
        base_item: None,
    });
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
    assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "1");
}

#[test]
fn deleted_value_fields_remap_measures_without_retargeting_missing_ones() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 0, 2, "Other"),
            (0, 1, 2, "10"),
            (0, 2, 2, "20"),
            (0, 3, 2, "30"),
            (0, 4, 2, "40"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.source[3] = 2;
    pivot.values.push(PivotValue {
        field: 2,
        aggregate: "sum".into(),
        name: "Other".into(),
        calculation: None,
    });
    pivot.values.push(PivotValue {
        field: 0,
        aggregate: "count".into(),
        name: "Count".into(),
        calculation: None,
    });
    pivot.filters = vec![condition("greaterThanOrEqual", 35., None)];
    pivot.filters[0].value.as_mut().unwrap().measure = Some(1);
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    book.edit_axis(0, true, 1, -1, LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
    assert_eq!(
        book.options.pivots["sales"].filters[0]
            .value
            .as_ref()
            .unwrap()
            .measure,
        Some(0)
    );
    book.edit_axis(0, true, 1, -1, LIMIT).unwrap();
    assert_eq!(
        book.options.pivots["sales"].filters[0]
            .value
            .as_ref()
            .unwrap()
            .measure,
        None
    );
    assert_eq!(book.display(1, 0, 0, LIMIT).unwrap(), "#REF!");
    let saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(saved.display(1, 0, 0, LIMIT).unwrap(), "#REF!");
    assert!(saved.export_xlsx(LIMIT).is_err());
}

#[test]
fn value_conditions_share_every_pivot_aggregate() {
    let (mut book, mut pivot) = setup();
    for (aggregate, op, value, want) in [
        ("sum", "equal", 30., vec!["Apple", "Pear"]),
        ("count", "equal", 2., vec!["Apple"]),
        ("countNums", "equal", 2., vec!["Apple"]),
        ("average", "equal", 15., vec!["Apple"]),
        ("min", "equal", 10., vec!["Apple"]),
        ("max", "equal", 20., vec!["Apple"]),
        ("product", "equal", 200., vec!["Apple"]),
        ("stdDev", "greaterThan", 7., vec!["Apple"]),
        ("stdDevp", "equal", 5., vec!["Apple"]),
        ("var", "equal", 50., vec!["Apple"]),
        ("varp", "equal", 25., vec!["Apple"]),
    ] {
        pivot.values[0].aggregate = aggregate.into();
        pivot.filters = vec![condition(op, value, None)];
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(labels(&book), want, "{aggregate}");
    }
}

#[test]
fn multiple_value_conditions_preserve_evaluation_order_through_excel() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 0, 0, "Region"),
            (0, 0, 1, "Item"),
            (0, 0, 2, "Amount"),
            (0, 1, 0, "East"),
            (0, 1, 1, "Apple"),
            (0, 1, 2, "40"),
            (0, 2, 0, "East"),
            (0, 2, 1, "Pear"),
            (0, 2, 2, "10"),
            (0, 3, 0, "West"),
            (0, 3, 1, "Apple"),
            (0, 3, 2, "20"),
            (0, 4, 0, "West"),
            (0, 4, 1, "Pear"),
            (0, 4, 2, "50"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.source[3] = 2;
    pivot.rows = vec![0, 1];
    pivot.values[0].field = 2;
    let region = condition("greaterThanOrEqual", 60., None);
    let mut item = condition("greaterThanOrEqual", 40., None);
    item.field = 1;
    for (filters, first, total_row, total) in [
        (vec![region.clone(), item.clone()], "Pear", 2, "50"),
        (vec![item, region], "Apple", 3, "70"),
    ] {
        pivot.filters = filters;
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for saved in [&book, &excel] {
            assert_eq!(saved.display(1, 1, 0, LIMIT).unwrap(), "West");
            assert_eq!(saved.display(1, 1, 1, LIMIT).unwrap(), first);
            assert_eq!(saved.display(1, total_row, 2, LIMIT).unwrap(), total);
        }
    }
}

#[test]
fn top_and_bottom_conditions_use_whole_items_cumulative_amounts_and_cutoff_ties() {
    // Cutoff ties follow LibreOffice abf91474804c, dptabres.cxx DoAutoShow
    // and lcl_IsEqual (MPL-2.0). Percent is a share of aggregate amounts,
    // not a count of records/items (Excel pivot Top 10 filter semantics).
    for (operator, value, expected) in [
        ("topCount", 1., vec!["Plum"]),
        ("topCount", 2., vec!["Apple", "Pear", "Plum"]),
        ("bottomCount", 1., vec!["Apple", "Pear"]),
        ("topPercent", 35., vec!["Plum"]),
        ("topPercent", 50., vec!["Apple", "Pear", "Plum"]),
        ("bottomPercent", 20., vec!["Apple", "Pear"]),
        ("topSum", 65., vec!["Apple", "Pear", "Plum"]),
        ("bottomSum", 20., vec!["Apple", "Pear"]),
        ("topCount", 100., vec!["Apple", "Pear", "Plum"]),
        ("topPercent", 100., vec!["Apple", "Pear", "Plum"]),
        ("bottomSum", 200., vec!["Apple", "Pear", "Plum"]),
    ] {
        let (mut book, mut pivot) = setup();
        pivot.filters = vec![condition(operator, value, None)];
        book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
        assert_eq!(labels(&book), expected, "{operator} {value}");
        for saved in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(labels(&saved), expected, "saved {operator} {value}");
        }
    }
}

#[test]
fn top_conditions_recalculate_after_manual_filters_source_edits_and_measure_changes() {
    let (mut book, mut pivot) = setup();
    pivot.filters = vec![condition("topCount", 1., None)];
    pivot.filters[0].selected = Some(vec![
        Value::Text("Apple".into()),
        Value::Text("Pear".into()),
    ]);
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Apple", "Pear"]);
    pivot.values[0].aggregate = "average".into();
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Pear"]);
    book.edit(&[(0, 1, 1, "50")], LIMIT).unwrap();
    assert_eq!(labels(&book), ["Apple"]);
}

#[test]
fn top_conditions_keep_near_equal_cutoffs_and_scale_large_cumulative_amounts() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 1, 1, "0.1"),
            (0, 2, 1, "0.2"),
            (0, 3, 1, "0.3"),
            (0, 4, 1, "0.4"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.filters = vec![condition("bottomCount", 1., None)];
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Apple", "Pear"]);
    book.edit(
        &[
            (0, 1, 1, "0"),
            (0, 2, 1, "8e307"),
            (0, 3, 1, "9e307"),
            (0, 4, 1, "1e308"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.filters = vec![condition("topPercent", 35., None)];
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
}

#[test]
fn invalid_top_conditions_leave_the_workbook_unchanged() {
    let (mut book, mut pivot) = setup();
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    let before = book.to_json();
    for (operator, value, second) in [
        ("topCount", 0., None),
        ("bottomCount", 1.5, None),
        ("topCount", -1., None),
        ("topPercent", 101., None),
        ("bottomPercent", 0., None),
        ("topSum", -1., None),
        ("bottomSum", 5., Some(10.)),
    ] {
        pivot.filters = vec![condition(operator, value, second)];
        assert!(
            book.set_pivot("sales", Some(pivot.clone()), LIMIT).is_err(),
            "{operator} {value}"
        );
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn top_conditions_keep_zero_and_negative_aggregates_without_selecting_errors() {
    let (mut book, mut pivot) = setup();
    book.edit(
        &[
            (0, 1, 1, "-10"),
            (0, 2, 1, "-10"),
            (0, 3, 1, "10"),
            (0, 4, 1, "50"),
        ],
        LIMIT,
    )
    .unwrap();
    pivot.filters = vec![condition("bottomSum", 15., None)];
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Apple", "Pear", "Plum"]);
    pivot.filters = vec![condition("topPercent", 50., None)];
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
    book.edit(&[(0, 3, 1, "=1/0"), (0, 4, 1, "0")], LIMIT)
        .unwrap();
    pivot.filters = vec![condition("topCount", 1., None)];
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Plum"]);
    assert_eq!(book.display(1, 1, 1, LIMIT).unwrap(), "0");
    // Formulon value_filter_pass.cpp ranks raw aggregates: an all-blank
    // SUM still ranks above a negative number, but displays as blank.
    book.edit(&[(0, 4, 1, "")], LIMIT).unwrap();
    for reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(labels(&reopened), ["Plum"]);
        assert_eq!(reopened.display(1, 1, 1, LIMIT).unwrap(), "");
        assert_eq!(reopened.display(0, 3, 1, LIMIT).unwrap(), "#DIV/0!");
    }
}
