// Cases ported from Univer array/{flatten,array-constrain}/__tests__/index.spec.ts,
// 4767b3b309467c283bbd52b725536ca73861e0fc. Copyright 2023-present DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Additional editor, persistence and resource regressions below.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

fn typed_value(book: &Spreadsheet, row: usize, column: usize) -> (&'static str, String) {
    use super::model::Value;
    match book.cell(0, row, column).and_then(|c| c.value.clone()) {
        None => ("missing", String::new()),
        Some(Value::Empty) => ("empty", String::new()),
        Some(Value::Image(image)) => ("image", image.source.clone()),
        Some(Value::Text(s)) => ("text", s),
        Some(Value::Error(s)) => ("error", s),
        Some(Value::Number(n)) => ("number", n.to_string()),
        Some(Value::Bool(b)) => ("bool", b.to_string()),
    }
}

fn standard_excel(bytes: &[u8]) -> Spreadsheet {
    let mut archive = crate::commands::structured::read_office_archive(bytes);
    for bytes in archive.values_mut() {
        if let Ok(text) = std::str::from_utf8(bytes) {
            *bytes = text
                .replace("ssc:openformula=", "ssc:ignored=")
                .into_bytes();
        }
    }
    let entries: Vec<_> = archive
        .iter()
        .map(|(n, b)| (n.as_str(), b.as_slice()))
        .collect();
    Spreadsheet::import_xlsx(&office_package_rust::write_zip_stored(&entries), LIMIT).unwrap()
}

fn excel_formulas(sheet: &str) -> Vec<String> {
    let parsed = crate::commands::structured::xml::parse(sheet, None, None).unwrap();
    super::xml_elements(&parsed.nodes, "f")
        .into_iter()
        .map(super::xml_text)
        .collect()
}

#[test]
fn sheets_flatten_excel_expression_keeps_scalar_errors_and_blank_positions() {
    for args in [
        vec!["A1:C2"],
        vec!["A1:C2", "7", "TRUE", "\"tail\""],
        vec!["1", "NA()", "3"],
        vec!["{1,2;3,4}", "#DIV/0!", "{TRUE;FALSE}"],
        vec!["\"\"", "A99", "\"a,b\""],
        vec!["ABS(A1:A2)", "3"],
        vec!["SUM(A1:A2*2)", "3"],
        vec!["LET(_flatten_value,7,_flatten_value)", "3"],
        vec!["FLATTEN(1,{2,3})", "4"],
        vec!["", "1", ""],
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "TRUE"),
                (0, 1, 0, "'"),
                (0, 1, 1, "=NA()"),
            ],
            LIMIT,
        )
        .unwrap();
        // Evaluate each argument in its original context before IF creates an
        // array, retaining scalar errors as cells in the flattened result.
        let excel = format!(
            "=VSTACK({})",
            args.iter()
                .map(|arg| format!(
                    "LET(_flatten_value,{arg},TOCOL(IF({{TRUE}},_flatten_value),0,FALSE))"
                ))
                .collect::<Vec<_>>()
                .join(",")
        );
        let args = args.join(",");
        book.edit(
            &[
                (0, 0, 4, &format!("=FLATTEN({args})")),
                (0, 0, 6, excel.as_str()),
            ],
            LIMIT,
        )
        .unwrap();
        let reopened = standard_excel(&book.export_xlsx(LIMIT).unwrap());
        for row in 0..12 {
            assert_eq!(
                typed_value(&book, row, 4),
                typed_value(&book, row, 6),
                "{args}: {row}"
            );
            assert_eq!(
                typed_value(&book, row, 4),
                typed_value(&reopened, row, 4),
                "reopened {args}: {row}"
            );
        }
    }
}

