//! Port of Formulon e49de9e5 PivotCalcFixture.EngineDrawsTheGridExcelSaved
//! and the calc_items XLSB parity twins (Apache-2.0, LICENSE.Formulon).
//! The unmodified workbooks contain Excel's own expected report cells.
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{Spreadsheet, Value},
};
const LIMIT: usize = 128 * 1024 * 1024;
fn check(bytes: &[u8], report_count: usize) {
    let mut parts = parse_zip_archive(bytes).unwrap();
    // Disconnect the report from its pivot definition to read Excel's stored
    // worksheet values without recalculating the pivot through this engine.
    parts.retain(|part| !part.name.starts_with("xl/worksheets/_rels/"));
    let expected = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert!(expected.options.pivots.is_empty());
    let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    assert!(
        !book.options.pivots.is_empty(),
        "the report must be live, not a preserved cache"
    );
    assert_eq!(book.options.pivots.len(), report_count);
    let sheets: std::collections::BTreeSet<_> = book
        .options
        .pivots
        .values()
        .map(|pivot| pivot.sheet)
        .collect();
    book.edit(&[(1, 100, 12, "Unrelated edit")], LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let mut differences = Vec::new();
        for &sheet in &sheets {
            for row in 0..64 {
                for column in 0..16 {
                    let want = expected
                        .cell(sheet, row, column)
                        .and_then(|c| c.value.clone())
                        .unwrap_or(Value::Empty);
                    let got = book
                        .cell(sheet, row, column)
                        .and_then(|c| c.value.clone())
                        .unwrap_or(Value::Empty);
                    let same = match (&want, &got) {
                        (Value::Number(a), Value::Number(b)) => {
                            (a - b).abs() <= a.abs().max(1.) * 1e-14
                        }
                        _ => want == got,
                    };
                    if !same {
                        differences.push(format!(
                            "Sheet {sheet} R{}C{}: Excel={want:?}, engine={got:?}",
                            row + 1,
                            column + 1
                        ));
                    }
                }
            }
        }
        assert!(differences.is_empty(), "{}", differences.join("\n"));
    }
}
macro_rules! case {
    ($name:ident) => {
        #[test]
        fn $name() {
            check(
                include_bytes!(concat!(
                    "../fixtures/formulon-pivot-calculated/",
                    stringify!($name),
                    ".xlsx"
                )),
                1,
            );
        }
    };
}
#[test]
fn cf3_formula_shapes_all_twelve_reports() {
    check(
        include_bytes!("../fixtures/formulon-pivot-calculated/cf3_formula_shapes.xlsx"),
        12,
    );
}
case!(calc_items);
case!(calc_items2);
case!(calc_items_column);
case!(cf1_price_amt_per_qty);
case!(cf2_div_zero_error_caption);
case!(cf3_quoted_names_if);
case!(cf4_function_average_count);
case!(cf5_nested_calc_field);
case!(ci1_item_sum_two_items);
case!(ci2_item_with_count);
case!(ci3_item_positional_refs);
case!(ci4_items_row_and_column);
case!(ci4b_intersection_row_item_first);
case!(ci4c_intersection_column_item_first);
case!(op_emptyrow_show_all);
case!(op_emptycol_show_all);
case!(op_showall_only);

#[test]
fn error_captions_can_be_cleared_or_empty_and_do_not_change_other_aggregates() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/formulon-pivot-calculated/cf2_div_zero_error_caption.xlsx"),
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
    for caption in [
        Some("項目 _x0041_\t\n".to_owned()),
        Some(String::new()),
        None,
    ] {
        pivot.captions.error = caption.clone();
        book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
        for book in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(book.options.pivots[&id].captions.error, caption);
            for row in 3..7 {
                let want = caption
                    .clone()
                    .map(Value::Text)
                    .unwrap_or(Value::Error("#DIV/0!".into()));
                assert_eq!(
                    book.cell(pivot.sheet, row, 3).unwrap().value.as_ref(),
                    Some(&want)
                );
            }
            assert_eq!(book.display(pivot.sheet, 6, 1, LIMIT).unwrap(), "630");
        }
    }
}

#[test]
fn localized_measure_totals_follow_measure_names_and_source_edits() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/formulon-pivot-calculated/ci4_items_row_and_column.xlsx"),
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
    assert_eq!(
        pivot.captions.measure_total,
        Some(("全体の ".into(), String::new()))
    );
    pivot.values[0].name = "売上 _x0041_".into();
    pivot.values.swap(0, 1);
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    book.edit(&[(pivot.source_sheet, 1, 2, "100")], LIMIT)
        .unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            book.display(pivot.sheet, 16, 0, LIMIT).unwrap(),
            "全体の Summe von Qty"
        );
        assert_eq!(
            book.display(pivot.sheet, 17, 0, LIMIT).unwrap(),
            "全体の 売上 _x0041_"
        );
        assert_eq!(
            book.options.pivots[&id].captions.measure_total,
            pivot.captions.measure_total
        );
    }
}

