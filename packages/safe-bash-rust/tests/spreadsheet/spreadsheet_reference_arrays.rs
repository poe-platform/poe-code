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

#[test]
fn reference_blocks_concatenate_horizontally_and_vertically() {
    // Equal-size range cases adapt IronCalc test_fn_hstack_vstack.rs,
    // f93662006b8fb1c401dc870bbda26c5d60ac6037, MIT (LICENSE.IronCalc).
    for (formula, expected) in [
        ("={A1:A2,B1:B2}", vec![vec!["1", "2"], vec!["3", "4"]]),
        ("={A1:B1;A2:B2}", vec![vec!["1", "2"], vec!["3", "4"]]),
        (
            "={{A1:A2,B1:B2};{A3:A4,B3:B4}}",
            vec![
                vec!["1", "2"],
                vec!["3", "4"],
                vec!["5", "6"],
                vec!["7", "8"],
            ],
        ),
        (
            "={A1:B2,{9;10};A3:A4,B3:B4,{11;12}}",
            vec![
                vec!["1", "2", "9"],
                vec!["3", "4", "10"],
                vec!["5", "6", "11"],
                vec!["7", "8", "12"],
            ],
        ),
        (
            "={A1:A2*2,B1:B2+10;-A3:A4,B3:B4/2}",
            vec![
                vec!["2", "12"],
                vec!["6", "14"],
                vec!["-5", "3"],
                vec!["-7", "4"],
            ],
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "2"),
                (0, 1, 0, "3"),
                (0, 1, 1, "4"),
                (0, 2, 0, "5"),
                (0, 2, 1, "6"),
                (0, 3, 0, "7"),
                (0, 3, 1, "8"),
                (0, 0, 4, formula),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.input(0, 0, 4), formula);
        for mut saved in [
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            for (r, row) in expected.iter().enumerate() {
                for (c, expected) in row.iter().enumerate() {
                    assert_eq!(
                        saved.display(0, r, 4 + c, LIMIT).unwrap(),
                        *expected,
                        "{formula} at {r},{c}"
                    );
                }
            }
            saved.edit(&[(0, 0, 0, "9")], LIMIT).unwrap();
            assert_eq!(
                saved.display(0, 0, 4, LIMIT).unwrap(),
                if formula.contains("*2") { "18" } else { "9" },
                "{formula}"
            );
        }
    }
}

#[test]
fn array_blocks_reject_incompatible_dimensions_without_padding() {
    for formula in [
        "={A1:A2,B1}",
        "={A1:B1;A2}",
        "={1,2;3}",
        "={{A1:A2,B1:B2};A3}",
        "={SEQUENCE(2),SEQUENCE(3)}",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 4, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 4, LIMIT).unwrap(),
            "#VALUE!",
            "{formula}"
        );
        let caught = format!("=IFERROR({},42)", &formula[1..]);
        book.edit(&[(0, 0, 4, &caught)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "42", "{formula}");
    }
}

#[test]
fn array_block_errors_stay_in_their_cells_and_types_stay_typed() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            "={NA(),1/0,TRUE(),\"a,b;c\";4,5,FALSE(),\"e\"\"f\"}",
        )],
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (r, row) in [
            ["#N/A", "#DIV/0!", "TRUE", "a,b;c"],
            ["4", "5", "FALSE", "e\"f"],
        ]
        .iter()
        .enumerate()
        {
            for (c, text) in row.iter().enumerate() {
                assert_eq!(saved.display(0, r, c, LIMIT).unwrap(), *text);
            }
        }
    }
    book.edit(
        &[
            (0, 4, 0, "=ROWS({NA(),1/0;2,3})"),
            (0, 5, 0, "=SUM({TRUE(),\"2\",4})"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 4, 0, LIMIT).unwrap(), "2");
    assert_eq!(book.display(0, 5, 0, LIMIT).unwrap(), "4");
}

#[test]
fn generated_shape_functions_do_not_capture_authored_locals() {
    for (formula, expected) in [
        ("=LET(ROWS,LAMBDA(x,99),SUM({{1;2},{3;4}})+ROWS(0))", "109"),
        (
            "=LET(COLUMNS,LAMBDA(x,99),SUM({{1,2};{3,4}})+COLUMNS(0))",
            "109",
        ),
        (
            "=LET(IF,LAMBDA(x,y,z,99),SUM({{1;2},{3;4}})+IF(1,2,3))",
            "109",
        ),
        (
            "=LET(CHOOSE,LAMBDA(x,99),SUM({{1,2};3,4})+CHOOSE(0))",
            "109",
        ),
        (
            "=LET(_array_left,9,_array_right,10,SUM({_array_left,_array_right}))",
            "19",
        ),
        ("=LET(CHOOſE,LAMBDA(x,99),SUM({1+1,3})+CHOOſE(0))", "104"),
        (
            "=LET(HSTACK,LAMBDA(x,y,99),SUM({{1;2},{3;4}})+HSTACK(0,0))",
            "109",
        ),
        (
            "=LET(VSTACK,LAMBDA(x,y,99),SUM({{1,2};{3,4}})+VSTACK(0,0))",
            "109",
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        assert_eq!(book.input(0, 0, 0), formula);
        let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            saved.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{formula}"
        );
    }
}