#[test]
fn sheets_flatten_export_uses_excel_functions_without_changing_authored_json() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=FLATTEN({1,2;3,4},NA(),TRUE,\"\")")], LIMIT)
        .unwrap();
    let json = book.to_json();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&bytes);
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    assert!(
        excel_formulas(sheet)
            .iter()
            .all(|f| !f.contains("FLATTEN(")),
        "{sheet}"
    );
    assert!(sheet.contains("_xlfn.TOCOL("), "{sheet}");
    assert_eq!(book.to_json(), json);
    let reopened = standard_excel(&bytes);
    for row in 0..8 {
        assert_eq!(
            typed_value(&book, row, 0),
            typed_value(&reopened, row, 0),
            "{row}"
        );
    }
}

#[test]
fn sheets_flatten_export_respects_scopes_literals_and_invalid_input() {
    use super::formulas::xlsx_variables;
    for source in [
        "\"FLATTEN(1,2)\"",
        "FLATTEN()",
        "FLATTEN(1",
        "FLATTEN(1) trailing",
        "FLATTEN(1,)",
    ] {
        let output = xlsx_variables(false, source, None, &mut { LIMIT }).unwrap();
        if source == "FLATTEN(1,)" {
            assert!(output.contains("_xlfn.VSTACK("));
        } else {
            assert_eq!(output, source);
        }
    }
    for formula in [
        "=LET(FLATTEN,LAMBDA(x,x+1),FLATTEN(2))",
        "=LET(_flatten_value,8,FLATTEN(_flatten_value,9))",
        "=LET(values,{1,2;3,4},FLATTEN(@values,values))",
        "=LAMBDA(items,FLATTEN(items,7))({1,2})",
        "=FLATTEN(1.2345678901234567,\"FLATTEN(2)\")",
        "=FLATTEN(FLATTEN(1,2),@{3,4})",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let reopened = standard_excel(&bytes);
        for row in 0..10 {
            assert_eq!(
                typed_value(&book, row, 0),
                typed_value(&reopened, row, 0),
                "{formula}: {row}"
            );
        }
        if formula.contains("LAMBDA(x,x+1)") {
            let archive = crate::commands::structured::read_office_archive(&bytes);
            let xml = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
            assert!(!xml.contains("VSTACK("), "{xml}");
            assert!(xml.contains("_xlpm.FLATTEN(2)"), "{xml}");
        }
    }
    assert!(xlsx_variables(false, "FLATTEN(1,2)", None, &mut 1).is_none());
}