#[test]
fn nested_empty_categories_keep_partial_paths_and_obey_their_own_filters() {
    use safe_bash_rust::commands::spreadsheet::{PivotFilter, PivotLabelFilter, PivotValueFilter};
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/formulon-pivot-calculated/op_emptyrow_show_all.xlsx"),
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
    pivot.rows = vec![0, 1];
    pivot.columns.clear();
    pivot.values.truncate(1);
    pivot.data_axis = None;
    pivot.subtotals.clear();
    pivot.captions = Default::default();
    let layout = pivot.layout.as_mut().unwrap();
    layout.compact = false;
    layout.outline = false;
    layout.hide_values_row = true;
    for field in &mut layout.fields {
        field.compact = false;
        field.outline = false;
        field.repeat_labels = true;
    }
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    // Product B has no East records. East is a shallow category, not East/(blank).
    let expected = [
        ["East", "", ""],
        ["North", "B", "90"],
        ["South", "B", "50"],
        ["Grand Total", "", "140"],
    ];
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (r, row) in expected.iter().enumerate() {
            for (c, text) in row.iter().enumerate() {
                assert_eq!(
                    book.display(pivot.sheet, pivot.row + 1 + r, c, LIMIT)
                        .unwrap(),
                    *text
                );
            }
        }
    }
    let own = PivotFilter {
        field: 0,
        selected: Some(vec![Value::Text("North".into())]),
        label: None,
        date: None,
        value: None,
    };
    let filters = [
        own.clone(),
        PivotFilter {
            selected: None,
            label: Some(PivotLabelFilter {
                operator: "beginsWith".into(),
                value: "N".into(),
                second: None,
            }),
            ..own.clone()
        },
        PivotFilter {
            selected: None,
            value: Some(PivotValueFilter {
                measure: Some(0),
                operator: "greaterThan".into(),
                value: 60.,
                second: None,
            }),
            ..own
        },
    ];
    for filter in filters {
        pivot.filters.truncate(1);
        pivot.filters.push(filter);
        book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(
            book.display(pivot.sheet, pivot.row + 1, 0, LIMIT).unwrap(),
            "North"
        );
        assert_eq!(
            book.display(pivot.sheet, pivot.row + 2, 0, LIMIT).unwrap(),
            "Grand Total"
        );
        assert_eq!(
            book.display(pivot.sheet, pivot.row + 2, 2, LIMIT).unwrap(),
            "90"
        );
    }
    // Expansion of a child level still obeys its own Product B filter.
    pivot.filters.truncate(1);
    pivot
        .layout
        .as_mut()
        .unwrap()
        .fields
        .iter_mut()
        .find(|f| f.field == 1)
        .unwrap()
        .show_all = true;
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(
        book.display(pivot.sheet, pivot.row + 1, 1, LIMIT).unwrap(),
        "B"
    );
    assert_eq!(
        book.display(pivot.sheet, pivot.row + 1, 2, LIMIT).unwrap(),
        ""
    );
    book.edit(&[(pivot.source_sheet, 1, 0, "East")], LIMIT)
        .unwrap();
    assert_eq!(
        book.display(pivot.sheet, pivot.row + 4, 2, LIMIT).unwrap(),
        "140"
    );
}

#[test]
fn show_all_and_calculated_items_keep_recordless_nested_parents() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedItem;
    let mut book = Spreadsheet::import_xlsx(include_bytes!("../fixtures/formulon-pivot-calculated/op_emptyrow_show_all.xlsx"), LIMIT).unwrap();
    let (id, mut pivot) = book.options.pivots.iter().next().map(|(id,p)| (id.clone(),p.clone())).unwrap();
    pivot.rows = vec![0, 1];
    pivot.columns.clear();
    pivot.values.truncate(1);
    pivot.data_axis = None;
    pivot.subtotals.clear();
    pivot.captions = Default::default();
    let layout = pivot.layout.as_mut().unwrap();
    layout.compact = false; layout.outline = false; layout.hide_values_row = true;
    for field in &mut layout.fields { field.compact = false; field.outline = false; field.repeat_labels = true; }
    pivot.calculated_items.push(PivotCalculatedItem { field: 0, item: Value::Text("Twin".into()), formula: "North*2".into(), scope: vec![] });
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    for book in [&book, &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(), &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()] {
        let rows: Vec<_> = (pivot.row + 1..pivot.row + 6).map(|r| (0..3).map(|c| book.display(pivot.sheet, r, c, LIMIT).unwrap()).collect::<Vec<_>>()).collect();
        assert_eq!(rows, [["East", "B", ""], ["North", "B", "90"], ["South", "B", "50"], ["Twin", "B", "180"], ["Grand Total", "", "320"]]);
    }
}
