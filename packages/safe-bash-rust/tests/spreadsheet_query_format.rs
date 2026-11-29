//! QUERY's display formats must preserve typed values. Currency examples are
//! adapted from QueryEngineTest.testScalarFunctions / testFormatAndLabelOnPivotColumns
//! in google/google-visualization-java 5a303a08ab5409b75bd819eb05f893cfa0787c3d,
//! Apache-2.0 (src/commands/spreadsheet/LICENSE.GoogleVisualization).
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

fn source() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Name"),
            (0, 0, 1, "Salary"),
            (0, 0, 2, "Department"),
            (0, 1, 0, "John"),
            (0, 1, 1, "1000"),
            (0, 1, 2, "Eng"),
            (0, 2, 0, "Dave"),
            (0, 2, 1, "500"),
            (0, 2, 2, "Eng"),
            (0, 3, 0, "Ben"),
            (0, 3, 1, "400"),
            (0, 3, 2, "Sales"),
        ],
        LIMIT,
    )
    .unwrap();
    book
}

#[test]
fn query_currency_formats_keep_numbers_for_arithmetic_and_roundtrips() {
    let mut book = source();
    book.edit(
        &[
            (
                0,
                0,
                5,
                r#"=QUERY(A1:C4,"select upper(A),B format B '$0'",1)"#,
            ),
            (0, 5, 5, "=SUM(G2:G4)"),
            (0, 6, 5, "=ISNUMBER(G2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(0, 1, 5, LIMIT).unwrap(), "JOHN");
        assert_eq!(saved.display(0, 1, 6, LIMIT).unwrap(), "$1000");
        assert_eq!(saved.display(0, 2, 6, LIMIT).unwrap(), "$500");
        assert_eq!(saved.display(0, 3, 6, LIMIT).unwrap(), "$400");
        assert!(matches!(
            saved.cell(0, 5, 5).unwrap().value,
            Some(safe_bash_rust::commands::spreadsheet::Value::Number(1900.))
        ));
        assert_eq!(saved.display(0, 6, 5, LIMIT).unwrap(), "TRUE");
    }
}

#[test]
fn query_formats_follow_selected_results_without_leaking_to_other_branches() {
    let mut book = source();
    for formula in [
        r#"=IF(TRUE,QUERY(A1:C4,"select B format B '#,##0.00'",1),0)"#,
        r#"=LET(result,QUERY(A1:C4,"select B format B '#,##0.00'",1),result)"#,
    ] {
        book.edit(&[(0, 0, 5, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "1,000.00");
    }
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=IF(FALSE,QUERY(A1:C4,"select B format B '$0'",1),{9;8})"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "9");
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "8");
    book.edit(
        &[(0, 0, 5, r#"=SUM(QUERY(A1:C4,"select B format B '$0'",1))"#)],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "1900");
}

#[test]
fn query_pivot_aggregate_formats_apply_to_each_generated_column() {
    let mut book = source();
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A1:C4,"select sum(B) pivot C format sum(B) '$0'",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "Eng");
    assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "Sales");
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "$1500");
    assert_eq!(book.display(0, 1, 6, LIMIT).unwrap(), "$400");
}

#[test]
fn google_original_specific_pattern_formatting_in_us_locale() {
    // ValueFormatterTest.testSpecificPatternFormattingInUSLocale: exact values
    // and patterns, with zero-based Java months converted to calendar months.
    let mut book = Spreadsheet::new();
    for (value, pattern, expected) in [
        ("true", "yep:na", "yep"),
        ("false", "yep:na", "na"),
        ("-12000.23", "#,##0.000", "-12,000.230"),
        ("'this is another test'", "", "this is another test"),
        ("date '1988-12-24'", "MM | dd | yy", "12 | 24 | 88"),
        ("timeofday '02:24:06'", "HH-mm", "02-24"),
        (
            "datetime '1597-10-29 01:02:33.142'",
            "dd_MM_yy HH:mm",
            "29_10_97 01:02",
        ),
    ] {
        let text = format!("select {value} label {value} '' format {value} \"{pattern}\"");
        let formula = format!(r#"=QUERY({{1}},"{}",0)"#, text.replace('"', "\"\""));
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{value}: {pattern}"
        );
    }
}

#[test]
fn query_format_changes_clear_stale_spill_metadata() {
    let mut book = source();
    book.edit(
        &[(0, 0, 5, r#"=QUERY(A1:C4,"select B format B '$0'",1)"#)],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "$1000");
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A1:C4,"select B format B '$0' options no_format",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "1000");
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A1:C4,"select B limit 1 format B '0.00'",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "1000.00");
    assert_eq!(book.display(0, 2, 5, LIMIT).unwrap(), "");
    book.edit(&[(0, 0, 5, "=7")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "7");
}

#[test]
fn query_temporal_types_survive_nested_queries_and_cell_references() {
    let mut book = Spreadsheet::new();
    let inner = r#"QUERY({1},"select date '1597-10-29' label date '1597-10-29' '' format date '1597-10-29' 'yyyy-MM-dd'",0)"#;
    let formula = format!(r#"=QUERY({inner},"select year(Col1) label year(Col1) ''",0)"#);
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1597");
    let formula = format!("={inner}");
    book.edit(
        &[
            (0, 0, 0, &formula),
            (0, 0, 2, r#"=QUERY(A1,"select year(A) label year(A) ''",0)"#),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1597-10-29");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "1597");
    book.edit(
        &[(
            0,
            0,
            0,
            r#"=QUERY({1},"select date '1988-12-24' label date '1988-12-24' ''",0)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "1988-12-24");
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "1988");
}

#[test]
fn query_no_values_returns_display_text_and_no_format_keeps_numbers() {
    // Query Language Reference, Options: no_values removes underlying values;
    // no_format removes formatted values. Neither changes column labels.
    let mut book = source();
    book.edit(
        &[
            (
                0,
                0,
                5,
                r#"=QUERY(A1:C4,"select B format B '$0' options no_values",1)"#,
            ),
            (0, 5, 5, "=ISNUMBER(F2)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "Salary");
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "$1000");
    assert_eq!(book.display(0, 5, 5, LIMIT).unwrap(), "FALSE");
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A1:C4,"select B format B '$0' options no_format",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "1000");
    assert_eq!(book.display(0, 5, 5, LIMIT).unwrap(), "TRUE");
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A1:C4,"select B options no_values no_format",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "Salary");
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "");
    assert_eq!(book.display(0, 5, 5, LIMIT).unwrap(), "FALSE");
}

#[test]
fn query_wildcard_and_implicit_selections_keep_labels_and_formats() {
    let mut book = source();
    for (input, query) in [
        ("A1:C4", "select * label A 'Person' format B '$0'"),
        ("A1:C4", "label A 'Person' format B '$0'"),
        (
            r#"{"Name","Salary","Department";"John",1000,"Eng";"Dave",500,"Eng";"Ben",400,"Sales"}"#,
            "select * label Col1 'Person' format Col2 '$0'",
        ),
    ] {
        let formula = format!(r#"=QUERY({input},"{query}",1)"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "Person", "{formula}");
        assert_eq!(book.display(0, 1, 6, LIMIT).unwrap(), "$1000", "{formula}");
    }
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(B1:C4,"select * label C 'Team' format B '$0'",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "Team");
    assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), "$1000");
}

#[test]
fn query_formats_follow_array_permutations_and_slices() {
    let mut book = source();
    let query = r#"QUERY(B2:B4,"select B label B '' format B '$0'",0)"#;
    for (expression, expected) in [
        (
            format!("SORT({query})"),
            vec![(0, 0, "$400"), (1, 0, "$500"), (2, 0, "$1000")],
        ),
        (
            format!("SORTBY({query},{{2;3;1}})"),
            vec![(0, 0, "$400"), (1, 0, "$1000"), (2, 0, "$500")],
        ),
        (
            format!("FILTER({query},{{TRUE;FALSE;TRUE}})"),
            vec![(0, 0, "$1000"), (1, 0, "$400")],
        ),
        (
            format!("TRANSPOSE({query})"),
            vec![(0, 0, "$1000"), (0, 1, "$500"), (0, 2, "$400")],
        ),
        (format!("INDEX({query},2)"), vec![(0, 0, "$500")]),
    ] {
        book.edit(&[(0, 0, 5, &format!("={expression}"))], LIMIT)
            .unwrap();
        for (row, column, text) in expected {
            assert_eq!(
                book.display(0, row, 5 + column, LIMIT).unwrap(),
                text,
                "{expression}"
            );
        }
    }
}

#[test]
fn query_calculated_date_types_are_available_to_read_only_reference_resolution() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            r#"=QUERY({1},"select date '1597-10-29' label date '1597-10-29' ''",0)"#,
        )],
        LIMIT,
    )
    .unwrap();
    let result = book
        .resolve_ranges(
            &[(
                r#"IF(INDEX(QUERY(A1,"select year(A) label year(A) ''",0),1)=1597,B1,C1)"#,
                (0, 1, 0),
            )],
            LIMIT,
        )
        .unwrap();
    assert_eq!(result, vec![(0, [0, 1, 0, 1])]);
}

#[test]
fn query_derived_styles_do_not_become_authored_source_styles_after_xlsx_import() {
    let mut book = source();
    book.edit(
        &[
            (0, 0, 5, r#"=QUERY(A1:C4,"select B format B '$#,##0'",1)"#),
            (0, 5, 5, "=SUM(F2:F4)"),
            (0, 6, 5, "=F2+1"),
            (0, 7, 5, "=AVERAGE(F2:F4)"),
            (0, 8, 5, "=INDEX(F2:F4,2)+1"),
        ],
        LIMIT,
    )
    .unwrap();
    let displays: Vec<_> = (5..=8)
        .map(|r| book.display(0, r, 5, LIMIT).unwrap())
        .collect();
    assert_eq!(displays[0], "1900");
    assert_eq!(displays[1], "1001");
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for (r, expected) in (5..=8).zip(displays) {
        assert_eq!(
            saved.display(0, r, 5, LIMIT).unwrap(),
            expected,
            "F{}",
            r + 1
        );
    }
}

#[test]
fn query_formats_follow_array_shapes() {
    let query =
        r#"QUERY(B2:B4,"select B,B/1000 label B '',B/1000 '' format B '$0',B/1000 '0%'",0)"#;
    for (formula, expected) in [
        (
            format!("TAKE({query},2,-1)"),
            vec![vec!["100%"], vec!["50%"]],
        ),
        (
            format!("DROP({query},-1,1)"),
            vec![vec!["100%"], vec!["50%"]],
        ),
        (
            format!("CHOOSECOLS({query},2,1,2)"),
            vec![
                vec!["100%", "$1000", "100%"],
                vec!["50%", "$500", "50%"],
                vec!["40%", "$400", "40%"],
            ],
        ),
        (
            format!("CHOOSEROWS({query},-1,1,-1)"),
            vec![
                vec!["$400", "40%"],
                vec!["$1000", "100%"],
                vec!["$400", "40%"],
            ],
        ),
        (
            format!("HSTACK(9,{query})"),
            vec![
                vec!["9", "$1000", "100%"],
                vec!["#N/A", "$500", "50%"],
                vec!["#N/A", "$400", "40%"],
            ],
        ),
        (
            format!("VSTACK({{9,8}},{query})"),
            vec![
                vec!["9", "8"],
                vec!["$1000", "100%"],
                vec!["$500", "50%"],
                vec!["$400", "40%"],
            ],
        ),
        (
            format!("TOCOL({query})"),
            vec![
                vec!["$1000"],
                vec!["100%"],
                vec!["$500"],
                vec!["50%"],
                vec!["$400"],
                vec!["40%"],
            ],
        ),
        (
            format!("TOROW({query},0,TRUE)"),
            vec![vec!["$1000", "$500", "$400", "100%", "50%", "40%"]],
        ),
        (
            format!("TOROW(HSTACK(9,{query}),2)"),
            vec![vec!["9", "$1000", "100%", "$500", "50%", "$400", "40%"]],
        ),
    ] {
        let mut book = source();
        book.edit(&[(0, 0, 5, &format!("={formula}"))], LIMIT)
            .unwrap();
        for saved in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            for (row, values) in expected.iter().enumerate() {
                for (column, expected) in values.iter().enumerate() {
                    assert_eq!(
                        saved.display(0, row, 5 + column, LIMIT).unwrap(),
                        *expected,
                        "{formula}: row {row}, column {column}"
                    );
                    if expected.starts_with('$') || expected.ends_with('%') {
                        assert!(
                            matches!(
                                saved.cell(0, row, 5 + column).unwrap().value,
                                Some(safe_bash_rust::commands::spreadsheet::Value::Number(_))
                            ),
                            "{formula}: formatted numbers must remain numeric"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn choose_array_selectors_preserve_each_selected_number_format() {
    for (formula, expected) in [
        (
            r#"=CHOOSE({1},QUERY({1},"select 123.5 label 123.5 '' format 123.5 '$0.00'",0))"#,
            vec![vec!["$123.50"]],
        ),
        (
            r#"=CHOOSE({1,2;2,1},QUERY({1},"select 123.5 label 123.5 '' format 123.5 '$0.00'",0),QUERY({1},"select 0.25 label 0.25 '' format 0.25 '0%'",0))"#,
            vec![vec!["$123.50", "25%"], vec!["25%", "$123.50"]],
        ),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for saved in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            for (r, row) in expected.iter().enumerate() {
                for (c, text) in row.iter().enumerate() {
                    assert_eq!(saved.display(0, r, c, LIMIT).unwrap(), *text);
                    assert!(matches!(
                        saved.cell(0, r, c).unwrap().value,
                        Some(safe_bash_rust::commands::spreadsheet::Value::Number(_))
                    ));
                }
            }
        }
    }
}