#[test]
fn sheets_arrays_export_covers_names_tables_conditions_and_validation() {
    for constrain in [false, true] {
        use super::model::NamedExpression;
        let mut book = Spreadsheet::new();
        book.options.names.push(NamedExpression {
            name: "FlatItems".into(),
            expression: if constrain {
                "ARRAY_CONSTRAIN(Sheet1!$A$1:$B$2,2,2)"
            } else {
                "FLATTEN(Sheet1!$A$1:$B$2)"
            }
            .into(),
            sheet: None,
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        });
        book.edit(
            &[
                (0, 0, 0, "2"),
                (0, 0, 1, "3"),
                (0, 1, 0, "4"),
                (0, 1, 1, "5"),
                (0, 0, 4, "=SUM(FlatItems)"),
                (0, 4, 0, "Units"),
                (0, 4, 1, "Total"),
                (0, 5, 0, "7"),
            ],
            LIMIT,
        )
        .unwrap();
        book.add_table(0, "Orders", [4, 0, 5, 1], LIMIT).unwrap();
        book.set_calculated_column(
            0,
            1,
            if constrain {
                "SUM(ARRAY_CONSTRAIN([@Units],1,1),2)"
            } else {
                "SUM(FLATTEN([@Units],2))"
            },
            false,
            LIMIT,
        )
        .unwrap();
        book.set_conditional_formats(
            vec![super::ConditionalFormat {
                sheet: 0,
                ranges: vec![[0, 0, 1, 1]],
                priority: 1,
                stop_if_true: false,
                rule: super::ConditionalRule::Formula(
                    if constrain {
                        "SUM(ARRAY_CONSTRAIN(A1:B2,2,2))>10"
                    } else {
                        "SUM(FLATTEN(A1:B2))>10"
                    }
                    .into(),
                ),
                style: Default::default(),
                format: None,
            }],
            LIMIT,
        )
        .unwrap();
        book.sheets[0]
            .validations
            .push(super::validation::DataValidation {
                ranges: vec![[0, 6, 0, 6]],
                kind: "whole".into(),
                operator: "between".into(),
                allow_blank: true,
                show_error: true,
                show_input: false,
                show_dropdown: false,
                error_style: "stop".into(),
                ime_mode: "noControl".into(),
                error_title: None,
                error: None,
                prompt_title: None,
                prompt: None,
                formula: Some(
                    if constrain {
                        "SUM(ARRAY_CONSTRAIN(A1:B2,2,2))"
                    } else {
                        "SUM(FLATTEN(A1:B2))"
                    }
                    .into(),
                ),
                formula2: Some(
                    if constrain {
                        "SUM(ARRAY_CONSTRAIN(A1:B2,2,2),100)"
                    } else {
                        "SUM(FLATTEN(A1:B2,100))"
                    }
                    .into(),
                ),
            });
        assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "14");
        assert_eq!(book.display(0, 5, 1, LIMIT).unwrap(), "9");
        let json = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let archive = crate::commands::structured::read_office_archive(&bytes);
        for (path, tags) in [
            ("xl/workbook.xml", vec!["definedName"]),
            (
                "xl/worksheets/sheet1.xml",
                vec!["formula", "formula1", "formula2"],
            ),
            ("xl/tables/table1.xml", vec!["calculatedColumnFormula"]),
        ] {
            let text = std::str::from_utf8(&archive[path]).unwrap();
            let parsed = crate::commands::structured::xml::parse(text, None, None).unwrap();
            for tag in tags {
                let formulas = super::xml_elements(&parsed.nodes, tag);
                assert!(!formulas.is_empty(), "{path}: {tag}");
                for formula in formulas {
                    let text = super::xml_text(formula);
                    assert!(
                        text.contains(if constrain {
                            "_xlfn.TAKE("
                        } else {
                            "_xlfn.TOCOL("
                        }),
                        "{path}: {text}"
                    );
                    assert!(!text.contains("ARRAY_CONSTRAIN("), "{path}: {text}");
                    assert!(!text.contains("FLATTEN("), "{path}: {text}");
                }
            }
        }
        assert_eq!(book.to_json(), json);
        let mut reopened = standard_excel(&bytes);
        assert_eq!(reopened.display(0, 0, 4, LIMIT).unwrap(), "14");
        assert_eq!(reopened.display(0, 5, 1, LIMIT).unwrap(), "9");
        reopened
            .edit(&[(0, 0, 0, "12"), (0, 5, 0, "17")], LIMIT)
            .unwrap();
        assert_eq!(reopened.display(0, 0, 4, LIMIT).unwrap(), "24");
        assert_eq!(reopened.display(0, 5, 1, LIMIT).unwrap(), "19");
    }
}

#[test]
fn sheets_flatten_export_rejects_expansion_beyond_excel_formula_length() {
    let formula = format!("=FLATTEN({})", vec!["1"; 100].join(","));
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    assert_eq!(book.display(0, 99, 0, LIMIT).unwrap(), "1");
    let json = book.to_json();
    assert!(book.export_xlsx(LIMIT).is_err());
    assert_eq!(book.to_json(), json);
}

