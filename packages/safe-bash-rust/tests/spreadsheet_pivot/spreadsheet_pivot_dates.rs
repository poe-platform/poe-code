use safe_bash_rust::commands::spreadsheet::{
    PivotCaptions, PivotDateFilter, PivotFilter, PivotTable, PivotValue, Spreadsheet, Value,
};
const LIMIT: usize = 64 * 1024 * 1024;
fn setup(date1904: bool) -> (Spreadsheet, PivotTable) {
    let mut book = Spreadsheet::new();
    book.options.date1904 = date1904;
    book.add_sheet("Report").unwrap();
    book.edit(
        &[
            (0, 0, 0, "When"),
            (0, 0, 1, "Amount"),
            (0, 1, 0, "2024-02-28"),
            (0, 1, 1, "1"),
            (0, 2, 0, "2024-02-29"),
            (0, 2, 1, "2"),
            (0, 3, 0, "2024-02-29 12:00:00"),
            (0, 3, 1, "3"),
            (0, 4, 0, "2024-03-01"),
            (0, 4, 1, "4"),
            (0, 5, 0, "'2024-02-29"),
            (0, 5, 1, "5"),
            (0, 6, 1, "6"),
            (0, 7, 0, "TRUE"),
            (0, 7, 1, "7"),
            (0, 8, 0, "=1/0"),
            (0, 8, 1, "8"),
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
        name: "Dates".into(),
        sheet: 1,
        row: 0,
        column: 0,
        source_sheet: 0,
        source: [0, 0, 8, 1],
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
fn amounts(book: &Spreadsheet) -> Vec<String> {
    (1..10)
        .map(|r| book.display(1, r, 1, LIMIT).unwrap())
        .filter(|s| !s.is_empty())
        .collect()
}
fn condition(operator: &str, first: Option<f64>, second: Option<f64>) -> PivotFilter {
    PivotFilter {
        field: 0,
        selected: None,
        label: None,
        value: None,
        date: Some(PivotDateFilter {
            operator: operator.into(),
            value: first,
            second,
        }),
    }
}
#[test]
fn date_comparisons_keep_typed_values_times_and_both_excel_calendars() {
    for date1904 in [false, true] {
        let (mut book, mut pivot) = setup(date1904);
        let day = PivotDateFilter::parse_input("2024-02-29", date1904, LIMIT).unwrap();
        for (operator, value, second, expected) in [
            ("equal", day, None, vec!["2", "2"]),
            ("notEqual", day, None, vec!["1", "3", "4", "8"]),
            ("olderThan", day, None, vec!["1", "1"]),
            ("olderThanOrEqual", day, None, vec!["1", "2", "3"]),
            ("newerThan", day, None, vec!["3", "4", "7"]),
            ("newerThanOrEqual", day, None, vec!["2", "3", "4", "9"]),
            (
                "between",
                day - 1.,
                Some(day + 0.5),
                vec!["1", "2", "3", "6"],
            ),
            ("notBetween", day - 1., Some(day + 0.5), vec!["4", "4"]),
        ] {
            pivot.filters = vec![condition(operator, Some(value), second)];
            book.set_pivot("dates", Some(pivot.clone()), LIMIT).unwrap();
            assert_eq!(amounts(&book), expected, "{operator} {date1904}");
            for saved in [
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            ] {
                assert_eq!(amounts(&saved), expected, "saved {operator} {date1904}");
            }
        }
    }
}
#[test]
fn date_filter_inputs_keep_excel_leap_day_and_fractional_times() {
    for (date, date1904, expected) in [
        ("1900-02-29", false, 60.),
        ("1904-01-01", true, 0.),
        ("1900-01-01", true, -1460.),
        ("1900-01-01", false, 1.),
        ("2024-02-29 12:00:00", false, 45351.5),
    ] {
        let value = PivotDateFilter::parse_input(date, date1904, LIMIT).unwrap();
        assert_eq!(value, expected);
        let filter = PivotDateFilter {
            operator: "equal".into(),
            value: Some(value),
            second: None,
        };
        let text = filter.inputs(date1904, LIMIT).unwrap();
        assert_eq!(
            PivotDateFilter::parse_input(text[0].as_ref().unwrap(), date1904, LIMIT).unwrap(),
            value
        );
    }
    for date in [
        "1900-02-29",
        "2024-02-30",
        "12:00",
        "2024-13-01",
        "not a date",
    ] {
        assert!(
            PivotDateFilter::parse_input(date, true, LIMIT).is_err(),
            "{date}"
        );
    }
}

#[test]
fn date_cache_selections_import_recalculate_and_survive_json_and_excel() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/pivot-cache-date-selection.xlsx"),
        LIMIT,
    )
    .unwrap();
    let pivot = book.options.pivots.values().next().unwrap().clone();
    assert!(
        matches!(pivot.filters[0].selected.as_deref(), Some([Value::Number(n)]) if *n == 46023.)
    );
    let values = |book: &Spreadsheet| {
        (pivot.row..pivot.row + 6)
            .filter_map(|row| {
                book.display(pivot.sheet, row, pivot.column + 1, LIMIT)
                    .unwrap()
                    .parse::<f64>()
                    .ok()
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(values(&book), vec![10., 10.]);
    book.edit(&[(pivot.source_sheet, 1, 1, "40")], LIMIT)
        .unwrap();
    assert_eq!(values(&book), vec![40., 40.]);
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for restored in [&json, &excel] {
        assert_eq!(values(restored), vec![40., 40.]);
    }
}

#[test]
fn invalid_date_conditions_leave_the_previous_pivot_and_cached_cells_unchanged() {
    let (mut book, mut pivot) = setup(false);
    pivot.filters = vec![condition("equal", Some(45351.), None)];
    book.set_pivot("dates", Some(pivot.clone()), LIMIT).unwrap();
    let before = book.to_json();
    for (op, first, second) in [
        ("equal", None, None),
        ("equal", Some(f64::INFINITY), None),
        ("equal", Some(45351.), Some(45352.)),
        ("between", Some(45351.), None),
        ("today", Some(45351.), None),
        ("M13", None, None),
        ("Q5", None, None),
        ("last7Days", None, None),
    ] {
        pivot.filters = vec![condition(op, first, second)];
        assert!(book.set_pivot("dates", Some(pivot.clone()), LIMIT).is_err());
        assert_eq!(book.to_json(), before);
        assert_eq!(amounts(&book), vec!["2", "2"]);
    }
    assert!(PivotDateFilter::parse_input("2024-02-29", false, 1).is_err());
}
#[test]
fn exact_date_operands_survive_reopen_and_manual_selection_updates() {
    let (mut book, mut pivot) = setup(false);
    let precise = 45351.123456789;
    pivot.filters = vec![condition("newerThan", Some(precise), None)];
    book.set_pivot("dates", Some(pivot), LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let filter = &book.options.pivots.values().next().unwrap().filters[0];
        assert_eq!(filter.date.as_ref().unwrap().value, Some(precise));
        assert_eq!(amounts(book), vec!["3", "4", "7"]);
        let edited = book
            .pivot_filter_selection(
                0,
                [0, 0, 8, 1],
                filter,
                &[(Value::Number(45352.), false)], None, &[],
                LIMIT,
            )
            .unwrap();
        assert_eq!(edited.date, filter.date);
    }
}
