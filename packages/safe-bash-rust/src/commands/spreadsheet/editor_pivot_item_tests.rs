//! Ported expectations from Formulon e49de9e5, pivot_calculated_test.cpp
//! (Apache-2.0, LICENSE.Formulon): item aggregates, totals and solve order.
use super::{PivotCalculatedItem, PivotFilter, PivotValue, Spreadsheet, Value};
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn calculated_item_scopes_override_only_the_selected_intersections() {
    // Formulon CalculatedPlan::entry_applies: all field selections must match;
    // the final matching formula wins and totals aggregate the resulting cells.
    let mut book = workbook("sum", true, &[(0,"X","North+South")]);
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    let source = br#"{"field":0,"item":{"type":"text","value":"X"},"formula":"North*10","scope":[[1,[{"type":"text","value":"a"}]]]}"#;
    let json = mcp_protocol_rust::json::parse(source, mcp_protocol_rust::json::Limits::default()).unwrap();
    pivot.calculated_items.push(PivotCalculatedItem::from_json(&json).unwrap());
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    for reopened in [&book, &Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
        let at = row(&reopened,"X");
        number(&reopened,at,1,1200.);
        number(&reopened,at,3,140.);
        number(&reopened,at,5,1340.);
        number(&reopened,row(&reopened,"Grand Total"),5,1970.);
    }
}