#[test]
fn sheets_arrays_keep_text_boolean_and_empty_cells() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "'100"),
            (0, 0, 1, "FALSE"),
            (0, 1, 1, "'"),
            (0, 0, 3, "=FLATTEN(A1:B2)"),
            (0, 0, 5, "=ISTEXT(D1)"),
            (0, 1, 5, "=ISLOGICAL(D2)"),
            (0, 2, 5, "=ISNUMBER(D3)"),
            (0, 3, 5, "=ISTEXT(D4)"),
            (0, 5, 3, "=ARRAY_CONSTRAIN(A1:B2,2,2)"),
            (0, 5, 5, "=ISTEXT(D6)"),
            (0, 6, 5, "=ISLOGICAL(E6)"),
        ],
        LIMIT,
    )
    .unwrap();
    for r in [0, 1, 2, 3, 5, 6] {
        assert_eq!(book.display(0, r, 5, LIMIT).unwrap(), "TRUE", "row {r}");
    }
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "0");
    assert_eq!(book.display(0, 3, 3, LIMIT).unwrap(), "");
}

#[test]
fn sheets_arrays_import_without_private_metadata() {
    let input=crate::commands::structured::write_zip_stored(&[
        ("xl/workbook.xml",br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels",br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
        ("xl/worksheets/sheet1.xml",br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>FLATTEN({1,2;3,4},5)</f></c><c r="D1"><f>ARRAY_CONSTRAIN({1,2;3,4},2,1)</f></c></row></sheetData></worksheet>"#),
    ]);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert_eq!(book.display(0, 4, 0, LIMIT).unwrap(), "5");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "3");
    assert_eq!(book.input(0, 0, 0), "=FLATTEN({1,2;3,4},5)");
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&bytes);
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    // An unchanged import retains its original package verbatim.
    assert!(sheet.contains("FLATTEN({1,2;3,4},5)"));
    book.edit(&[(0, 10, 0, "edited")], LIMIT).unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&bytes);
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    assert!(
        excel_formulas(sheet)
            .iter()
            .all(|f| !f.contains("FLATTEN(")),
        "{sheet}"
    );
    assert!(sheet.contains("_xlfn.TOCOL("));
    assert!(sheet.contains("ARRAY_CONSTRAIN({1,2;3,4},2,1)"));
}

#[test]
fn sheets_arrays_univer_flatten_keeps_argument_and_row_order() {
    for (formula, expected) in [
        ("=FLATTEN({1,2,3},4)", vec!["1", "2", "3", "4"]),
        (
            "=FLATTEN(A1:D2,\"test\")",
            vec![
                "1", "TRUE", "FALSE", "0", "0", "100", "-3", "#NAME?", "test",
            ],
        ),
        ("=FLATTEN(1,#N/A,3)", vec!["1", "#N/A", "3"]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "TRUE"),
                (0, 0, 2, "FALSE"),
                (0, 1, 0, "0"),
                (0, 1, 1, "100"),
                (0, 1, 2, "-3"),
                (0, 1, 3, "#NAME?"),
                (0, 0, 5, formula),
            ],
            LIMIT,
        )
        .unwrap();
        for (r, expected) in expected.iter().enumerate() {
            assert_eq!(
                book.display(0, r, 5, LIMIT).unwrap(),
                *expected,
                "{formula}: {r}"
            );
        }
        assert_eq!(book.display(0, expected.len(), 5, LIMIT).unwrap(), "");
    }
}

