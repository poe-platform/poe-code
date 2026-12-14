//! Formulon e49de9e5fcd9308af6d1f4849fc33f14a6c1db4e, Apache-2.0.
//! Original PivotAggregationTotals type and blank-record expectations from
//! tests/unit/pivot/pivot_aggregation_totals_test.cpp, checked through editing
//! and JSON/XLSX reopening. Numeric expectations retain their original precision.
use safe_bash_rust::commands::spreadsheet::{PivotTable, PivotValue, Spreadsheet, Value};
const LIMIT: usize = 128 * 1024 * 1024;

fn check(
    records: &[(&str, &str, &str)],
    aggregate: &str,
    columns: bool,
    expected: &[(&str, &str, &str)],
) {
    let mut book = Spreadsheet::new();
    book.add_sheet("Report").unwrap();
    let mut edits = vec![
        (0, 0, 0, "Region"),
        (0, 0, 1, "Product"),
        (0, 0, 2, "Amount"),
    ];
    for (r, &(region, product, value)) in records.iter().enumerate() {
        edits.extend([
            (0, r + 1, 0, region),
            (0, r + 1, 1, product),
            (0, r + 1, 2, value),
        ]);
    }
    book.edit(&edits, LIMIT).unwrap();
    let pivot = PivotTable {
        calculated_items: vec![],
        calculated_fields: vec![],
        groupings: vec![],
        captions: Default::default(),
        collapsed: vec![],
        name: "Summary".into(),
        sheet: 1,
        row: 0,
        column: 0,
        source_sheet: 0,
        source: [0, 0, records.len(), 2],
        source_binding: None,
        rows: vec![0],
        columns: if columns { vec![1] } else { vec![] },
        values: vec![PivotValue {
            field: 2,
            aggregate: aggregate.into(),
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
    book.set_pivot("summary", Some(pivot), LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for &(row_label, col_label, want) in expected {
            let row_label = if row_label == "GT" {
                "Grand Total"
            } else {
                row_label
            };
            let row = (0..32)
                .find(|&r| book.display(1, r, 0, LIMIT).unwrap() == row_label)
                .unwrap();
            let col_label = if col_label == "GT" {
                "Grand Total"
            } else {
                col_label
            };
            let col = if columns {
                (1..16)
                    .find(|&c| (0..3).any(|r| book.display(1, r, c, LIMIT).unwrap() == col_label))
                    .unwrap()
            } else {
                1
            };
            let cell = book.cell(1, row, col);
            let value = cell.as_ref().and_then(|c| c.value.as_ref());
            if want.is_empty() {
                // Native dynamic reports represent a blank as empty text;
                // imported Excel reports can omit the cell entirely.
                assert!(
                    matches!(value, None | Some(Value::Empty))
                        || matches!(value, Some(Value::Text(s)) if s.is_empty()),
                    "{aggregate} {row_label} x {col_label}: expected blank, got {value:?}"
                );
            } else if let Ok(number) = want.parse::<f64>() {
                assert_eq!(
                    value,
                    Some(&Value::Number(number)),
                    "{aggregate} {row_label} x {col_label}"
                );
            } else {
                assert_eq!(
                    value,
                    Some(&Value::Error(want.into())),
                    "{aggregate} {row_label} x {col_label}"
                );
            }
        }
    }
}

#[test]
fn kinds_average() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "average",
        false,
        &[
            ("R1", "", "3.0"),
            ("R2", "", "#DIV/0!"),
            ("R3", "", ""),
            ("R4", "", "#DIV/0!"),
            ("R5", "", "#N/A"),
            ("R6", "", "3.5"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_count() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "count",
        false,
        &[
            ("R1", "", "3.0"),
            ("R2", "", "2.0"),
            ("R3", "", ""),
            ("R4", "", "2.0"),
            ("R5", "", "2.0"),
            ("R6", "", "2.0"),
            ("GT", "", "11.0"),
        ],
    );
}

#[test]
fn kinds_count_nums() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "countNums",
        false,
        &[
            ("R1", "", "1.0"),
            ("R2", "", "0.0"),
            ("R3", "", ""),
            ("R4", "", "0.0"),
            ("R5", "", "1.0"),
            ("R6", "", "2.0"),
            ("GT", "", "4.0"),
        ],
    );
}

#[test]
fn kinds_max() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "max",
        false,
        &[
            ("R1", "", "3.0"),
            ("R2", "", "0.0"),
            ("R3", "", ""),
            ("R4", "", "0.0"),
            ("R5", "", "#N/A"),
            ("R6", "", "5.0"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_min() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "min",
        false,
        &[
            ("R1", "", "3.0"),
            ("R2", "", "0.0"),
            ("R3", "", ""),
            ("R4", "", "0.0"),
            ("R5", "", "#N/A"),
            ("R6", "", "2.0"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_product() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "product",
        false,
        &[
            ("R1", "", "3.0"),
            ("R2", "", "0.0"),
            ("R3", "", ""),
            ("R4", "", "0.0"),
            ("R5", "", "#N/A"),
            ("R6", "", "10.0"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_stdev() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "stdDev",
        false,
        &[
            ("R1", "", "#DIV/0!"),
            ("R2", "", "#DIV/0!"),
            ("R3", "", ""),
            ("R4", "", "#DIV/0!"),
            ("R5", "", "#N/A"),
            ("R6", "", "2.1213203435596424"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_stdevp() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "stdDevp",
        false,
        &[
            ("R1", "", "0.0"),
            ("R2", "", "#DIV/0!"),
            ("R3", "", ""),
            ("R4", "", "#DIV/0!"),
            ("R5", "", "#N/A"),
            ("R6", "", "1.5"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_var() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "var",
        false,
        &[
            ("R1", "", "#DIV/0!"),
            ("R2", "", "#DIV/0!"),
            ("R3", "", ""),
            ("R4", "", "#DIV/0!"),
            ("R5", "", "#N/A"),
            ("R6", "", "4.5"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn kinds_varp() {
    check(
        &[
            ("R1", "", "3.0"),
            ("R1", "", "x"),
            ("R1", "", ""),
            ("R1", "", "TRUE"),
            ("R2", "", "x"),
            ("R2", "", "y"),
            ("R3", "", ""),
            ("R4", "", "TRUE"),
            ("R4", "", "FALSE"),
            ("R5", "", "=#N/A"),
            ("R5", "", "7.0"),
            ("R6", "", "2.0"),
            ("R6", "", "5.0"),
            ("R6", "", ""),
        ],
        "varp",
        false,
        &[
            ("R1", "", "0.0"),
            ("R2", "", "#DIV/0!"),
            ("R3", "", ""),
            ("R4", "", "#DIV/0!"),
            ("R5", "", "#N/A"),
            ("R6", "", "2.25"),
            ("GT", "", "#N/A"),
        ],
    );
}

#[test]
fn count_blank_row() {
    check(
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", ""),
            ("R2", "P2", "t"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
        ],
        "count",
        true,
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R1", "GT", "1.0"),
            ("R2", "P1", "1.0"),
            ("R2", "P2", "1.0"),
            ("R2", "GT", "2.0"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
            ("R3", "GT", ""),
            ("GT", "P1", "1.0"),
            ("GT", "P2", "2.0"),
            ("GT", "GT", "3.0"),
        ],
    );
}

#[test]
fn count_nums_blank_row() {
    check(
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", ""),
            ("R2", "P2", "t"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
        ],
        "countNums",
        true,
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R1", "GT", "1.0"),
            ("R2", "P1", "1.0"),
            ("R2", "P2", "0.0"),
            ("R2", "GT", "1.0"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
            ("R3", "GT", ""),
            ("GT", "P1", "1.0"),
            ("GT", "P2", "1.0"),
            ("GT", "GT", "2.0"),
        ],
    );
}

#[test]
fn average_blank_row() {
    check(
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", ""),
            ("R2", "P2", "t"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
        ],
        "average",
        true,
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R1", "GT", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", "#DIV/0!"),
            ("R2", "GT", "2.0"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
            ("R3", "GT", ""),
            ("GT", "P1", "2.0"),
            ("GT", "P2", "1.0"),
            ("GT", "GT", "1.5"),
        ],
    );
}

#[test]
fn max_blank_row() {
    check(
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", ""),
            ("R2", "P2", "t"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
        ],
        "max",
        true,
        &[
            ("R1", "P1", ""),
            ("R1", "P2", "1.0"),
            ("R1", "GT", "1.0"),
            ("R2", "P1", "2.0"),
            ("R2", "P2", "0.0"),
            ("R2", "GT", "2.0"),
            ("R3", "P1", ""),
            ("R3", "P2", ""),
            ("R3", "GT", ""),
            ("GT", "P1", "2.0"),
            ("GT", "P2", "1.0"),
            ("GT", "GT", "2.0"),
        ],
    );
}

#[test]
fn sum_blank_leaf_and_totals() {
    check(
        &[
            ("R1", "P1", ""),
            ("R1", "P2", ""),
            ("R2", "P1", "2.0"),
            ("R2", "P2", "5.0"),
        ],
        "sum",
        true,
        &[
            ("R1", "P1", ""),
            ("R1", "P2", ""),
            ("R1", "GT", ""),
            ("R2", "P1", "2.0"),
            ("R2", "GT", "7.0"),
            ("GT", "P1", "2.0"),
            ("GT", "GT", "7.0"),
        ],
    );
}

#[test]
fn sum_blank_row_only() {
    check(
        &[("R1", "", ""), ("R2", "", "3.0")],
        "sum",
        false,
        &[("R1", "", ""), ("R2", "", "3.0"), ("GT", "", "3.0")],
    );
}

#[test]
fn blank_groups_do_not_hide_explicit_zero_or_empty_formula_text() {
    for (aggregate, empty_text, zero) in [
        ("sum", "0", "0"),
        ("count", "1", "1"),
        ("countNums", "0", "1"),
        ("average", "#DIV/0!", "0"),
        ("stdDev", "#DIV/0!", "#DIV/0!"),
        ("stdDevp", "#DIV/0!", "0"),
        ("var", "#DIV/0!", "#DIV/0!"),
        ("varp", "#DIV/0!", "0"),
    ] {
        check(
            &[
                ("Blank", "", ""),
                ("EmptyText", "", "=\"\""),
                ("Zero", "", "0"),
            ],
            aggregate,
            false,
            &[
                ("Blank", "", ""),
                ("EmptyText", "", empty_text),
                ("Zero", "", zero),
            ],
        );
    }
}
