//! Ported expectations from Formulon e49de9e5, pivot_calculated_test.cpp
//! (Apache-2.0, LICENSE.Formulon): item aggregates, totals and solve order.
use super::{PivotCalculatedItem, PivotFilter, PivotValue, Spreadsheet, Value};
const LIMIT: usize = 128 * 1024 * 1024;

fn workbook(aggregate: &str, columns: bool, formulas: &[(usize, &str, &str)]) -> Spreadsheet {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"),
        LIMIT,
    )
    .unwrap();
    let source = "Region\tProduct\tAmt\tQty\nNorth\tA\t120\t4\nNorth\tB\t90\t3\nSouth\tA\t300\t5\nSouth\tB\t50\t2\nEast\tA\t70\t6";
    let edits: Vec<_> = source
        .lines()
        .enumerate()
        .flat_map(|(r, line)| {
            line.split('\t')
                .enumerate()
                .map(move |(c, text)| (0, r, c, text))
        })
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    let mut pivot = book.options.pivots.values().next().unwrap().clone();
    pivot.source = [0, 0, 5, 3];
    pivot.layout = None;
    pivot.columns = if columns { vec![1] } else { vec![] };
    pivot.values = [2, 3]
        .into_iter()
        .map(|field| PivotValue {
            field,
            aggregate: aggregate.into(),
            name: if field == 2 { "Amt" } else { "Qty" }.into(),
            calculation: None,
        })
        .collect();
    let mut work = LIMIT;
    pivot.calculated_items = formulas
        .iter()
        .map(|(field, item, formula)| {
            PivotCalculatedItem::new(
                *field,
                Value::Text((*item).into()),
                formula,
                if *field == 0 { "Region" } else { "Product" },
                &mut work,
            )
            .unwrap()
        })
        .collect();
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    book
}
fn row(book: &Spreadsheet, name: &str) -> usize {
    (0..20)
        .find(|&row| book.display(1, row, 0, LIMIT).unwrap() == name)
        .unwrap_or_else(|| panic!("missing row {name}"))
}
fn number(book: &Spreadsheet, row: usize, column: usize, expected: f64) {
    let value = book.display(1, row, column, LIMIT).unwrap();
    assert_eq!(
        value
            .parse::<f64>()
            .unwrap_or_else(|_| panic!("{row},{column}: {value}")),
        expected,
        "{row},{column}"
    );
}
#[test]
fn calculated_pivot_items_use_measure_aggregates_and_fold_totals() {
    for (aggregate, expected) in [
        ("sum", [70., 210., 350., 560., 1190.]),
        ("count", [1., 2., 2., 4., 9.]),
        ("countNums", [1., 2., 2., 4., 9.]),
        ("max", [70., 120., 300., 420., 420.]),
        ("min", [70., 90., 50., 140., 50.]),
    ] {
        let book = workbook(aggregate, false, &[(0, "X", "North+South")]);
        for (name, expected) in ["East", "North", "South", "X", "Grand Total"]
            .into_iter()
            .zip(expected)
        {
            number(&book, row(&book, name), 1, expected);
        }
        if aggregate == "sum" {
            for (name, expected) in ["East", "North", "South", "X", "Grand Total"]
                .into_iter()
                .zip([6., 7., 7., 14., 34.])
            {
                number(&book, row(&book, name), 2, expected);
            }
        }
    }
}
#[test]
fn calculated_pivot_item_intersections_follow_formula_order() {
    for (formulas, intersection, qty, total) in [
        (
            [(0, "RX", "North+South"), (1, "PY", "=A+100")],
            520.,
            109.,
            2500.,
        ),
        (
            [(1, "PY", "=A+100"), (0, "RX", "North+South")],
            620.,
            209.,
            2600.,
        ),
    ] {
        let book = workbook("sum", true, &formulas);
        let column = (1..12)
            .find(|&c| book.display(1, 0, c, LIMIT).unwrap() == "PY")
            .unwrap();
        number(&book, row(&book, "RX"), column, intersection);
        number(&book, row(&book, "RX"), column + 1, qty);
        number(&book, row(&book, "Grand Total"), 7, total);
    }
}
#[test]
fn calculated_pivot_items_reference_hidden_source_categories() {
    let mut book = workbook(
        "sum",
        false,
        &[(0, "X", "Region[North]+'Region'[ 'South' ]")],
    );
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.filters.push(PivotFilter {
        field: 0,
        selected: Some(vec![Value::Text("X".into())]),
        label: None,
        value: None,
        date: None,
    });
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    number(&book, row(&book, "X"), 1, 560.);
    number(&book, row(&book, "Grand Total"), 1, 560.);
    assert!((0..10).all(|r| book.display(1, r, 0, LIMIT).unwrap() != "North"));
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(
        reopened.options.pivots["SalesSummary"]
            .calculated_items
            .len(),
        1
    );
    number(&reopened, row(&reopened, "Grand Total"), 1, 560.);
}
#[test]
fn calculated_pivot_items_survive_json_excel_and_header_renames() {
    let book = workbook("sum", false, &[(0, "X", "'Region'[North]+Region[South]")]);
    for mut book in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            book.options.pivots["SalesSummary"].calculated_items.len(),
            1
        );
        book.edit(&[(0, 0, 0, "Area"), (0, 1, 2, "200")], LIMIT)
            .unwrap();
        number(&book, row(&book, "X"), 1, 640.);
        number(&book, row(&book, "Grand Total"), 1, 1350.);
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        number(&reopened, row(&reopened, "X"), 1, 640.);
    }
}
#[test]
fn calculated_pivot_items_cycles_missing_references_and_literal_tokens() {
    let book = workbook("sum", false, &[(0, "X", "Y+1"), (0, "Y", "X+1")]);
    for name in ["X", "Y", "Grand Total"] {
        assert_eq!(
            book.display(1, row(&book, name), 1, LIMIT).unwrap(),
            "#REF!"
        );
    }
    let book = workbook(
        "sum",
        false,
        &[(
            0,
            "X",
            "IFERROR(Missing,North)+South+LEN(\"Region[North]\")",
        )],
    );
    number(&book, row(&book, "X"), 1, 573.);
    let mut work = LIMIT;
    for formula in [
        "Region[-1]",
        "Product[A]",
        "Sheet1!A1",
        "SUM(A1:B2)",
        "{1,2}",
    ] {
        assert!(
            PivotCalculatedItem::new(0, Value::Text("X".into()), formula, "Region", &mut work)
                .is_err(),
            "{formula}"
        );
    }
    assert!(
        PivotCalculatedItem::new(0, Value::Text("X".into()), "North+South", "Region", &mut 1)
            .is_err()
    );
}