#[test]
fn sheets_arrays_univer_constrain_dimensions_and_coercion() {
    for (source, rows, cols, expected) in [
        (
            "{1,2,3;4,5,6;7,8,9}",
            "2",
            "2",
            vec![vec!["1", "2"], vec!["4", "5"]],
        ),
        ("#NAME?", "2", "2", vec![vec!["#NAME?"]]),
        ("{1}", "2", "2", vec![vec!["1"]]),
        ("{1,2,3;4,5,6;7,8,9}", "", "2", vec![vec!["#REF!"]]),
        ("{1,2,3;4,5,6;7,8,9}", "-2", "2", vec![vec!["#NUM!"]]),
        ("{1,2,3;4,5,6;7,8,9}", "TRUE", "2", vec![vec!["1", "2"]]),
        (
            "{1,2,3;4,5,6;7,8,9}",
            "\"test\"",
            "2",
            vec![vec!["#VALUE!"]],
        ),
        ("{1,2,3;4,5,6;7,8,9}", "#NAME?", "2", vec![vec!["#NAME?"]]),
        (
            "{1,2,3;4,5,6;7,8,9}",
            "222",
            "2",
            vec![vec!["1", "2"], vec!["4", "5"], vec!["7", "8"]],
        ),
        ("{1,2;3,4}", "\"2.9\"", "1.9", vec![vec!["1"], vec!["3"]]),
        ("{1,2;3,4}", "-0.1", "1", vec![vec!["#NUM!"]]),
        ("{1,2;3,4}", "1", "0", vec![vec!["#REF!"]]),
        ("{1,2;3,4}", "0", "-1", vec![vec!["#NUM!"]]),
    ] {
        let formula = format!("=ARRAY_CONSTRAIN({source},{rows},{cols})");
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        for (r, row) in expected.iter().enumerate() {
            for (c, want) in row.iter().enumerate() {
                assert_eq!(
                    book.display(0, r, c, LIMIT).unwrap(),
                    *want,
                    "{formula}: {r},{c}"
                );
            }
        }
        assert_eq!(
            book.display(0, expected.len(), 0, LIMIT).unwrap(),
            "",
            "{formula}"
        );
        assert_eq!(
            book.display(0, 0, expected[0].len(), LIMIT).unwrap(),
            "",
            "{formula}"
        );
    }
}

// ARRAY_CONSTRAIN uses Univer's checkVariantsErrorIsArray followed by
// checkVariantsErrorIsStringToNumber (same revision/license as the cases above).
// Exercise the helper behavior through formula ASTs and actual references.
#[test]
fn sheets_constrain_validates_dimension_shapes_before_numeric_conversion() {
    for (rows, cols, want) in [
        ("{1;2}", "1", "#VALUE!"),
        ("1", "{1,2}", "#VALUE!"),
        ("{#N/A,2}", "1", "#VALUE!"),
        ("A1:A2", "1", "#VALUE!"),
        ("1", "A1:B1", "#VALUE!"),
        ("\"bad\"", "NA()", "#N/A"),
        ("\"bad\"", "{1;2}", "#VALUE!"),
        ("NA()", "{1;2}", "#N/A"),
        ("-1", "NA()", "#N/A"),
        ("0", "-1", "#NUM!"),
        ("{1}", "{1}", "7"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 1, 0, "2"),
                (0, 0, 1, "2"),
                (
                    0,
                    0,
                    4,
                    &format!("=ARRAY_CONSTRAIN({{7,8;9,10}},{rows},{cols})"),
                ),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(
            book.display(0, 0, 4, LIMIT).unwrap(),
            want,
            "{rows}, {cols}"
        );
        assert_eq!(
            book.display(0, 1, 4, LIMIT).unwrap(),
            "",
            "no spill: {rows}, {cols}"
        );
    }
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=ARRAY_CONSTRAIN(#REF!,{1;2},0)")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#REF!");
}

// Formatted text and accounting cases also exercise the conversion behavior
// in Univer engine/value-object/__tests__/primitive-object.spec.ts.
#[test]
fn sheets_constrain_coerces_formatted_dimension_text() {
    for (rows, cols, expected) in [
        ("\"$2\"", "1", vec!["1", "3"]),
        ("\"1,000\"", "1", vec!["1", "3"]),
        ("\"(5)\"", "1", vec!["#NUM!"]),
        ("\"(+5)\"", "1", vec!["#VALUE!"]),
        ("\"(1,00)\"", "1", vec!["#VALUE!"]),
        ("\"TRUE\"", "1", vec!["#VALUE!"]),
        ("\"\"", "1", vec!["#VALUE!"]),
        ("\"  \"", "1", vec!["#VALUE!"]),
        ("\"150%\"", "1", vec!["1"]),
    ] {
        let mut book = Spreadsheet::new();
        let formula = format!("=ARRAY_CONSTRAIN({{1,2;3,4}},{rows},{cols})");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let excel = standard_excel(&book.export_xlsx(LIMIT).unwrap());
        for reopened in [&book, &json, &excel] {
            for (r, want) in expected.iter().enumerate() {
                assert_eq!(
                    reopened.display(0, r, 0, LIMIT).unwrap(),
                    *want,
                    "{formula}"
                );
            }
            assert_eq!(
                reopened.display(0, expected.len(), 0, LIMIT).unwrap(),
                "",
                "{formula}"
            );
        }
    }
}

#[test]
fn sheets_constrain_keeps_singleton_query_formats() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Amount"),
            (0, 1, 0, "7"),
            (
                0,
                0,
                3,
                r#"=ARRAY_CONSTRAIN(DROP(QUERY(A1:A2,"select A format A '0.00'",1),1),1,1)"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "7.00");
}

#[test]
fn sheets_constrain_keeps_date_epochs_and_bounds_dimension_reads() {
    for (date1904, expected) in [(false, "1"), (true, "#REF!")] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        book.edit(
            &[(0, 0, 0, "=ARRAY_CONSTRAIN({1;2},\"1904-1-1\",1)")],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected);
        assert_eq!(
            standard_excel(&book.export_xlsx(LIMIT).unwrap())
                .display(0, 0, 0, LIMIT)
                .unwrap(),
            expected
        );
    }
    for formula in [
        "=ARRAY_CONSTRAIN({1;2},A:XFD,1)",
        "=ARRAYFORMULA(ARRAY_CONSTRAIN({1;2},{1;2},1))",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], 100_000).unwrap();
        assert_eq!(
            book.display(0, 0, 0, 100_000).unwrap(),
            "#VALUE!",
            "{formula}"
        );
    }
}