#[test]
fn calculated_item_scope_choices_and_precedence_keep_typed_identities() {
    for (choices, a, b) in [
        (vec![Value::Text("A".into()),Value::Text("B".into())],1200.,900.),
        (Vec::new(),1200.,900.),
        (vec![Value::Text("missing".into())],420.,140.),
        (vec![Value::Number(1.)],420.,140.),
    ] {
        let mut book=workbook("sum",true,&[(0,"X","North+South")]);
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        let mut item=PivotCalculatedItem::new(0,Value::Text("X".into()),"North*10","Region",&mut {LIMIT}).unwrap();
        item.scope=vec![(Some(1),choices)];pivot.calculated_items.push(item);
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        for reopened in [&book,&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            let at=row(reopened,"X");number(reopened,at,1,a);number(reopened,at,3,b);
            number(reopened,row(reopened,"Grand Total"),5,630.+a+b);
        }
    }
    let mut book=workbook("sum",true,&[(0,"X","North+South")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    for formula in ["North*10","South*10"] {
        let mut item=PivotCalculatedItem::new(0,Value::Text("X".into()),formula,"Region",&mut {LIMIT}).unwrap();
        item.scope=vec![(Some(1),vec![Value::Text("A".into())])];pivot.calculated_items.push(item);
    }
    book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
    number(&book,row(&book,"X"),1,3000.);
    pivot.calculated_items.swap(1,2);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    number(&book,row(&book,"X"),1,1200.);
}

#[test]
fn calculated_item_missing_scope_fields_do_not_expand_the_formula() {
    let mut book=workbook("sum",true,&[(0,"X","North+South")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.calculated_items[0].scope=vec![(None,vec![Value::Text("A".into())]),(None,Vec::new())];
    book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
    assert_eq!(book.display(1,0,0,LIMIT).unwrap(),"#REF!");
    assert!(book.export_xlsx(LIMIT).is_err());
    let original=book.to_json();
    pivot.calculated_items[0].scope=vec![(Some(0),Vec::new())];
    assert!(book.set_pivot("SalesSummary",Some(pivot),LIMIT).is_err());
    assert_eq!(book.to_json(),original);
}

#[test]
fn calculated_pivot_items_participate_in_value_filters_and_cutoff_ties() {
    // Formulon ACalculatedItemTakesPartInValueFiltersWithItsCellValue.
    for (operator, bound, names, total, qty) in [
        ("topCount", 2., vec!["Banana", "X"], 1100., 11.),
        ("bottomCount", 2., vec!["Apple", "*star"], 150., 11.),
        ("greaterThan", 350., vec!["Banana", "X"], 1100., 11.),
        ("topPercent", 50., vec!["Banana", "X"], 1100., 11.),
        ("topSum", 1000., vec!["Banana", "X"], 1100., 11.),
        ("bottomSum", 120., vec!["Apple", "*star"], 150., 11.),
    ] {
        let mut book = workbook("sum", false, &[(0,"X","Banana+Apricot")]);
        let mut edits = Vec::new();
        for (r,(fruit,amt,qty)) in [("Apple","100","1"),("Apricot","300","3"),
            ("Banana","400","4"),("Cherry","200","2"),("*star","50","10")].into_iter().enumerate() {
            edits.extend([(0,r+1,0,fruit),(0,r+1,2,amt),(0,r+1,3,qty)]);
        }
        book.edit(&edits,LIMIT).unwrap();
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        pivot.filters=vec![PivotFilter {field:0,selected:None,label:None,date:None,
            value:Some(super::PivotValueFilter {operator:operator.into(),measure:Some(0),value:bound,second:None})}];
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        for name in ["Apple","Apricot","Banana","Cherry","*star","X"] {
            assert_eq!((0..10).any(|r|book.display(1,r,0,LIMIT).unwrap()==name),names.contains(&name),"{operator} {name}");
        }
        number(&book,row(&book,"Grand Total"),1,total);
        number(&book,row(&book,"Grand Total"),2,qty);
        for reopened in [Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            number(&reopened,row(&reopened,"Grand Total"),1,total);
        }
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        pivot.rows.clear();
        pivot.columns=vec![0];
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        for name in ["Apple","Apricot","Banana","Cherry","*star","X"] {
            assert_eq!((1..20).any(|c|book.display(1,0,c,LIMIT).unwrap()==name),names.contains(&name),"columns: {operator} {name}");
        }
        let total_column=(1..20).find(|&c|book.display(1,0,c,LIMIT).unwrap()=="Grand Total").unwrap();
        number(&book,2,total_column,total);
        number(&book,2,total_column+1,qty);
    }
    let mut book=workbook("sum",false,&[(0,"X","North")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.filters=vec![PivotFilter {field:0,selected:None,label:None,date:None,
        value:Some(super::PivotValueFilter {operator:"topCount".into(),measure:Some(0),value:2.,second:None})}];
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    for name in ["North","South","X"] { row(&book,name); }
    number(&book,row(&book,"Grand Total"),1,770.);
}

#[test]
fn calculated_item_filters_score_cross_axis_totals_before_relative_values() {
    // Formulon ValueFiltersScoreTheTotalsTheRowsShow: calculated columns add
    // to each score, even when the report hides its total column.
    let mut book=workbook("sum",true,&[(0,"RX","North+South"),(1,"PY","A+100")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.filters=vec![PivotFilter {field:0,selected:None,label:None,date:None,
        value:Some(super::PivotValueFilter {operator:"greaterThan".into(),measure:Some(0),value:300.,second:None})}];
    book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
    for name in ["North","South","RX"] { row(&book,name); }
    assert!(!(0..10).any(|r|book.display(1,r,0,LIMIT).unwrap()=="East"));
    number(&book,row(&book,"Grand Total"),7,2260.);
    pivot.column_totals=false;
    pivot.values[0].calculation=Some(super::PivotCalculation {kind:"totalPercent".into(),base_field:None,base_item:None});
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    for name in ["North","South","RX"] { row(&book,name); }
    assert!(!(0..10).any(|r|book.display(1,r,0,LIMIT).unwrap()=="East"));
}

#[test]
fn mixed_calculated_item_filters_score_hidden_inputs_and_recompute_ratios() {
    let mut book=workbook("sum",false,&[(0,"X","North+South")]);
    mixed_fields(&mut book,false);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.filters=vec![PivotFilter {field:0,selected:None,label:None,date:None,
        value:Some(super::PivotValueFilter {operator:"greaterThan".into(),measure:Some(0),value:35.,second:None})}];
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    approximately(&book,row(&book,"South"),1,50.);
    approximately(&book,row(&book,"X"),1,40.);
    approximately(&book,row(&book,"Grand Total"),1,910./21.);
    assert!(!(0..10).any(|r|book.display(1,r,0,LIMIT).unwrap()=="North"));
    book.edit(&[(0,1,2,"260")],LIMIT).unwrap();
    approximately(&book,row(&book,"North"),1,50.);
    approximately(&book,row(&book,"Grand Total"),1,50.);
}

#[test]
fn calculated_items_keep_hidden_references_through_label_and_date_conditions() {
    let mut book=workbook("sum",false,&[(0,"X","North+South")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.filters=vec![PivotFilter {field:0,selected:Some(vec![Value::Text("X".into())]),date:None,value:None,
        label:Some(super::PivotLabelFilter {operator:"beginsWith".into(),value:"X".into(),second:None})}];
    book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
    number(&book,row(&book,"X"),1,560.);
    number(&book,row(&book,"Grand Total"),1,560.);
    pivot.filters[0].selected=None;
    pivot.filters[0].label=None;
    pivot.filters[0].date=Some(super::PivotDateFilter {operator:"equal".into(),value:Some(46023.),second:None});
    pivot.calculated_items[0]=PivotCalculatedItem::new(0,Value::Number(46023.),"North+South","Region",&mut {LIMIT}).unwrap();
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    number(&book,row(&book,"Grand Total"),1,560.);
    let before=book.to_json();
    assert!(book.edit(&[(0,1,2,"50")],1).is_err());
    assert_eq!(book.to_json(),before);
}

#[test]
fn calculated_item_top_filters_rank_siblings_and_recalculate_each_filter_pass() {
    let mut book=workbook("sum",false,&[(0,"X","North+South")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.rows=vec![0,1];
    pivot.subtotals=vec![super::PivotSubtotal {field:0,aggregates:vec!["automatic".into()],at_top:false}];
    pivot.filters=vec![PivotFilter {field:1,selected:None,label:None,date:None,
        value:Some(super::PivotValueFilter {operator:"topCount".into(),measure:Some(0),value:1.,second:None})},
        PivotFilter {field:0,selected:None,label:None,date:None,
        value:Some(super::PivotValueFilter {operator:"greaterThan".into(),measure:Some(0),value:150.,second:None})}];
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    number(&book,row(&book,"South Total"),2,300.);
    number(&book,row(&book,"X Total"),2,420.);
    number(&book,row(&book,"Grand Total"),2,720.);
    assert!(!(0..20).any(|r|book.display(1,r,0,LIMIT).unwrap()=="North"));
}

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


#[test]
fn calculated_item_positions_follow_display_order_and_filters() {
    // Formulon PositionalReferencesCountDisplayedItems, adapted to our
    // alphabetically sorted axis. Calculated categories count as siblings too.
    let mut book = workbook("sum", false, &[
        (0, "TPrev", "Region[-1]"), (0, "UNext", "Region[+1]"),
        (0, "VFar", "Region[-9]"), (0, "WFirst", "Region[1]"),
    ]);
    number(&book, row(&book, "TPrev"), 1, 350.);
    number(&book, row(&book, "WFirst"), 1, 70.);
    for name in ["UNext", "VFar", "Grand Total"] {
        assert_eq!(book.display(1, row(&book, name), 1, LIMIT).unwrap(), "#REF!");
    }
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.filters.push(PivotFilter { field: 0, selected: Some(
        ["North", "TPrev", "WFirst"].map(|s| Value::Text(s.into())).to_vec()),
        label: None, value: None, date: None });
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    number(&book, row(&book, "TPrev"), 1, 210.);
    number(&book, row(&book, "WFirst"), 1, 210.);
    number(&book, row(&book, "Grand Total"), 1, 630.);
}

#[test]
fn calculated_item_positions_round_trip_and_keep_ast_rename_spans() {
    let mut book = workbook("sum", false, &[(0, "X", "Region[-1]+Region[1]+North")]);
    book.edit(&[(0, 0, 0, "O'Brien")], LIMIT).unwrap();
    for book in [Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()] {
        number(&book, row(&book, "X"), 1, 630.);
        let item = &book.options.pivots["SalesSummary"].calculated_items[0];
        assert_eq!(item.formula, "[-1]+[1]+North");
        let mut item = item.clone();
        item.rename_reference("North", Some("New"), &mut { LIMIT }).unwrap();
        assert_eq!(item.formula, "[-1]+[1]+'New'");
    }
    let mut item = PivotCalculatedItem::new(0, Value::Text("X".into()),
        "Region[1]+'[1]'+LEN(\"Region[-1]\")+Region['1']", "Region", &mut { LIMIT }).unwrap();
    assert_eq!(item.exported_formula("O'Brien", &mut { LIMIT }).unwrap(),
        "'O''Brien'[1]+'[1]'+LEN(\"Region[-1]\")+'1'");
    item.rename_reference("[1]", Some("Literal"), &mut { LIMIT }).unwrap();
    assert_eq!(item.formula, "[1]+'Literal'+LEN(\"Region[-1]\")+'1'");
}

#[test]
fn calculated_item_positions_bounds_cycles_and_nested_siblings() {
    for formula in ["Region[0]", "Region[+0]", "Region[2147483647]", "Region[-2147483648]"] {
        let book = workbook("sum", false, &[(0, "X", formula)]);
        assert_eq!(book.display(1, row(&book, "X"), 1, LIMIT).unwrap(), "#REF!", "{formula}");
    }
    for formula in ["Region[2147483648]", "Region[-2147483649]", "[+2147483648]", "[]", "[x]"] {
        assert!(PivotCalculatedItem::new(0, Value::Text("X".into()), formula, "Region", &mut { LIMIT }).is_err(), "{formula}");
    }
    let mut book = workbook("sum", true, &[(1, "Prev", "Product[-1]"), (1, "First", "Product[1]")]);
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    pivot.rows = vec![0, 1];
    pivot.columns.clear();
    book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
    for (region, expected) in [("East", 70.), ("North", 120.), ("South", 300.)] {
        for label in ["First", "Prev"] {
            let r = (0..30).find(|&r| book.display(1,r,0,LIMIT).unwrap()==region
                && book.display(1,r,1,LIMIT).unwrap()==label).unwrap();
            number(&book, r, 2, expected);
        }
    }
}


#[test]
fn calculated_item_positions_on_columns_follow_source_category_changes() {
    let mut book = workbook("sum", true, &[(1, "X", "Product[-1]-Product[1]")]);
    let column = (1..12).find(|&c| book.display(1,0,c,LIMIT).unwrap()=="X").unwrap();
    number(&book,row(&book,"North"),column,-30.);
    number(&book,row(&book,"East"),column,-70.);
    // Move A after B by editing its label. The positions now reach C and B;
    // the original formula must not stay bound to its old import-time names.
    book.edit(&[(0,1,1,"C"),(0,3,1,"C"),(0,5,1,"C")],LIMIT).unwrap();
    number(&book,row(&book,"North"),column,30.);
    // Quoted numeric content is a name; an unquoted integer is a position.
    let mut book=workbook("sum",false,&[(0,"X","Region['1']+Region[1]")]);
    book.edit(&[(0,5,0,"1")],LIMIT).unwrap();
    number(&book,row(&book,"X"),1,140.);
}


fn mixed_fields(book: &mut Spreadsheet, visible_sources: bool) {
    use super::PivotCalculatedField;
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    let fields=[(0,"Region".into()),(1,"Product".into()),(2,"Amt".into()),(3,"Qty".into()),(16384,"Price".into())];
    pivot.calculated_fields=vec![
        PivotCalculatedField::new(16384,"Price".into(),"Amt/Qty".into(),&fields[..4],&mut { LIMIT }).unwrap(),
        PivotCalculatedField::new(16385,"Double".into(),"Price*2".into(),&fields,&mut { LIMIT }).unwrap(),
    ];
    if visible_sources {pivot.values[0].aggregate="count".into();} else {pivot.values.clear();}
    for (field,name) in [(16384,"Price"),(16385,"Double")] {
        pivot.values.push(PivotValue {field,name:name.into(),aggregate:"sum".into(),calculation:None});
    }
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
}
fn approximately(book: &Spreadsheet, row: usize, column: usize, expected: f64) {
    let text=book.display(1,row,column,LIMIT).unwrap();
    let actual=text.parse::<f64>().unwrap_or_else(|_|panic!("{row},{column}: {text}"));
    assert!((actual-expected).abs()<=expected.abs().max(1.)*1e-12,"{row},{column}: {actual} != {expected}");
}
#[test]
fn mixed_calculated_pivot_fields_use_item_sums_and_recompute_totals() {
    // Formulon CalculatedFieldOnACalculatedItemRowSumsTheItemCells.
    // Visible COUNT measures must not capture the hidden SUM inputs.
    for visible in [true,false] {
        let mut book=workbook("sum",false,&[(0,"X","North+South")]);
        mixed_fields(&mut book,visible);
        let column=if visible {3} else {1};
        for (name,price) in [("East",70./6.),("North",30.),("South",50.),("X",40.),("Grand Total",35.)] {
            approximately(&book,row(&book,name),column,price);
            approximately(&book,row(&book,name),column+1,price*2.);
        }
        if visible {number(&book,row(&book,"X"),1,4.);number(&book,row(&book,"Grand Total"),1,9.);}
        for mut reopened in [Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            assert_eq!(reopened.options.pivots["SalesSummary"].calculated_items.len(),1);
            assert_eq!(reopened.options.pivots["SalesSummary"].calculated_fields.len(),2);
            approximately(&reopened,row(&reopened,"X"),column,40.);
            reopened.edit(&[(0,1,2,"260"),(0,0,2,"Revenue")],LIMIT).unwrap();
            approximately(&reopened,row(&reopened,"X"),column,50.);
            approximately(&reopened,row(&reopened,"Grand Total"),column,1470./34.);
        }
    }
}
#[test]
fn mixed_calculated_pivot_fields_keep_hidden_dependencies_and_empty_intersections() {
    let mut book=workbook("sum",true,&[(0,"X","North+South"),(1,"Z","A+B")]);
    mixed_fields(&mut book,false);
    let b=(1..10).find(|&c|book.display(1,0,c,LIMIT).unwrap()=="B").unwrap();
    assert_eq!(book.display(1,row(&book,"East"),b,LIMIT).unwrap(),"");
    assert_eq!(book.display(1,row(&book,"East"),b+1,LIMIT).unwrap(),"");
    let z=(1..10).find(|&c|book.display(1,0,c,LIMIT).unwrap()=="Z").unwrap();
    approximately(&book,row(&book,"X"),z,40.);
    approximately(&book,row(&book,"Grand Total"),z,35.);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.filters.push(PivotFilter {field:0,selected:Some(vec![Value::Text("X".into())]),label:None,value:None,date:None});
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    approximately(&book,row(&book,"Grand Total"),z,40.);
}
#[test]
fn mixed_calculated_pivot_fields_propagate_cycles_and_fail_atomically_at_the_limit() {
    let mut book=workbook("sum",false,&[(0,"X","Missing")]);
    mixed_fields(&mut book,false);
    assert_eq!(book.display(1,row(&book,"X"),1,LIMIT).unwrap(),"#REF!");
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.calculated_items[0]=PivotCalculatedItem::new(0,Value::Text("X".into()),"North+South","Region",&mut { LIMIT }).unwrap();
    let names=[(16384,"Price".into()),(16385,"Double".into())];
    pivot.calculated_fields[0]=super::PivotCalculatedField::new(16384,"Price".into(),"Double+1".into(),&names,&mut { LIMIT }).unwrap();
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    assert_eq!(book.display(1,row(&book,"X"),1,LIMIT).unwrap(),"#REF!");
    let before=book.to_json();
    assert!(book.edit(&[(0,1,2,"200")],1).is_err());
    assert_eq!(book.to_json(),before);
}


#[test]
fn mixed_calculated_pivot_subtotals_recompute_even_when_a_leaf_ratio_is_an_error() {
    let mut book=workbook("sum",false,&[(0,"X","North+South")]);
    mixed_fields(&mut book,false);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.rows=vec![0,1];
    pivot.subtotals=vec![super::PivotSubtotal {field:0,aggregates:vec!["automatic".into()],at_top:false}];
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    approximately(&book,row(&book,"North Total"),2,30.);
    approximately(&book,row(&book,"X Total"),2,40.);
    approximately(&book,row(&book,"Grand Total"),2,35.);
    book.edit(&[(0,2,3,"0")],LIMIT).unwrap();
    let north_b=(0..25).find(|&r|book.display(1,r,0,LIMIT).unwrap()=="North"
        &&book.display(1,r,1,LIMIT).unwrap()=="B").unwrap();
    assert_eq!(book.display(1,north_b,2,LIMIT).unwrap(),"#DIV/0!");
    approximately(&book,row(&book,"North Total"),2,52.5);
    approximately(&book,row(&book,"X Total"),2,560./11.);
    approximately(&book,row(&book,"Grand Total"),2,1190./28.);
}


#[test]
fn pivot_value_sort_orders_calculated_categories_on_both_axes() {
    // Formulon e49de9e5 ACalculatedItemSortsByItsValue (Apache-2.0).
    for columns in [false, true] {
        for descending in [false, true] {
            let mut book = workbook("sum", false, &[(0,"X","North+South")]);
            let mut pivot = book.options.pivots["SalesSummary"].clone();
            if columns { pivot.columns = vec![0]; pivot.rows.clear(); }
            let mut layout = super::PivotLayout { hide_values_row: false, compact: false, outline: false,
                compact_data: false, outline_data: false, indent: 1, fields: Vec::new() };
            let mut field = layout.field(0);
            field.value_sort = Some(super::PivotValueSort {scope: Vec::new(), measure: Some(0), descending});
            layout.fields.push(field); pivot.layout = Some(layout);
            book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
            let order = |book: &Spreadsheet| {
                let mut found = Vec::new();
                for r in 0..15 { for c in 0..15 {
                    let label = book.display(1,r,c,LIMIT).unwrap();
                    if ["East","North","South","X"].contains(&label.as_str()) {
                        found.push((if columns {c} else {r}, label));
                    }
                }}
                found.sort(); found.into_iter().map(|(_,v)|v).collect::<Vec<_>>()
            };
            let expected = if descending {vec!["X","South","North","East"]} else {vec!["East","North","South","X"]};
            assert_eq!(order(&book), expected, "column={columns} descending={descending}");
            let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            assert_eq!(order(&reopened), expected);
            let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            assert_eq!(order(&reopened), expected);
        }
    }
}

#[test]
fn pivot_value_sort_uses_original_values_and_drives_running_totals() {
    let mut book = workbook("sum", false, &[(0,"X","North+South")]);
    let mut pivot = book.options.pivots["SalesSummary"].clone();
    let mut layout = super::PivotLayout { hide_values_row: false, compact: false, outline: false,
        compact_data: false, outline_data: false, indent: 1, fields: Vec::new() };
    let mut field = layout.field(0);
    field.value_sort = Some(super::PivotValueSort {scope: Vec::new(), measure: Some(0), descending: true});
    layout.fields.push(field); pivot.layout = Some(layout);
    pivot.values[0].calculation = Some(super::PivotCalculation {kind: "runTotal".into(), base_field: Some(0), base_item: None});
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    for (name, total) in [("X",560.),("South",910.),("North",1120.),("East",1190.)] {
        number(&book,row(&book,name),1,total);
    }
}

#[test]
fn pivot_value_sort_imports_original_excel_reports() {
    // Original Excel reports from Formulon e49de9e5 (Apache-2.0),
    // tests/fixtures/excel/pivot_autosort/as1..as4.xlsx. Expectations read
    // independently from the saved worksheet cells, not our exporter.
    for (bytes, labels, columns) in [
        (include_bytes!("../../../tests/fixtures/pivot-autosort-1.xlsx").as_slice(), vec!["North","West","East","South"], false),
        (include_bytes!("../../../tests/fixtures/pivot-autosort-2.xlsx").as_slice(), vec!["South","East","West","North"], false),
        (include_bytes!("../../../tests/fixtures/pivot-autosort-3.xlsx").as_slice(), vec!["Fig","Pear","Apple"], true),
        (include_bytes!("../../../tests/fixtures/pivot-autosort-4.xlsx").as_slice(), vec!["North","East","West","South"], false),
    ] {
        let mut book=Spreadsheet::import_xlsx(bytes,LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1);
        let name=book.options.pivots.keys().next().unwrap().clone();
        let pivot=&book.options.pivots[&name];
        let (sheet,top,left)=(pivot.sheet,pivot.row,pivot.column);
        let check=|book:&Spreadsheet| {
            let mut found=Vec::new();
            for r in top..top+15 { for c in left..left+15 {
                let label=book.display(sheet,r,c,LIMIT).unwrap();
                if labels.contains(&label.as_str()) { found.push((if columns {c} else {r},label)); }
            }}
            found.sort();
            assert_eq!(found.into_iter().map(|(_,v)|v).collect::<Vec<_>>(),labels);
        };
        check(&book);
        check(&Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap());
        // A source edit must recalculate the imported sort, not reuse saved cells.
        book.edit(&[(0,1,2,"500")],LIMIT).unwrap();
        if columns { assert_eq!(book.display(sheet,top+1,left+1,LIMIT).unwrap(),"Apple"); }
        else if book.options.pivots[&name].values.len()==1 {
            let first=book.display(sheet,top+1,left,LIMIT).unwrap();
            assert_eq!(first,if labels[0]=="North" {"North"} else {"East"});
        }
    }
}

#[test]
fn pivot_value_sort_ties_and_nested_siblings_are_deterministic() {
    let mut book=workbook("sum",false,&[]);
    book.edit(&[(0,1,2,"90"),(0,3,2,"50")],LIMIT).unwrap();
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.rows=vec![0,1];
    let mut layout=super::PivotLayout { hide_values_row: false,compact:false,outline:false,compact_data:false,outline_data:false,indent:1,fields:Vec::new()};
    for f in [0,1] {
        let mut field=layout.field(f);
        field.value_sort=Some(super::PivotValueSort {scope: Vec::new(), measure:Some(0),descending:true});
        layout.fields.push(field);
    }
    pivot.layout=Some(layout);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    assert!(row(&book,"North")<row(&book,"South"));
    assert!(row(&book,"South")<row(&book,"East"));
    // Equal scores use descending labels within each parent, never mix parents.
    assert_eq!(book.display(1,row(&book,"North"),1,LIMIT).unwrap(),"B");
    assert_eq!(book.display(1,row(&book,"North")+1,1,LIMIT).unwrap(),"A");
}

#[test]
fn pivot_value_sort_keeps_measure_identity_when_source_columns_are_deleted() {
    for measure in [0,1] {
        let mut book=workbook("sum",false,&[]);
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        let mut layout=super::PivotLayout { hide_values_row: false,compact:false,outline:false,compact_data:false,outline_data:false,indent:1,fields:Vec::new()};
        let mut field=layout.field(0);
        field.value_sort=Some(super::PivotValueSort {scope: Vec::new(), measure:Some(measure),descending:true});
        layout.fields.push(field);pivot.layout=Some(layout);
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        book.edit_axis(0,true,2,-1,LIMIT).unwrap();
        let pivot=&book.options.pivots["SalesSummary"];
        let sort=pivot.layout.as_ref().unwrap().field(0).value_sort.unwrap();
        assert_eq!(sort.measure,if measure==0 {None} else {Some(0)});
        if measure==0 {
            assert_eq!(book.display(1,0,0,LIMIT).unwrap(),"#REF!");
            let reopened=Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap();
            assert_eq!(reopened.display(1,0,0,LIMIT).unwrap(),"#REF!");
            assert!(book.export_xlsx(LIMIT).is_err());
        } else {assert!(row(&book,"North")<row(&book,"East"));}
    }
}

#[test]
fn pivot_value_sort_calculated_measures_recompute_parent_ratios() {
    let mut book=workbook("sum",false,&[(0,"X","North+South")]);
    mixed_fields(&mut book,false);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    let mut layout=super::PivotLayout { hide_values_row: false,compact:false,outline:false,compact_data:false,outline_data:false,indent:1,fields:Vec::new()};
    let mut field=layout.field(0);
    field.value_sort=Some(super::PivotValueSort {scope: Vec::new(), measure:Some(0),descending:true});
    layout.fields.push(field);pivot.layout=Some(layout);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    assert!(row(&book,"South")<row(&book,"X"));
    assert!(row(&book,"X")<row(&book,"North"));
    assert!(row(&book,"North")<row(&book,"East"));
    approximately(&book,row(&book,"X"),1,40.);
}

fn scoped_sort(pivot: &mut super::PivotTable, scope: Vec<(Option<usize>,Value<String>)>, measure: usize) {
    let mut layout=super::PivotLayout { hide_values_row: false,compact:false,outline:false,compact_data:false,outline_data:false,indent:1,fields:Vec::new()};
    let mut field=layout.field(0);
    field.value_sort=Some(super::PivotValueSort {scope,measure:Some(measure),descending:true});
    layout.fields.push(field);pivot.layout=Some(layout);
}

fn region_order(book: &Spreadsheet, columns: bool) -> Vec<String> {
    let mut found=Vec::new();
    for r in 0..20 {for c in 0..20 {
        let text=book.display(1,r,c,LIMIT).unwrap();
        if ["North","South","East"].contains(&text.as_str()) {found.push((if columns {c} else {r},text));}
    }}
    found.sort();found.dedup();found.into_iter().map(|(_,v)|v).collect()
}

#[test]
fn pivot_value_sort_scope_handles_both_axes_nested_prefixes_and_measures() {
    for columns in [false,true] {for (scope,measure,expected) in [
        (vec![(Some(1),Value::Text("A".into()))],0,vec!["South","North","East"]),
        (vec![(Some(1),Value::Text("A".into()))],1,vec!["East","South","North"]),
        (vec![(Some(1),Value::Text("A".into())),(Some(3),Value::Number(4.))],0,vec!["North","South","East"]),
        (vec![(Some(1),Value::Text("B".into()))],0,vec!["North","South","East"]),
    ] {
        let mut book=workbook("sum",true,&[]);
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        pivot.columns=vec![1,3];
        if columns {std::mem::swap(&mut pivot.rows,&mut pivot.columns);}
        scoped_sort(&mut pivot,scope,measure);
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        assert_eq!(region_order(&book,columns),expected);
        for reopened in [Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            assert_eq!(region_order(&reopened,columns),expected);
        }
    }}
}

#[test]
fn pivot_value_sort_scope_absence_is_zero_and_never_captures_totals() {
    for selected in ["B","Missing"] {
        let mut book=workbook("sum",true,&[]);
        book.edit(&[(0,2,2,"-90")],LIMIT).unwrap();
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        scoped_sort(&mut pivot,vec![(Some(1),Value::Text(selected.into()))],0);
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        let expected=if selected=="B" {vec!["South","East","North"]} else {vec!["South","North","East"]};
        assert_eq!(region_order(&book,false),expected);
        let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
        assert_eq!(region_order(&reopened,false),expected);
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        pivot.filters.push(PivotFilter {field:1,selected:Some(vec![Value::Text("A".into())]),label:None,value:None,date:None});
        book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
        assert_eq!(region_order(&book,false),vec!["South","North","East"]);
    }
}

#[test]
fn pivot_value_sort_scope_tracks_column_edits_and_rejects_removed_fields() {
    let mut book=workbook("sum",true,&[]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    scoped_sort(&mut pivot,vec![(Some(1),Value::Text("B".into()))],0);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    book.edit_axis(0,true,1,1,LIMIT).unwrap();
    book.edit(&[(0,0,1,"Extra")],LIMIT).unwrap();
    let sort=book.options.pivots["SalesSummary"].layout.as_ref().unwrap().field(0).value_sort.unwrap();
    assert_eq!(sort.scope[0].0,Some(2));
    assert_eq!(region_order(&book,false),vec!["North","South","East"]);
    book.edit_axis(0,true,2,-1,LIMIT).unwrap();
    let pivot=&book.options.pivots["SalesSummary"];
    assert_eq!(pivot.layout.as_ref().unwrap().field(0).value_sort.unwrap().scope[0].0,None);
    assert_eq!(book.display(1,0,0,LIMIT).unwrap(),"#REF!");
    assert!(book.export_xlsx(LIMIT).is_err());
    let reopened=Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap();
    assert_eq!(reopened.display(1,0,0,LIMIT).unwrap(),"#REF!");
}

#[test]
fn pivot_value_sort_scope_uses_calculated_items_and_derived_group_fields() {
    let mut book=workbook("sum",true,&[(1,"Z","A-B")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    scoped_sort(&mut pivot,vec![(Some(1),Value::Text("Z".into()))],0);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    assert_eq!(region_order(&book,false),vec!["South","East","North"]);
    let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    assert_eq!(region_order(&reopened,false),vec!["South","East","North"]);

    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.calculated_items.clear();
    pivot.columns=vec![16384,1];
    pivot.groupings.push(super::PivotFieldGroup {field:16384,base:1,name:Some("Group".into()),parent:None,
        group_by:"discrete".into(),start:0.,end:0.,interval:1.,auto_start:false,auto_end:false,labels:Vec::new(),
        items:vec![(Value::Text("Chosen".into()),vec![Value::Text("B".into())])]});
    scoped_sort(&mut pivot,vec![(Some(16384),Value::Text("Chosen".into()))],0);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    assert_eq!(region_order(&book,false),vec!["North","South","East"]);
    let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    assert_eq!(region_order(&reopened,false),vec!["North","South","East"]);
}

#[test]
fn pivot_label_sort_imports_original_excel_reports_and_recalculates() {
    // Formulon e49de9e5, Apache-2.0: original Excel autosort as5/as6.
    // Expected orders come from the saved worksheet, independently of our exporter.
    for (bytes,expected) in [
        (include_bytes!("../../../tests/fixtures/pivot-autosort-5.xlsx").as_slice(),vec!["East","North","South","West"]),
        (include_bytes!("../../../tests/fixtures/pivot-autosort-6.xlsx").as_slice(),vec!["West","South","North","East"]),
    ] {
        let mut book=Spreadsheet::import_xlsx(bytes,LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1);
        let pivot=book.options.pivots.values().next().unwrap().clone();
        let order=|book:&Spreadsheet| (pivot.row..pivot.row+10).filter_map(|r|{
            let label=book.display(pivot.sheet,r,pivot.column,LIMIT).unwrap();
            expected.contains(&label.as_str()).then_some(label)
        }).collect::<Vec<_>>();
        assert_eq!(order(&book),expected);
        book.edit(&[(0,1,2,"500")],LIMIT).unwrap();
        assert_eq!(order(&book),expected);
        for reopened in [Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            assert_eq!(order(&reopened),expected);
        }
    }
}

#[test]
fn pivot_manual_sort_appends_unlisted_items_in_source_order_before_filtering() {
    // Formulon ManualSortAppendsUnlistedItemsInSourceOrder; the hidden first
    // West record must still establish its rank and spelling.
    let mut book=workbook("sum",false,&[]);
    book.edit(&[(0,1,0,"West"),(0,1,2,"0"),(0,2,0,"East"),(0,2,2,"1"),
        (0,3,0,"South"),(0,3,2,"1"),(0,4,0,"North"),(0,4,2,"1"),
        (0,5,0,"WEST"),(0,5,2,"1")],LIMIT).unwrap();
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    scoped_sort(&mut pivot,Vec::new(),0);
    let field=&mut pivot.layout.as_mut().unwrap().fields[0];
    field.value_sort=None;field.sort="manual".into();
    field.items=std::sync::Arc::new(vec![super::RecordValue::String("South".into())]);
    pivot.filters.push(PivotFilter {field:2,selected:Some(vec![Value::Number(1.)]),label:None,date:None,value:None});
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    let check=|book:&Spreadsheet| {
        let labels=(0..10).map(|r|book.display(1,r,0,LIMIT).unwrap())
            .filter(|s|["South","West","East","North","WEST"].contains(&s.as_str())).collect::<Vec<_>>();
        assert_eq!(labels,["South","West","East","North"]);
    };
    check(&book);
    check(&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap());
    check(&Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap());
}

#[test]
fn pivot_manual_sort_drives_running_totals_and_calculated_item_positions() {
    let mut book=workbook("sum",false,&[(0,"X","Region[1]")]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    scoped_sort(&mut pivot,Vec::new(),0);
    let field=&mut pivot.layout.as_mut().unwrap().fields[0];
    field.value_sort=None;field.sort="manual".into();
    field.items=std::sync::Arc::new(vec![super::RecordValue::String("South".into())]);
    book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
    number(&book,row(&book,"X"),1,350.);
    pivot.values[0].calculation=Some(super::PivotCalculation {kind:"runTotal".into(),base_field:Some(0),base_item:None});
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    for (name,expected) in [("South",350.),("North",560.),("East",630.),("X",980.)] {
        number(&book,row(&book,name),1,expected);
    }
    let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    number(&reopened,row(&reopened,"X"),1,980.);
}

#[test]
fn pivot_manual_sort_orders_group_items_independently_of_the_cache() {
    let mut book=workbook("sum",true,&[]);
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.columns=vec![16384];
    pivot.groupings.push(super::PivotFieldGroup {field:16384,base:1,name:Some("Group".into()),parent:None,
        group_by:"discrete".into(),start:0.,end:0.,interval:1.,auto_start:false,auto_end:false,labels:Vec::new(),
        items:vec![(Value::Text("First".into()),vec![Value::Text("A".into())]),
            (Value::Text("Second".into()),vec![Value::Text("B".into())])]});
    scoped_sort(&mut pivot,Vec::new(),0);
    let field=&mut pivot.layout.as_mut().unwrap().fields[0];
    field.field=16384;field.value_sort=None;field.sort="manual".into();
    field.items=std::sync::Arc::new(vec![super::RecordValue::String("Second".into()),super::RecordValue::String("First".into())]);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    let check=|book:&Spreadsheet| {
        let labels=(0..12).map(|c|book.display(1,1,c,LIMIT).unwrap())
            .filter(|s|["First","Second"].contains(&s.as_str())).collect::<Vec<_>>();
        assert_eq!(labels,["Second","First"]);
    };
    check(&book);
    check(&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap());
    let mut reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    check(&reopened);
    reopened.edit(&[(0,1,2,"121")],LIMIT).unwrap();
    check(&Spreadsheet::import_xlsx(&reopened.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap());

    // A grouped report can also show its physical members as a nested field.
    // Their saved item order must not renumber the shared cache references.
    let mut pivot=book.options.pivots["SalesSummary"].clone();
    pivot.columns.push(1);
    let layout=pivot.layout.as_mut().unwrap();
    let mut field=layout.field(1);
    field.sort="manual".into();
    field.items=std::sync::Arc::new(vec![super::RecordValue::String("b".into()),super::RecordValue::String("Absent".into()),super::RecordValue::String("A".into())]);
    layout.fields.push(field);
    book.set_pivot("SalesSummary",Some(pivot),LIMIT).unwrap();
    for _ in 0..2 {
        book=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1);
        check(&book);
        book.edit(&[(0,1,2,"122")],LIMIT).unwrap();
        number(&book,row(&book,"North"),1,90.);
        number(&book,row(&book,"North"),3,122.);
    }
}

#[test]
fn nested_label_and_manual_pivot_sorts_preserve_both_axis_hierarchies() {
    // Formulon NestedAscendingDescendingAndManualSortsPreserveHierarchy.
    for columns in [false, true] {
        for (sort, expected) in [
            ("ascending", [("North", "A"), ("North", "B"), ("South", "A"), ("South", "B")]),
            ("descending", [("South", "B"), ("South", "A"), ("North", "B"), ("North", "A")]),
            ("manual", [("South", "B"), ("South", "A"), ("North", "B"), ("North", "A")]),
        ] {
            let mut book = workbook("sum", false, &[]);
            let mut pivot = book.options.pivots["SalesSummary"].clone();
            pivot.source[2] = 4;
            pivot.values.truncate(1);
            pivot.rows = if columns { vec![] } else { vec![0, 1] };
            pivot.columns = if columns { vec![0, 1] } else { vec![] };
            pivot.row_totals = false;
            pivot.column_totals = false;
            scoped_sort(&mut pivot, Vec::new(), 0);
            let layout = pivot.layout.as_mut().unwrap();
            layout.fields.clear();
            for (id, labels) in [(0, ["South", "North"]), (1, ["B", "A"])] {
                let mut field = layout.field(id);
                field.sort = sort.into();
                field.repeat_labels = true;
                field.items = std::sync::Arc::new(labels.map(|s| super::RecordValue::String(s.into())).to_vec());
                layout.fields.push(field);
            }
            book.set_pivot("SalesSummary", Some(pivot), LIMIT).unwrap();
            for reopened in [&book, &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()] {
                let mut actual = Vec::new();
                for i in 0..12 {
                    let read = |j| if columns { reopened.display(1, j, i, LIMIT).unwrap() } else { reopened.display(1, i, j, LIMIT).unwrap() };
                    let cells = (0..4).map(read).collect::<Vec<_>>();
                    if let Some(j) = cells.iter().position(|s| ["North", "South"].contains(&s.as_str())) {
                        if let Some(product) = cells.get(j + 1).filter(|s| ["A", "B"].contains(&s.as_str())) {
                            actual.push((cells[j].clone(), product.clone()));
                        }
                    }
                }
                assert_eq!(actual, expected.map(|(a,b)| (a.to_string(), b.to_string())), "{sort}, columns={columns}");
            }
        }
    }
}

#[test]
fn discrete_group_label_sort_compares_labels_instead_of_group_ids() {
    for (first, second, ascending) in [
        (Value::Text("Zeta".into()), Value::Text("alpha".into()), ["alpha", "Zeta"]),
        (Value::Number(10.), Value::Number(2.), ["2", "10"]),
    ] {
        let mut book=workbook("sum",true,&[]);
        let mut pivot=book.options.pivots["SalesSummary"].clone();
        pivot.columns=vec![16384];
        pivot.groupings.push(super::PivotFieldGroup {field:16384,base:1,name:Some("Group".into()),parent:None,
            group_by:"discrete".into(),start:0.,end:0.,interval:1.,auto_start:false,auto_end:false,labels:Vec::new(),
            items:vec![(first,vec![Value::Text("A".into())]),(second,vec![Value::Text("B".into())])]});
        scoped_sort(&mut pivot,Vec::new(),0);
        let field=&mut pivot.layout.as_mut().unwrap().fields[0];
        field.field=16384;field.value_sort=None;
        for descending in [false,true] {
            pivot.layout.as_mut().unwrap().fields[0].sort=if descending {"descending"} else {"ascending"}.into();
            book.set_pivot("SalesSummary",Some(pivot.clone()),LIMIT).unwrap();
            let expected=if descending {[ascending[1],ascending[0]]} else {ascending};
            for reopened in [&book,&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
                &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
                assert_eq!([reopened.display(1,1,1,LIMIT).unwrap(),reopened.display(1,1,3,LIMIT).unwrap()],expected);
            }
        }
    }
}