#[test]
fn wide_reference_arrays_do_not_exceed_function_argument_or_linear_depth_limits() {
    let mut book = Spreadsheet::new();
    let formula = format!("={{{}}}", vec!["A1"; 200].join(","));
    book.edit(&[(0, 0, 0, "7"), (0, 2, 0, &formula)], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 2, 199, LIMIT).unwrap(), "7");
    book.edit(&[(0, 0, 0, "9")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 199, LIMIT).unwrap(), "9");
}

#[test]
fn block_arrays_preserve_query_formats_without_formatting_unrelated_cells() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0,0,0,r#"={QUERY({1},"select 123.5 label 123.5 '' format 123.5 '$0.00'",0),QUERY({1},"select 0.25 label 0.25 '' format 0.25 '0%'",0);7,8}"#),
        (0,4,0,"=SUM(A1:B2)")],LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (r, row) in [["$123.50", "25%"], ["7", "8"]].iter().enumerate() {
            for (c, expected) in row.iter().enumerate() {
                assert_eq!(saved.display(0, r, c, LIMIT).unwrap(), *expected);
            }
        }
        assert_eq!(saved.display(0, 4, 0, LIMIT).unwrap(), "138.75");
    }
}

#[test]
fn block_array_display_references_follow_name_sheet_and_axis_changes() {
    use safe_bash_rust::commands::spreadsheet::NamedExpression;
    let definition = |name: &str| NamedExpression {
        name: name.into(),
        sheet: None,
        expression: "Sheet1!$A$1:$A$2".into(),
        openformula: None,
        position: (0, 0, 0),
        compiled: None,
    };
    let mut book = Spreadsheet::new();
    book.set_named_expression(None, definition("Prices"), LIMIT)
        .unwrap();
    let formula = "=LET(ROWS,LAMBDA(x,99),SUM({Prices,{9;10};Sheet1!A3:B3})+SUM(Prices)+ROWS(0))";
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "3"),
            (0, 2, 0, "5"),
            (0, 2, 1, "6"),
            (0, 0, 4, formula),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "137");
    book.set_named_expression(Some(0), definition("Costs"), LIMIT)
        .unwrap();
    assert_eq!(book.input(0, 0, 4), formula.replace("Prices", "Costs"));
    book.rename_sheet(0, "Data", LIMIT).unwrap();
    assert_eq!(
        book.input(0, 0, 4),
        formula
            .replace("Prices", "Costs")
            .replace("Sheet1!", "Data!")
    );
    book.edit_axis(0, false, 2, 1, LIMIT).unwrap();
    assert!(book.input(0, 0, 4).contains("Data!A4:B4"));
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "137");
    let moved = book
        .relocate_cell(&book.cell(0, 0, 4).unwrap(), (0, 4), (1, 4), 0, LIMIT)
        .unwrap();
    assert!(
        moved
            .formula_display
            .as_deref()
            .unwrap()
            .contains("Data!A5:B5")
    );
}

#[test]
fn combined_arrays_in_names_and_table_columns_recalculate_after_roundtrip() {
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
            expression: "{Sheet1!$A$2;Sheet1!$A$3}".into(),
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 0, 4, "=SUM({Costs,{1;2}})")], LIMIT)
        .unwrap();
    book.add_table(0, "CostsTable", [0, 0, 2, 1], LIMIT)
        .unwrap();
    book.set_calculated_column(0, 1, "SUM({[@Cost],2})", false, LIMIT)
        .unwrap();
    for mut saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(saved.display(0, 0, 4, LIMIT).unwrap(), "11");
        assert_eq!(saved.display(0, 1, 1, LIMIT).unwrap(), "5");
        saved.edit(&[(0, 1, 0, "7")], LIMIT).unwrap();
        assert_eq!(saved.display(0, 0, 4, LIMIT).unwrap(), "15");
        assert_eq!(saved.display(0, 1, 1, LIMIT).unwrap(), "9");
    }
}