#[test]
fn sheets_arrays_recalculate_spills_and_roundtrip() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=FLATTEN(D1:E2,\"end\")"),
            (0, 0, 3, "=SEQUENCE(2,2)"),
            (0, 0, 7, "=ARRAY_CONSTRAIN(A1#,3,1)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        standard_excel(&book.export_xlsx(LIMIT).unwrap()),
    ] {
        assert_eq!(restored.display(0, 3, 0, LIMIT).unwrap(), "4");
        assert_eq!(restored.display(0, 4, 0, LIMIT).unwrap(), "end");
        assert_eq!(restored.display(0, 2, 7, LIMIT).unwrap(), "3");
        restored
            .edit(&[(0, 0, 3, "=SEQUENCE(2,2,5)")], LIMIT)
            .unwrap();
        assert_eq!(restored.display(0, 3, 0, LIMIT).unwrap(), "8");
        assert_eq!(restored.display(0, 2, 7, LIMIT).unwrap(), "7");
    }
    book.edit(&[(0, 3, 0, "blocked")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "blocked");
    book.edit(&[(0, 3, 0, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "4");
}

#[test]
fn sheets_arrays_bound_allocations_and_leave_failed_edits_unchanged() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "7"),
            (0, 1, 0, "8"),
            (0, 0, 3, "=ARRAY_CONSTRAIN(A:XFD,2,1)"),
        ],
        100_000,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "8");
    let before = book.to_json();
    for formula in ["=FLATTEN(A:C)", "=ARRAY_CONSTRAIN(A:C,1E300,1E300)"] {
        assert!(
            book.edit(&[(0, 0, 3, formula)], 20_000).is_err(),
            "{formula}"
        );
        assert_eq!(book.to_json(), before);
    }
    for formula in [
        "=FLATTEN()",
        "=ARRAY_CONSTRAIN({1,2},1)",
        "=ARRAY_CONSTRAIN({1,2},1,1,1)",
    ] {
        book.edit(&[(0, 0, 3, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 3, LIMIT).unwrap(),
            "#ERROR!",
            "{formula}"
        );
    }
}

