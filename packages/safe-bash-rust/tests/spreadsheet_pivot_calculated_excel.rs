//! Port of Formulon e49de9e5 PivotCalcFixture.EngineDrawsTheGridExcelSaved
//! and the calc_items XLSB parity twins (Apache-2.0, LICENSE.Formulon).
//! The unmodified workbooks contain Excel's own expected report cells.
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{Spreadsheet, Value},
};
const LIMIT: usize = 128 * 1024 * 1024;
fn check(bytes: &[u8]) {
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
    let sheet = book.options.pivots.values().next().unwrap().sheet;
    book.edit(&[(1, 100, 12, "Unrelated edit")], LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let mut differences = Vec::new();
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
                        "R{}C{}: Excel={want:?}, engine={got:?}",
                        row + 1,
                        column + 1
                    ));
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
            check(include_bytes!(concat!(
                "fixtures/formulon-pivot-calculated/",
                stringify!($name),
                ".xlsx"
            )));
        }
    };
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

#[test]
fn error_captions_can_be_cleared_or_empty_and_do_not_change_other_aggregates() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/formulon-pivot-calculated/cf2_div_zero_error_caption.xlsx"),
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
        include_bytes!("fixtures/formulon-pivot-calculated/ci4_items_row_and_column.xlsx"),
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
