//! Formulon e49de9e5 pivot_layout_axis.cpp projects headings and subtotals
//! only for nodes with children (Apache-2.0, LICENSE.Formulon).
use safe_bash_rust::commands::spreadsheet::{PivotCollapsed, PivotSubtotal, Spreadsheet, Value};
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn recordless_parents_are_leaves_across_layout_subtotals_spacing_and_collapse() {
    for (compact, outline) in [(false, false), (false, true), (true, true)] {
        for subtotal in [None, Some(false), Some(true)] {
            for blank_row in [false, true] {
                for collapsed in [false, true] {
                    let mut book = Spreadsheet::import_xlsx(
                        include_bytes!(
                            "../fixtures/formulon-pivot-calculated/op_emptyrow_show_all.xlsx"
                        ),
                        LIMIT,
                    )
                    .unwrap();
                    let (id, mut pivot) = book
                        .options
                        .pivots
                        .iter()
                        .next()
                        .map(|(id, pivot)| (id.clone(), pivot.clone()))
                        .unwrap();
                    pivot.rows = vec![0, 1];
                    pivot.columns.clear();
                    pivot.values.truncate(1);
                    pivot.data_axis = None;
                    pivot.subtotals = subtotal
                        .into_iter()
                        .map(|at_top| PivotSubtotal {
                            field: 0,
                            aggregates: vec!["automatic".into()],
                            at_top,
                        })
                        .collect();
                    pivot.collapsed = if collapsed {
                        vec![PivotCollapsed {
                            field: 0,
                            items: vec![Value::Text("East".into())],
                        }]
                    } else {
                        Vec::new()
                    };
                    pivot.captions = Default::default();
                    let layout = pivot.layout.as_mut().unwrap();
                    layout.compact = compact;
                    layout.outline = outline;
                    layout.hide_values_row = true;
                    for field in &mut layout.fields {
                        field.compact = compact;
                        field.outline = outline;
                        field.repeat_labels = false;
                        field.blank_row = blank_row;
                    }
                    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
                    for book in [
                        &book,
                        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT)
                            .unwrap(),
                    ] {
                        let rows: Vec<_> = (0..16)
                            .map(|row| {
                                (0..3)
                                    .map(|col| {
                                        book.display(pivot.sheet, pivot.row + 1 + row, col, LIMIT)
                                            .unwrap()
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .collect();
                        assert_eq!(
                            rows[0],
                            ["East", "", ""],
                            "an empty leaf has no subtotal or fabricated value"
                        );
                        assert_eq!(
                            rows[1][0], "North",
                            "compact={compact} outline={outline} subtotal={subtotal:?} blank_row={blank_row} collapsed={collapsed}: no extra row after the empty leaf"
                        );
                        assert!(rows.iter().any(|row| row[0] == "Grand Total"
                            && row[if compact { 1 } else { 2 }] == "140"));
                        assert_eq!(
                            rows.iter().filter(|row| row[0].starts_with("East")).count(),
                            1
                        );
                    }
                    // Editing Product A to B gives East a real child and updates totals.
                    book.edit(&[(pivot.source_sheet, 5, 1, "B")], LIMIT)
                        .unwrap();
                    let rows: Vec<_> = (0..20)
                        .map(|row| {
                            (0..3)
                                .map(|col| {
                                    book.display(pivot.sheet, pivot.row + 1 + row, col, LIMIT)
                                        .unwrap()
                                })
                                .collect::<Vec<_>>()
                        })
                        .collect();
                    assert!(
                        rows.iter().any(|row| row[0] == "Grand Total"
                            && row[if compact { 1 } else { 2 }] == "210")
                    );
                }
            }
        }
    }
}

#[test]
fn recordless_column_categories_do_not_gain_subtotals() {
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
    pivot.rows.clear();
    pivot.columns = vec![0, 1];
    pivot.values.truncate(1);
    pivot.data_axis = None;
    pivot.captions = Default::default();
    pivot.subtotals = vec![PivotSubtotal {
        field: 0,
        aggregates: vec!["sum".into(), "count".into()],
        at_top: false,
    }];
    book.set_pivot(&id, Some(pivot.clone()), LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let grid: Vec<_> = (0..5)
            .map(|r| {
                (0..12)
                    .map(|c| {
                        book.display(pivot.sheet, pivot.row + r, pivot.column + c, LIMIT)
                            .unwrap()
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        assert_eq!(
            &grid[1][..9],
            [
                "",
                "East",
                "North",
                "North Sum",
                "North Count",
                "South",
                "South Sum",
                "South Count",
                "Grand Total"
            ]
        );
        assert_eq!(
            &grid[3][..9],
            ["", "", "90", "90", "1", "50", "50", "1", "140"]
        );
    }
}