// Preserve Univer's scalar-versus-array assertion, exposed through TYPE.
#[test]
fn sheets_constrain_singletons_are_scalars_in_nested_expressions() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "7"), (0, 1, 0, "8")], LIMIT).unwrap();
    for (source, rows, columns, expected) in [
        ("{7}", 2, 2, "1"),
        ("{TRUE}", 1, 1, "4"),
        ("{\"word\"}", 1, 1, "2"),
        ("{#N/A}", 1, 1, "16"),
        ("{7,8;9,10}", 1, 1, "1"),
        ("A1:A2", 1, 1, "1"),
        ("A1", 2, 2, "1"),
        ("{7,8}", 1, 2, "64"),
    ] {
        let formula = format!("=TYPE(ARRAY_CONSTRAIN({source},{rows},{columns}))");
        book.edit(&[(0, 0, 3, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sheets_constrain_scalar_formats_survive_let_references_and_reopening() {
    let mut book = Spreadsheet::new();
    let expression = r#"ARRAY_CONSTRAIN(DROP(QUERY(A1:A2,"select A format A '0.0000'",1),1),1,1)"#;
    book.edit(
        &[
            (0, 0, 0, "Amount"),
            (0, 1, 0, "7"),
            (0, 0, 3, &format!("={expression}")),
            (0, 1, 3, &format!("=TYPE({expression})")),
            (0, 2, 3, &format!("=LET(amount,{expression},amount)")),
            (0, 3, 3, &format!("=IF(TRUE,{expression},0)")),
            (0, 4, 3, "=D1"),
            (0, 0, 5, r#"=QUERY(A1:A2,"select A format A '0.0000'",1)"#),
            (0, 5, 3, "=ARRAY_CONSTRAIN(F2:F3,1,1)"),
            (0, 6, 3, &format!("=LAMBDA(amount,amount)({expression})")),
            (
                0,
                7,
                3,
                &format!("=LET(amount,{expression},ARRAY_CONSTRAIN(amount,2,2))"),
            ),
            (0, 8, 3, &format!("=IFERROR({expression},0)")),
        ],
        LIMIT,
    )
    .unwrap();
    for mut copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for row in 0..9 {
            assert_eq!(
                copy.display(0, row, 3, LIMIT).unwrap(),
                if row == 1 { "1" } else { "7.0000" },
                "row {row}"
            );
        }
        let before = copy.to_json();
        assert!(copy.edit(&[(0, 1, 0, "8")], 1).is_err());
        assert_eq!(copy.to_json(), before);
        copy.edit(&[(0, 1, 0, "8")], LIMIT).unwrap();
        for row in [0, 2, 3, 4, 5, 6, 7, 8] {
            assert_eq!(copy.display(0, row, 3, LIMIT).unwrap(), "8.0000");
        }
    }
}

#[test]
fn sheets_constrain_export_uses_excel_functions_and_preserves_values_and_types() {
    for args in [
        "A1:C3,2,2",
        "A1:C3,200,100",
        "A1:C3,1,1",
        "A1:C3,2.9,1.9",
        "A1:C3,TRUE,2",
        "A1:C3,,2",
        "A1:C3,-0.1,2",
        "A1:C3,0,-1",
        "A1:C3,\"$2\",1",
        "A1:C3,\"150%\",1",
        "A1:C3,\"\",1",
        "A1:C3,\"bad\",NA()",
        "A1:C3,NA(),{1;2}",
        "A1:C3,{1;2},NA()",
        "A1:C3,{1},{2}",
        "A1:C3,{#N/A},1",
        "A1:C3,1,{#REF!}",
        "A1:C3,1,\"bad\"",
        "A1:C3,A1:A2,1",
        "A1:C3,A1,1",
        "A99,1,1",
        ",1,1",
        "C1,0,0",
        "NA(),0,0",
        "{#N/A},0,0",
        "\"\",1,1",
        "{1,#N/A;TRUE,\"text\"},2,2",
        "{TRUE},1,1",
        "{\"word\"},1,1",
        "A:C,2,1",
        "ARRAY_CONSTRAIN(A1:C3,2,2),1,2",
        "FLATTEN(A1:C3),2,1",
        "LET(_constrain_data,7,_constrain_data),1,1",
    ] {
        let mut book = Spreadsheet::new();
        let formula = format!("=ARRAY_CONSTRAIN({args})");
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 1, 0, "2"),
                (0, 2, 0, "3"),
                (0, 0, 1, "TRUE"),
                (0, 1, 1, "'"),
                (0, 2, 1, "text"),
                (0, 0, 2, "=NA()"),
                (0, 1, 2, "5"),
                (0, 2, 2, "6"),
                (0, 0, 4, &formula),
                (0, 10, 4, &format!("=TYPE({})", &formula[1..])),
            ],
            LIMIT,
        )
        .unwrap();
        let json = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let archive = crate::commands::structured::read_office_archive(&bytes);
        let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
        assert!(
            excel_formulas(sheet)
                .iter()
                .all(|f| !f.contains("ARRAY_CONSTRAIN(")),
            "{args}: {sheet}"
        );
        assert_eq!(book.to_json(), json);
        let mut reopened = standard_excel(&bytes);
        for row in 0..12 {
            for col in 4..8 {
                assert_eq!(
                    typed_value(&book, row, col),
                    typed_value(&reopened, row, col),
                    "{args}: {row},{col}"
                );
            }
        }
        book.edit(&[(0, 1, 0, "9")], LIMIT).unwrap();
        reopened.edit(&[(0, 1, 0, "9")], LIMIT).unwrap();
        for row in 0..12 {
            for col in 4..8 {
                assert_eq!(
                    typed_value(&book, row, col),
                    typed_value(&reopened, row, col),
                    "edited {args}: {row},{col}"
                );
            }
        }
    }
}

#[test]
fn sheets_constrain_export_respects_scopes_and_rejects_excessive_expansion() {
    use super::formulas::xlsx_variables;
    for source in [
        "\"ARRAY_CONSTRAIN(1,2,3)\"",
        "ARRAY_CONSTRAIN()",
        "ARRAY_CONSTRAIN(1,2)",
        "ARRAY_CONSTRAIN(,2)",
        "ARRAY_CONSTRAIN(1,2,3,4)",
        "ARRAY_CONSTRAIN(1,2,3) trailing",
        "ARRAY_CONSTRAIN(1,2",
    ] {
        assert_eq!(xlsx_variables(false, source, None, &mut { LIMIT }).unwrap(), source);
    }
    for formula in [
        "=LET(ARRAY_CONSTRAIN,LAMBDA(x,y,z,x+y+z),ARRAY_CONSTRAIN(2,3,4))",
        "=LET(_constrain_data,8,ARRAY_CONSTRAIN(_constrain_data,1,1))",
        "=LET(values,{1,2;3,4},ARRAY_CONSTRAIN(@values,1,1))",
        "=LAMBDA(items,ARRAY_CONSTRAIN(items,1,2))({1,2})",
        "=ARRAY_CONSTRAIN({1.2345678901234567,\"ARRAY_CONSTRAIN(2,3,4)\"},1,2)",
        "=FLATTEN(ARRAY_CONSTRAIN({1,2;3,4},1,2),3)",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let reopened = standard_excel(&book.export_xlsx(LIMIT).unwrap());
        for row in 0..4 {
            for col in 0..3 {
                assert_eq!(
                    typed_value(&book, row, col),
                    typed_value(&reopened, row, col),
                    "{formula}: {row},{col}"
                );
            }
        }
    }
    assert!(xlsx_variables(false, "ARRAY_CONSTRAIN(1,2,3)", None, &mut 1).is_none());
    let formula = format!("=SUM({})", vec!["ARRAY_CONSTRAIN(1,1,1)"; 20].join(","));
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    let before = book.to_json();
    assert!(book.export_xlsx(LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}
