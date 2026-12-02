//! Formulon e49de9e5 calculated_edit.cpp allows calculated items on ungrouped
//! source fields while unrelated fields have groups. Its pivot_evaluator.cpp
//! excludes grouped fields from recordless-item expansion (Apache-2.0,
//! LICENSE.Formulon). Exercise that boundary with the native grouped keys.
use safe_bash_rust::commands::spreadsheet::{
    PivotCalculatedItem, PivotFieldGroup, PivotFilter, PivotValue, Spreadsheet, Value,
};
const LIMIT: usize = 128 * 1024 * 1024;
fn setup() -> Spreadsheet {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/pivot-calculated-item.xlsx"), LIMIT)
            .unwrap();
    let source = "Region\tProduct\tAmt\tQty\nNorth\tA\t120\t4\nNorth\tB\t90\t3\nSouth\tA\t300\t5\nSouth\tB\t50\t2\nEast\tA\t70\t6";
    let edits: Vec<_> = source
        .lines()
        .enumerate()
        .flat_map(|(r, line)| line.split('\t').enumerate().map(move |(c, s)| (0, r, c, s)))
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut p = book.options.pivots[&id].clone();
    p.source = [0, 0, 5, 3];
    p.layout = None;
    p.rows = vec![0];
    p.columns = vec![16384];
    p.values = [2, 3]
        .into_iter()
        .map(|field| PivotValue {
            field,
            aggregate: "sum".into(),
            name: if field == 2 { "Amt" } else { "Qty" }.into(),
            calculation: None,
        })
        .collect();
    p.calculated_items = vec![
        PivotCalculatedItem::new(0, Value::Text("X".into()), "North+South", "Region", &mut {
            LIMIT
        })
        .unwrap(),
    ];
    p.groupings = vec![PivotFieldGroup {
        field: 16384,
        base: 1,
        name: Some("Product group".into()),
        parent: None,
        group_by: "discrete".into(),
        start: 0.,
        end: 0.,
        interval: 1.,
        auto_start: false,
        auto_end: false,
        labels: vec![],
        items: vec![
            (Value::Text("First".into()), vec![Value::Text("A".into())]),
            (Value::Text("Second".into()), vec![Value::Text("B".into())]),
        ],
    }];
    book.set_pivot(&id, Some(p), LIMIT).unwrap();
    book
}
fn cells(book: &Spreadsheet) -> Vec<Vec<String>> {
    let p = book.options.pivots.values().next().unwrap();
    (p.row..p.row + 20)
        .map(|r| {
            (p.column..p.column + 8)
                .map(|c| book.display(p.sheet, r, c, LIMIT).unwrap())
                .collect()
        })
        .collect()
}
fn amount(book: &Spreadsheet, label: &str, column: usize) -> String {
    let rows = cells(book);
    rows.iter()
        .find(|r| r[0] == label)
        .unwrap_or_else(|| panic!("missing {label}: {rows:?}"))[column]
        .clone()
}
fn roundtrips(book: &Spreadsheet) -> [Spreadsheet; 2] {
    [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ]
}
#[test]
fn calculated_items_with_unrelated_groups_recalculate_and_reopen() {
    let mut book = setup();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        assert_eq!(amount(book, "X", 1), "420");
        assert_eq!(amount(book, "X", 3), "140");
        assert_eq!(amount(book, "X", 5), "560");
        assert_eq!(amount(book, "Grand Total", 5), "1190");
    }
    book.edit(&[(0, 1, 2, "200")], LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        assert_eq!(amount(book, "X", 1), "500");
        assert_eq!(amount(book, "Grand Total", 5), "1350");
    }
}
#[test]
fn grouped_item_scopes_use_group_identities_and_preserve_dormant_selections() {
    let mut book = setup();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut p = book.options.pivots[&id].clone();
    let mut item =
        PivotCalculatedItem::new(0, Value::Text("X".into()), "North*10", "Region", &mut {
            LIMIT
        })
        .unwrap();
    item.scope = vec![(
        Some(16384),
        vec![Value::Text("first".into()), Value::Text("Dormant".into())],
    )];
    p.calculated_items.push(item);
    book.set_pivot(&id, Some(p.clone()), LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        assert_eq!(amount(book, "X", 1), "1200");
        assert_eq!(amount(book, "X", 3), "140");
        assert_eq!(amount(book, "X", 5), "1340");
        assert_eq!(amount(book, "Grand Total", 5), "1970");
        assert_eq!(
            book.options
                .pivots
                .values()
                .next()
                .unwrap()
                .calculated_items[1]
                .scope[0]
                .1
                .len(),
            2
        );
    }
    p.filters.push(PivotFilter {
        field: 16384,
        selected: Some(vec![Value::Text("Second".into())]),
        label: None,
        value: None,
        date: None,
    });
    book.set_pivot(&id, Some(p), LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        assert_eq!(amount(book, "X", 1), "140");
        assert_eq!(amount(book, "Grand Total", 1), "280");
    }
}
#[test]
fn grouped_hierarchy_never_invents_members_under_the_wrong_group() {
    let mut book = setup();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut p = book.options.pivots[&id].clone();
    p.rows = vec![16384, 1, 0];
    p.columns.clear();
    p.row_totals = false;
    p.column_totals = false;
    book.set_pivot(&id, Some(p), LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        let rows = cells(book);
        for row in rows.iter().filter(|r| r[0] == "First" || r[0] == "Second") {
            assert_eq!(
                row[1],
                if row[0] == "First" { "A" } else { "B" },
                "{rows:?}"
            );
        }
        for (group, expected) in [("First", "420"), ("Second", "140")] {
            let row = rows
                .iter()
                .find(|r| r[0] == group && r[2] == "X")
                .unwrap_or_else(|| panic!("{rows:?}"));
            assert_eq!(row[3], expected);
        }
    }
}
#[test]
fn calculated_items_still_reject_their_own_grouped_field_atomically() {
    let mut book = setup();
    let before = book.to_json();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut p = book.options.pivots[&id].clone();
    p.groupings[0].base = 0;
    assert!(book.set_pivot(&id, Some(p), LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn calendar_and_numeric_scopes_match_group_labels_after_excel_reopening() {
    for dates in [false, true] {
        let mut book = setup();
        let id = book.options.pivots.keys().next().unwrap().clone();
        let (a, b) = if dates {
            ("=DATE(2024,1,1)", "=DATE(2024,2,1)")
        } else {
            ("1", "11")
        };
        book.edit(
            &[
                (0, 1, 1, a),
                (0, 2, 1, b),
                (0, 3, 1, a),
                (0, 4, 1, b),
                (0, 5, 1, a),
            ],
            LIMIT,
        )
        .unwrap();
        let mut p = book.options.pivots[&id].clone();
        let group = &mut p.groupings[0];
        group.field = 1;
        group.name = None;
        group.items.clear();
        group.group_by = if dates { "months" } else { "range" }.into();
        group.start = if dates { 45292. } else { 0. };
        group.end = if dates { 45657. } else { 20. };
        group.interval = if dates { 1. } else { 10. };
        if !dates {
            group.labels = ["Below", "Lower", "Upper", "Above"]
                .map(str::to_owned)
                .to_vec();
        }
        p.columns = vec![1];
        let mut item =
            PivotCalculatedItem::new(0, Value::Text("X".into()), "North*10", "Region", &mut {
                LIMIT
            })
            .unwrap();
        item.scope = vec![(
            Some(1),
            vec![Value::Text(if dates { "Jan" } else { "Lower" }.into())],
        )];
        p.calculated_items.push(item);
        book.set_pivot(&id, Some(p), LIMIT).unwrap();
        for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
            assert_eq!(amount(book, "X", 1), "1200");
            assert_eq!(amount(book, "X", 3), "140");
            assert_eq!(amount(book, "Grand Total", 5), "1970");
        }
    }
}

#[test]
fn grouped_measure_aggregates_physical_values_with_calculated_categories() {
    let mut book = setup();
    let id = book.options.pivots.keys().next().unwrap().clone();
    book.edit(
        &[
            (0, 1, 1, "1"),
            (0, 2, 1, "2"),
            (0, 3, 1, "1"),
            (0, 4, 1, "2"),
            (0, 5, 1, "1"),
        ],
        LIMIT,
    )
    .unwrap();
    let mut p = book.options.pivots[&id].clone();
    p.groupings[0].items = vec![
        (Value::Text("First".into()), vec![Value::Number(1.)]),
        (Value::Text("Second".into()), vec![Value::Number(2.)]),
    ];
    p.values[0].field = 16384;
    book.set_pivot(&id, Some(p), LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        assert_eq!(amount(book, "X", 1), "2");
        assert_eq!(amount(book, "X", 3), "4");
        assert_eq!(amount(book, "Grand Total", 5), "13");
    }
}

#[test]
fn grouped_scope_identity_survives_source_column_insertion() {
    let mut book = setup();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut p = book.options.pivots[&id].clone();
    p.calculated_items[0].scope = vec![(Some(16384), vec![Value::Text("First".into())])];
    book.set_pivot(&id, Some(p), LIMIT).unwrap();
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "Peer")], LIMIT).unwrap();
    for book in std::iter::once(&book).chain(roundtrips(&book).iter()) {
        let p = book.options.pivots.values().next().unwrap();
        assert_eq!(p.groupings[0].base, 2);
        assert_eq!(p.calculated_items[0].scope[0].0, Some(16384));
        assert_eq!(amount(book, "X", 1), "420");
    }
}

#[test]
fn unsupported_averages_with_calculated_items_remain_atomic() {
    let mut book = setup();
    let before = book.to_json();
    let id = book.options.pivots.keys().next().unwrap().clone();
    for aggregate in ["average", "stdDev", "stdDevP", "var", "varP"] {
        let mut p = book.options.pivots[&id].clone();
        p.values[0].aggregate = aggregate.into();
        assert!(book.set_pivot(&id, Some(p), LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
}