#[test]
fn calculated_pivot_items_draw_empty_combinations_of_nested_axis_fields() {
    // Excel's calculated-item reports display empty combinations even with
    // showAll=false. Independently checked against Contextures' multi-field
    // calculated-category example; no third-party workbook bytes are embedded.
    let mut book = workbook("sum", false, &[]);
    book.edit(
        &[
            (0, 0, 4, "Channel"),
            (0, 1, 4, "Retail"),
            (0, 2, 4, "Retail"),
            (0, 3, 4, "Retail"),
            (0, 4, 4, "Retail"),
            (0, 5, 4, "Retail"),
        ],
        LIMIT,
    )
    .unwrap();
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.source[3] = 4;
    pivot.rows = vec![0, 1];
    pivot.columns = vec![4];
    let mut work = LIMIT;
    pivot.calculated_items = vec![
        PivotCalculatedItem::new(
            4,
            Value::Text("X".into()),
            "Retail",
            "Channel",
            &mut work,
        )
        .unwrap(),
    ];
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    let empty = (0..20)
        .find(|&r| {
            book.display(1, r, 0, LIMIT).unwrap() == "East"
                && book.display(1, r, 1, LIMIT).unwrap() == "B"
        })
        .expect("missing empty East/B row");
    assert_eq!(book.display(1, empty, 2, LIMIT).unwrap(), "");
    number(&book, empty, 4, 0.);
    number(&book, row(&book, "Grand Total"), 6, 1260.);
}

#[test]
fn calculated_pivot_items_reference_categories_with_no_records_after_page_filters() {
    let mut book = workbook("sum", false, &[(0, "X", "East+North")]);
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.filters.push(PivotFilter {
        field: 1,
        selected: Some(vec![Value::Text("B".into())]),
        label: None,
        value: None,
        date: None,
    });
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    number(&book, row(&book, "X"), 1, 90.);
    number(&book, row(&book, "Grand Total"), 1, 230.);
}

#[test]
fn calculated_item_renames_use_ast_tokens_and_keep_deleted_references_missing() {
    let mut item = PivotCalculatedItem::new(0, Value::Text("Later".into()),
        "IF(\"X\"=\"X\",SUM(X,'x'),0)+'Other'", "Region", &mut { LIMIT }).unwrap();
    item.rename_reference("X", Some("O'Brien"), &mut { LIMIT }).unwrap();
    assert_eq!(item.formula, "IF(\"X\"=\"X\",SUM('O''Brien','O''Brien'),0)+'Other'");
    item.rename_reference("O'Brien", None, &mut { LIMIT }).unwrap();
    assert_eq!(item.formula, "IF(\"X\"=\"X\",SUM(#REF!,#REF!),0)+'Other'");
    let original = item.formula.clone();
    assert!(item.rename_reference("Other", Some("Changed"), &mut 1).is_err());
    assert_eq!(item.formula, original);
}

#[test]
fn calculated_item_creation_rejects_invalid_labels_and_duplicate_definitions() {
    assert_eq!(PivotCalculatedItem::reference_name(&Value::Number(1.234567890123456)), "1.23456789012346");
    assert_eq!(PivotCalculatedItem::reference_name(&Value::Bool(true)), "TRUE");
    for label in ["", "\u{0}", "\u{ffff}"] {
        assert!(PivotCalculatedItem::new(0, Value::Text(label.into()), "1", "Region", &mut { LIMIT }).is_err());
    }
    let mut book = workbook("sum", false, &[(0,"X","North+South")]);
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.calculated_items.push(PivotCalculatedItem::new(0,Value::Text("x".into()),"North","Region",&mut { LIMIT }).unwrap());
    let before = book.to_json();
    assert!(book.set_pivot("SalesSummary",Some(pivot),LIMIT).is_err());
    assert_eq!(book.to_json(),before);
}

#[test]
fn calculated_item_identity_matches_case_and_preserves_types() {
    let item = PivotCalculatedItem::new(0,Value::Text("Combined".into()),"1","Region",&mut { LIMIT }).unwrap();
    assert!(item.matches_item(&Value::Text("COMBINED".into()),&mut { LIMIT }).unwrap());
    let numeric = PivotCalculatedItem::new(0,Value::Number(1.),"1","Region",&mut { LIMIT }).unwrap();
    assert!(!numeric.matches_item(&Value::Text("1".into()),&mut { LIMIT }).unwrap());
    assert!(numeric.matches_item(&Value::Number(1.),&mut { LIMIT }).unwrap());
}
