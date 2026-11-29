use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn reference_array_recalculates_and_roundtrips_as_an_excel_array() {
    let mut book = Spreadsheet::new();
    let formula = r#"=QUERY({A1:B3},"select Col1,Col2*2 label Col2*2 'Double'",1)"#;
    book.edit(
        &[
            (0, 0, 0, "Name"),
            (0, 0, 1, "Amount"),
            (0, 1, 0, "Ada"),
            (0, 1, 1, "3"),
            (0, 2, 0, "Lin"),
            (0, 2, 1, "5"),
            (0, 0, 3, formula),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.input(0, 0, 3), formula);
    let mut saved = book;
    for kind in 0..3 {
        if kind == 1 {
            saved = Spreadsheet::from_json(&saved.to_json(), LIMIT).unwrap();
        }
        if kind == 2 {
            saved = Spreadsheet::import_xlsx(&saved.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
        assert_eq!(saved.display(0, 1, 3, LIMIT).unwrap(), "Ada");
        assert_eq!(saved.display(0, 1, 4, LIMIT).unwrap(), "6");
        assert_eq!(saved.display(0, 2, 4, LIMIT).unwrap(), "10");
        saved.edit(&[(0, 1, 1, "7")], LIMIT).unwrap();
        assert_eq!(saved.display(0, 1, 4, LIMIT).unwrap(), "14");
        saved.edit(&[(0, 1, 1, "3")], LIMIT).unwrap();
    }
}

#[test]
fn expression_arrays_preserve_types_errors_and_quoted_delimiters() {
    for (formula, expected) in [
        ("=SUM({A1:B2})", "10"),
        ("=SUM({A1:B2+1})", "14"),
        ("=SUM({TRUE()})", "0"),
        (r#"=SUM({"1"&"2"})"#, "0"),
        ("=ISREF({A1:B2})", "FALSE"),
        ("=ROWS({SEQUENCE(3,2)})", "3"),
        ("=COLUMNS({SEQUENCE(3,2)})", "2"),
        (
            r#"=TEXTJOIN("|",FALSE,{IF(TRUE,{"a,b";"c;d"},0)})"#,
            "a,b|c;d",
        ),
        (r#"=TEXTJOIN("|",FALSE,{{"e""f";"g"}})"#, "e\"f|g"),
        ("=IFERROR({1/0},42)", "42"),
        ("=ROWS({1/0})", "1"),
        ("=LET(CHOOSE,LAMBDA(x,99),SUM({A1:B2}))", "10"),
        (
            "=LET(CHOOSE,LAMBDA(x,x+1),_array_choose,3,SUM({CHOOSE(_array_choose)}))",
            "4",
        ),
        ("=LAMBDA(choose,SUM({choose}))(9)", "9"),
        ("=LET(result,A1:B2,SUM({result}))", "10"),
        ("=LET(HSTACK,LAMBDA(x,99),SUM({A1:B2}))", "10"),
        ("=SUM({{A1:B2}})", "10"),
        (r#"="{A1:B2}""#, "{A1:B2}"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "2"),
                (0, 1, 0, "3"),
                (0, 1, 1, "4"),
                (0, 0, 3, formula),
            ],
            LIMIT,
        )
        .unwrap();
        for saved in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(
                saved.display(0, 0, 3, LIMIT).unwrap(),
                expected,
                "{formula}"
            );
        }
        assert_eq!(book.input(0, 0, 3), formula);
    }
}

#[test]
fn reference_arrays_follow_sheet_axis_and_copy_edits() {
    let mut book = Spreadsheet::new();
    book.add_sheet("O'Brien").unwrap();
    book.edit(
        &[
            (1, 0, 0, "4"),
            (1, 1, 0, "9"),
            (0, 0, 2, "=SUM({'O''Brien'!$A$1:A2})"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "13");
    book.rename_sheet(1, "Data", LIMIT).unwrap();
    assert_eq!(book.input(0, 0, 2), "=SUM({Data!$A$1:A2})");
    book.edit_axis(1, false, 0, 1, LIMIT).unwrap();
    assert_eq!(book.input(0, 0, 2), "=SUM({Data!$A$2:A3})");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "13");
    let moved = book
        .relocate_cell(&book.cell(0, 0, 2).unwrap(), (0, 2), (1, 2), 0, LIMIT)
        .unwrap();
    assert_eq!(
        moved.formula_display.as_deref(),
        Some("SUM({Data!$A$2:A4})")
    );
}

#[test]
fn single_expression_arrays_work_in_names_and_calculated_columns() {
    use safe_bash_rust::commands::spreadsheet::NamedExpression;
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Cost"),
            (0, 0, 1, "Result"),
            (0, 1, 0, "3"),
            (0, 2, 0, "5"),
        ],
        LIMIT,
    )
    .unwrap();
    book.set_named_expression(
        None,
        NamedExpression {
            name: "Costs".into(),
            sheet: None,
            expression: "{Sheet1!$A$2:$A$3}".into(),
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 0, 4, "=SUM({Costs})")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "8");
    book.set_named_expression(
        Some(0),
        NamedExpression {
            name: "Prices".into(),
            sheet: None,
            expression: "{Sheet1!$A$2:$A$3}".into(),
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.input(0, 0, 4), "=SUM({Prices})");
    book.add_table(0, "CostsTable", [0, 0, 2, 1], LIMIT)
        .unwrap();
    book.set_calculated_column(0, 1, "SUM({[@Cost]})*2", false, LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "6");
    assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "10");
    book.edit(&[(0, 1, 0, "7")], LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(0, 0, 4, LIMIT).unwrap(), "12");
        assert_eq!(saved.display(0, 1, 1, LIMIT).unwrap(), "14");
    }
}

#[test]
fn constant_arrays_and_quoted_separators_keep_upstream_behavior() {
    // Univer f68e7a6d7be1033c8af691e64bf306b0fdd59679,
    // packages/engine-formula/src/engine/__tests__/parser.spec.ts,
    // "keeps quoted separators as data". Apache-2.0, LICENSE.Univer.
    for (formula, expected) in [
        (
            r#"=TEXTJOIN("|",FALSE,{"a,b","c;d";"e""f",""})"#,
            "a,b|c;d|e\"f|",
        ),
        (r#"=ROWS({"a;b","c,d"})"#, "1"),
        (r#"=COLUMNS({"a;b","c,d"})"#, "2"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected);
        assert!(
            !book
                .cell(0, 0, 0)
                .unwrap()
                .formula
                .as_ref()
                .unwrap()
                .contains("CHOOSE")
        );
    }
}

#[test]
fn imported_invalid_excel_array_is_not_reinterpreted_as_google_syntax() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "1"), (0, 1, 0, "2"), (0, 0, 2, "=3")], LIMIT)
        .unwrap();
    let mut cell = book.cell(0, 0, 2).unwrap().into_owned();
    cell.formula = Some("SUM({A1:A2})".into());
    cell.openformula = Some("msoxl:=SUM({A1:A2})".into());
    cell.formula_display = None;
    book.replace_cells(vec![(0, 0, 2, Some(cell))], LIMIT)
        .unwrap();
    let imported = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(imported.display(0, 0, 2, LIMIT).unwrap(), "Err:539");
}

#[test]
fn excessive_nesting_is_bounded_and_edits_remain_atomic() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "7")], LIMIT).unwrap();
    let before = book.to_json();
    let formula = format!("={}A2{}", "{".repeat(1000), "}".repeat(1000));
    assert!(book.edit(&[(0, 0, 0, &formula)], LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn expression_array_retains_query_number_formats() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            r#"={QUERY({1},"select 123.5 label 123.5 '' format 123.5 '$0.00'",0)}"#,
        )],
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(0, 0, 0, LIMIT).unwrap(), "$123.50");
    }
}
