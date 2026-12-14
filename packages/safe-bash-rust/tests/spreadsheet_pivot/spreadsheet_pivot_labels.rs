use safe_bash_rust::commands::spreadsheet::{
    PivotCaptions, PivotFilter, PivotLabelFilter, PivotTable, PivotValue, Spreadsheet, Value,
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
            (0, 2, 0, "apricot"),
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

fn label(operator: &str, value: &str, second: Option<&str>) -> PivotLabelFilter {
    PivotLabelFilter {
        operator: operator.into(),
        value: value.into(),
        second: second.map(str::to_owned),
    }
}

fn labels(book: &Spreadsheet) -> Vec<String> {
    (1..6)
        .map(|r| book.display(1, r, 0, LIMIT).unwrap())
        .filter(|s| !s.is_empty() && s != "Grand Total")
        .collect()
}

#[test]
fn label_conditions_recalculate_and_intersect_selections_after_json_and_excel() {
    let (mut book, mut pivot) = setup();
    pivot.filters = vec![PivotFilter {
        date: None,
        value: None,
        field: 0,
        selected: None,
        label: Some(label("beginsWith", "ap", None)),
    }];
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    assert_eq!(labels(&book), ["Apple", "apricot"]);
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(labels(&restored), ["Apple", "apricot"]);
        restored.edit(&[(0, 3, 0, "APPLES")], LIMIT).unwrap();
        assert_eq!(labels(&restored), ["Apple", "APPLES", "apricot"]);
        let (id, mut p) = restored
            .options
            .pivots
            .iter()
            .next()
            .map(|(id, p)| (id.clone(), p.clone()))
            .unwrap();
        p.filters[0].selected = Some(vec![
            Value::Text("Apple".into()),
            Value::Text("Plum".into()),
        ]);
        restored.set_pivot(&id, Some(p), LIMIT).unwrap();
        assert_eq!(labels(&restored), ["Apple"]);
    }
}

#[test]
fn all_label_operators_apply_case_insensitive_bounds() {
    let (mut book, mut pivot) = setup();
    for (op, value, second, want) in [
        ("equal", "APPLE", None, vec!["Apple"]),
        ("notEqual", "APPLE", None, vec!["apricot", "Pear", "Plum"]),
        ("beginsWith", "ap", None, vec!["Apple", "apricot"]),
        ("notBeginsWith", "ap", None, vec!["Pear", "Plum"]),
        ("endsWith", "AR", None, vec!["Pear"]),
        ("notEndsWith", "AR", None, vec!["Apple", "apricot", "Plum"]),
        ("contains", "pP", None, vec!["Apple"]),
        ("notContains", "pP", None, vec!["apricot", "Pear", "Plum"]),
        ("greaterThan", "pear", None, vec!["Plum"]),
        ("greaterThanOrEqual", "pear", None, vec!["Pear", "Plum"]),
        ("lessThan", "apricot", None, vec!["Apple"]),
        ("lessThanOrEqual", "apricot", None, vec!["Apple", "apricot"]),
        ("between", "apricot", Some("PEAR"), vec!["apricot", "Pear"]),
        ("notBetween", "apricot", Some("PEAR"), vec!["Apple", "Plum"]),
    ] {
        pivot.filters = vec![PivotFilter {
            date: None,
        value: None,
            field: 0,
            selected: None,
            label: Some(label(op, value, second)),
        }];
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(labels(&book), want, "{op}");
    }
    let before = book.to_json();
    pivot.filters[0].label = Some(label("between", "a", None));
    assert!(book.set_pivot("sales", Some(pivot.clone()), LIMIT).is_err());
    assert_eq!(book.to_json(), before);
    pivot.filters[0].label = Some(label("unknown", "a", None));
    assert!(book.set_pivot("sales", Some(pivot), LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn univer_text_match_groups_preserve_wildcards_and_typed_labels() {
    // Univer 4767b3b309467c283bbd52b725536ca73861e0fc (Apache-2.0),
    // sheets-filter/models/__tests__/custom-filter.spec.ts: textMatch and notEquals.
    // The worksheet matcher is exercised through the native pivot label filter.
    let (mut book, mut pivot) = setup();
    for (text, pattern, want) in [
        ("hello world", "hello*", true),
        ("hello", "hello*", true),
        ("hell", "hello*", false),
        ("hello world", "*world", true),
        ("world", "*world", true),
        ("wrld", "*world", false),
        ("hello world", "*llo w*", true),
        ("hell world", "*llo w*", false),
        ("hello", "hell?", true),
        ("helloooo", "hell?", false),
        ("helloooo", "hell?ooo", true),
        ("hello world", "hell?", false),
        ("hello", "?hell?", false),
        ("yhell", "?hell?", false),
        ("hello111", "*hello?*", true),
        ("hello", "*hello?*", false),
        ("123", "*123*", true),
        ("12", "*123*", false),
        ("a*b", "a~*b", true),
    ] {
        book.edit(&[(0, 1, 0, text)], LIMIT).unwrap();
        pivot.source[2] = 1;
        pivot.filters = vec![PivotFilter {
            date: None,
        value: None,
            field: 0,
            selected: None,
            label: Some(label("equal", pattern, None)),
        }];
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(!labels(&book).is_empty(), want, "{text:?} / {pattern:?}");
    }
}

#[test]
fn label_patterns_keep_literal_trailing_tildes_unicode_and_xml_attribute_whitespace() {
    let (mut book, mut pivot) = setup();
    pivot.source[2] = 1;
    for (op, operand, text) in [
        ("beginsWith", "A~", "a~suffix"),
        ("contains", "A~", "prefix a~ suffix"),
        ("endsWith", "A~", "prefix a~"),
        ("equal", "項目_x0041_\t\n\r", "項目_x0041_\t\n\r"),
    ] {
        book.edit(&[(0, 1, 0, text)], LIMIT).unwrap();
        pivot.filters = vec![PivotFilter {
            date: None,
        value: None,
            field: 0,
            selected: None,
            label: Some(label(op, operand, None)),
        }];
        book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
        assert_eq!(labels(&book), [text], "{op}");
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(labels(&excel), [text], "Excel: {op}; label={:?}; source={:?}", excel.options.pivots.values().next().unwrap().filters[0].label, excel.input(0,1,0));
        assert_eq!(
            excel.options.pivots.values().next().unwrap().filters[0].label,
            pivot.filters[0].label
        );
    }
}
