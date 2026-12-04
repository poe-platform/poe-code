// ISBETWEEN cases ported from Univer information/isbetween/__tests__/index.spec.ts
// at 4767b3b309467c283bbd52b725536ca73861e0fc. Copyright 2023-present DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Operator examples and interval endpoints also follow
// Google Sheets help: https://support.google.com/docs/answer/10538337 and the
// operator function pages linked from https://support.google.com/docs/table/25273.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn sheets_operators_scalar_examples_and_typed_comparisons() {
    for (formula, expected) in [
        ("=ADD(3,4)", "7"),
        ("=MINUS(3,4)", "-1"),
        ("=DIVIDE(7,2)", "3.5"),
        ("=MULTIPLY(2,3)", "6"),
        ("=POW(4,0.5)", "2"),
        ("=POW(2,5)", "32"),
        ("=EQ(2,3)", "FALSE"),
        ("=NE(2,3)", "TRUE"),
        ("=GT(2,3)", "FALSE"),
        ("=GTE(3,3)", "TRUE"),
        ("=LT(2,3)", "TRUE"),
        ("=LTE(3,3)", "TRUE"),
        ("=UMINUS(-4)", "4"),
        ("=UPLUS(-4)", "-4"),
        ("=UNARY_PERCENT(93)", "0.93"),
        ("=ADD(\"3\",4)", "7"),
        ("=ADD(\"bad\",4)", "#VALUE!"),
        ("=DIVIDE(7,0)", "#DIV/0!"),
        ("=POW(-4,0.5)", "#NUM!"),
        ("=EQ(\"3\",3)", "FALSE"),
        ("=EQ(\"Ada\",\"ada\")", "TRUE"),
        ("=GT(TRUE,9)", "TRUE"),
        ("=LT(7,\"8\")", "TRUE"),
        ("=UPLUS(\"text\")", "text"),
        ("=UMINUS(TRUE)", "-1"),
        ("=UPLUS(Z100)", "0"),
        ("=ADD(DATE(1900,1,1),1)", "2"),
        ("=UMINUS(42%)", "-0.42"),
        ("=UPLUS(42%)", "0.42"),
        ("=ADD(42%,1)", "1.42"),
        ("=ADD(#N/A,#REF!)", "#N/A"),
        ("=ADD(#N/A,A:XFD)", "#N/A"),
        ("=ISBETWEEN(#REF!,A:XFD,2)", "#REF!"),
        ("=NE(1,#REF!)", "#REF!"),
        ("=UMINUS(#DIV/0!)", "#DIV/0!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        let reopened = standard_excel(&book);
        assert_eq!(
            reopened.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "reopened {formula}"
        );
    }
}

#[test]
fn sheets_operators_isbetween_univer_cases_and_documented_endpoints() {
    for (arguments, expected) in [
        ("7.9,1.2,12.45", "TRUE"),
        ("7.9,1.2,-12.45", "#NUM!"),
        ("\"7.9\",1.2,12.45", "FALSE"),
        ("\"test\",1.2,12.45", "FALSE"),
        ("\"test\",1.2,12.45,\"test\"", "#VALUE!"),
        ("B100,1.2,12.45", "FALSE"),
        ("TRUE,1.2,12.45", "FALSE"),
        ("#NAME?,1.2,12.45", "#NAME?"),
        ("{1,2,3},1.2,12.45", "#VALUE!"),
        ("0,\"AA\",1,1,FALSE", "#NUM!"),
        ("0,\"AA\",\"BB\",1,FALSE", "FALSE"),
        ("0,1,FALSE", "FALSE"),
        ("1.2,1.2,12.45,TRUE", "TRUE"),
        ("1.2,1.2,12.45,FALSE", "FALSE"),
        ("12.45,1.2,12.45,TRUE,TRUE", "TRUE"),
        ("12.45,1.2,12.45,TRUE,FALSE", "FALSE"),
        ("7.9,1.2,12.45,FALSE,FALSE", "TRUE"),
        ("5,5,5", "TRUE"),
        ("5,5,5,TRUE,FALSE", "FALSE"),
        ("B100,0,1", "TRUE"),
        ("\"b\",\"A\",\"C\"", "TRUE"),
        ("5,1,10,#N/A", "#N/A"),
        ("5,1,10,TRUE,\"TRUE\"", "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        let formula = format!("=ISBETWEEN({arguments})");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        let reopened = standard_excel(&book);
        assert_eq!(
            reopened.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "reopened {formula}"
        );
    }
}

#[test]
fn sheets_operators_arrayformula_broadcasts_and_keeps_cell_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 2, 0, "3"),
            (0, 0, 3, "=ARRAYFORMULA(ADD(A1:A3,{10,20}))"),
            (0, 0, 7, "=ARRAYFORMULA(ISBETWEEN({1,2,3;4,5,6},2,5))"),
            (0, 5, 3, "=ARRAYFORMULA(DIVIDE({1,#N/A;3,4},{0,2}))"),
            (0, 8, 3, "=ARRAYFORMULA(EQ({1;2;3},{1;2}))"),
            (0, 12, 3, "=ARRAYFORMULA(UPLUS({\"x\",TRUE}))"),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 3, "11"),
        (2, 4, "23"),
        (0, 7, "FALSE"),
        (0, 8, "TRUE"),
        (1, 7, "TRUE"),
        (1, 9, "FALSE"),
        (5, 3, "#DIV/0!"),
        (5, 4, "#N/A"),
        (6, 4, "2"),
        (8, 3, "TRUE"),
        (9, 3, "TRUE"),
        (10, 3, "#N/A"),
        (12, 3, "x"),
        (12, 4, "TRUE"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    assert_eq!(
        Spreadsheet::from_json(&book.to_json(), LIMIT)
            .unwrap()
            .input(0, 0, 3),
        "=ARRAYFORMULA(ADD(A1:A3,{10,20}))"
    );
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.display(0, 2, 4, LIMIT).unwrap(), "23");
        assert_eq!(restored.display(0, 1, 9, LIMIT).unwrap(), "FALSE");
        restored.edit(&[(0, 2, 0, "8")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 2, 4, LIMIT).unwrap(), "28");
    }
}

#[test]
fn sheets_operators_expansion_is_local_and_scalar_ranges_are_bounded() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=ADD({1;2},3)"),
            (0, 0, 3, "=ARRAYFORMULA(A1)"),
            (0, 3, 3, "=ARRAYFORMULA(ADD({1;2},3))"),
            (0, 6, 3, "=ADD(ARRAYFORMULA({1;2}),3)"),
            (0, 9, 3, "=ADD(A:XFD,1)"),
            (0, 10, 3, "=ISBETWEEN(A:XFD,1,2)"),
            (0, 0, 7, "=ARRAYFORMULA(ADD(Z20,1))"),
            (0, 19, 25, "=ADD({1;2},3)"),
            (0, 0, 10, "=ARRAYFORMULA(ADD(Z22,{10;20}))"),
            (0, 21, 25, "=ADD(1,2)"),
        ],
        100_000,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 0, "#VALUE!"),
        (0, 3, "#VALUE!"),
        (3, 3, "4"),
        (4, 3, "5"),
        (6, 3, "#VALUE!"),
        (9, 3, "#VALUE!"),
        (10, 3, "#VALUE!"),
        (0, 7, "#VALUE!"),
        (19, 25, "#VALUE!"),
        (0, 10, "13"),
        (1, 10, "23"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 15, 3, "=ARRAYFORMULA(ADD(A:C,1))")], 20_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn sheets_operators_nested_expansion_and_single_cell_references() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "4"),
            (0, 0, 2, "=ADD(A1:A1,3)"),
            (0, 1, 2, "=ISBETWEEN(A1:A1,1,5)"),
            (
                0,
                3,
                2,
                "=ARRAYFORMULA(ADD(ARRAYFORMULA(MULTIPLY({1;2},3)),{4;5}))",
            ),
            (0, 6, 2, "=ARRAYFORMULA(A1:A2*2)"),
            (0, 9, 2, "=ARRAYFORMULA(IFERROR(DIVIDE({1;2},{0;2}),99))"),
            (
                0,
                12,
                2,
                "=ARRAYFORMULA(ISBETWEEN({1;3;5},1,5,{FALSE;TRUE;TRUE},FALSE))",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 2, "7"),
        (1, 2, "TRUE"),
        (3, 2, "7"),
        (4, 2, "11"),
        (6, 2, "8"),
        (7, 2, "0"),
        (9, 2, "99"),
        (10, 2, "1"),
        (12, 2, "FALSE"),
        (13, 2, "TRUE"),
        (14, 2, "FALSE"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
}

#[test]
fn sheets_operators_validate_argument_counts_and_preserve_errors() {
    for name in [
        "ADD",
        "MINUS",
        "DIVIDE",
        "MULTIPLY",
        "POW",
        "EQ",
        "NE",
        "GT",
        "GTE",
        "LT",
        "LTE",
        "UMINUS",
        "UPLUS",
        "UNARY_PERCENT",
        "ISBETWEEN",
        "ARRAYFORMULA",
    ] {
        for arguments in ["", "1,2,3,4,5,6"] {
            let mut book = Spreadsheet::new();
            let formula = format!("={name}({arguments})");
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                "#ERROR!",
                "{formula}"
            );
        }
    }
}

// Reopen the public SpreadsheetML formulas rather than this editor's private
// copy of the original Sheets expression.
fn standard_excel(book: &Spreadsheet) -> Spreadsheet {
    let json = book.to_json();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(book.to_json(), json);
    let mut archive = crate::commands::structured::read_office_archive(&bytes);
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    let parsed = crate::commands::structured::xml::parse(sheet, None, None).unwrap();
    let workbook = crate::commands::structured::xml::parse(
        std::str::from_utf8(&archive["xl/workbook.xml"]).unwrap(), None, None,
    ).unwrap();
    for node in super::xml_elements(&parsed.nodes, "f").into_iter()
        .chain(super::xml_elements(&workbook.nodes, "definedName")) {
        let formula = super::xml_text(node);
        for name in [
            "ADD",
            "MINUS",
            "DIVIDE",
            "MULTIPLY",
            "POW",
            "EQ",
            "NE",
            "GT",
            "GTE",
            "LT",
            "LTE",
            "UMINUS",
            "UPLUS",
            "UNARY_PERCENT",
            "ISBETWEEN",
            "ARRAYFORMULA",
        ] {
            assert!(!formula.contains(&format!("{name}(")), "{formula}");
        }
    }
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

#[test]
fn sheets_operator_excel_translation_preserves_arrays_types_scope_and_errors() {
    for expression in [
        "ARRAYFORMULA(ADD(A1:A3,{10,20}))",
        "ARRAYFORMULA(ISBETWEEN({1,2,3;4,5,6},2,5))",
        "ARRAYFORMULA(DIVIDE({1,#N/A;3,4},{0,2}))",
        "ARRAYFORMULA(EQ({1;2;3},{1;2}))",
        "ARRAYFORMULA(UPLUS({\"x\",TRUE}))",
        "ARRAYFORMULA(UMINUS({1,TRUE;\"$2\",#N/A}))",
        "ARRAYFORMULA(UNARY_PERCENT({1,\"5%\";TRUE,#REF!}))",
        "ARRAYFORMULA(ADD(ARRAYFORMULA(MULTIPLY({1;2},3)),{4;5}))",
        "ARRAYFORMULA(IFERROR(DIVIDE({1;2},{0;2}),99))",
        "ARRAYFORMULA(ISBETWEEN({1;3;5},1,5,{FALSE;TRUE;TRUE},FALSE))",
        "ARRAYFORMULA(ISBETWEEN({1;3;5},{1,#N/A},{5,0},{FALSE,\"text\"},TRUE))",
        "ADD(ARRAYFORMULA({1;2}),3)",
        "ADD(A:XFD,1)",
        "ADD(#N/A,A:XFD)",
        "ADD(A:XFD,#N/A)",
        "ADD({1;2},#REF!)",
        "ADD(#N/A,{1;2})",
        "ADD(\"bad\",#REF!)",
        "ADD(,)",
        "ISBETWEEN(,0,1)",
        "ISBETWEEN(1,1,1,)",
        "ISBETWEEN(1,1,1,,)",
        "LET(_op_a,17,ADD(_op_a,3))",
        "ARRAYFORMULA(LET(_op_a,{1;2},ADD(_op_a,3)))",
        "TYPE(ARRAYFORMULA(ADD({1},{2})))",
        "TYPE(UPLUS({TRUE}))",
        "TYPE(ARRAYFORMULA(UPLUS({TRUE})))",
        "TYPE(ARRAYFORMULA(ADD({#N/A},{2})))",
        "ARRAY_CONSTRAIN(ARRAYFORMULA(ADD({1;2},3)),1,1)",
        "ARRAYFORMULA(ADD(ARRAY_CONSTRAIN(A1:A3,2,1),3))",
        "FLATTEN(ARRAYFORMULA(ADD({1;2},3)),#REF!)",
        "ARRAYFORMULA(ADD(FLATTEN({1;2},3),{10,20}))",
    ] {
        let formula = format!("={expression}");
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 1, 0, "2"),
                (0, 2, 0, "3"),
                (0, 0, 4, &formula),
            ],
            LIMIT,
        )
        .unwrap();
        let mut reopened = standard_excel(&book);
        for r in 0..5 {
            for c in 4..8 {
                assert_eq!(
                    reopened.display(0, r, c, LIMIT).unwrap(),
                    book.display(0, r, c, LIMIT).unwrap(),
                    "{expression}: {r},{c}"
                );
            }
        }
        reopened.edit(&[(0, 0, 0, "9")], LIMIT).unwrap();
        book.edit(&[(0, 0, 0, "9")], LIMIT).unwrap();
        assert_eq!(
            reopened.display(0, 0, 4, LIMIT).unwrap(),
            book.display(0, 0, 4, LIMIT).unwrap(),
            "edited {expression}"
        );
    }
}

#[test]
fn sheets_operator_export_retains_literals_shadowing_and_dynamic_lambda_calls() {
    use super::formulas::xlsx_variables;
    for source in [
        "\"ADD(1,2)\"",
        "ADD()",
        "ADD(1)",
        "ADD(1,2,3)",
        "UPLUS()",
        "UNARY_PERCENT(,)",
        "ISBETWEEN(1,2)",
        "ARRAYFORMULA()",
        "ADD(1,2) trailing",
        "ADD(1,",
        "_xlfn.ADD(1,2)",
        "LET(ADD,LAMBDA(x,y,x-y),ADD(7,3))",
        "LET(fn,LAMBDA(x,ADD(x,1)),fn(Amount))",
        "LET(fn,LAMBDA(x,ADD(x,1)),Other(fn))",
    ] {
        // Lexical parameter prefixes may be added by xlsx_variables; check the
        // Sheets translation itself for byte-preserving fallback.
        let result = xlsx_variables(false, source, None, &mut { LIMIT }).unwrap();
        assert!(!result.contains("_op_a"), "{result}");
        let normalized = result.replace("_xlpm.", "");
        assert_eq!(normalized, source, "{source}");
    }
    for source in [
        "ADD(Sheet1!A1:A3,1)",
        "LAMBDA(x,ADD(x,1))",
        "ARRAYFORMULA(Shifted)",
        "ARRAYFORMULA(Shift({1;2}))",
        "LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(fn({1;2})))",
    ] {
        let result = xlsx_variables(true, source, None, &mut { LIMIT }).unwrap();
        assert_eq!(result.replace("_xlpm.", ""), source, "{source}");
    }
    assert!(xlsx_variables(false, "ADD(1,2)", None, &mut 1).is_none());
    let formula = format!("=SUM({})", vec!["ADD(1,2)"; 40].join(","));
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
    let json = book.to_json();
    assert!(book.export_xlsx(LIMIT).is_err());
    assert_eq!(book.to_json(), json);
}

#[test]
fn sheets_operator_export_keeps_array_context_across_workbook_names() {
    let mut book = Spreadsheet::new();
    for (name, expression) in [
        ("Shifted", "ADD(Sheet1!$A$1:$A$2,1)"),
        ("Shift", "LAMBDA(x,ADD(x,1))"),
    ] {
        book.options.names.push(super::model::NamedExpression {
            name: name.into(),
            expression: expression.into(),
            sheet: None,
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        });
    }
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 0, 3, "=ARRAYFORMULA(Shifted)"),
            (0, 0, 5, "=ARRAYFORMULA(Shift(A1:A2))"),
        ],
        LIMIT,
    )
    .unwrap();
    let imported = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for c in [3, 5] {
        for r in 0..2 {
            assert_eq!(book.display(0, r, c, LIMIT).unwrap(), (r + 2).to_string());
            assert_eq!(
                imported.display(0, r, c, LIMIT).unwrap(),
                book.display(0, r, c, LIMIT).unwrap(),
                "{r},{c}"
            );
        }
    }
}

#[test]
fn sheets_operator_export_translates_explicit_array_context_inside_lambdas() {
    for expression in [
        "LAMBDA(x,ARRAYFORMULA(ADD(x,1)))(A1:A3)",
        "LET(fn,LAMBDA(x,ARRAYFORMULA(ADD(x,1))),fn(A1:A3))",
        "LAMBDA(x,ARRAYFORMULA(ISBETWEEN(x,1,2)))(A1:A3)",
        "LAMBDA(x,ARRAYFORMULA(DIVIDE(6,x)))(A1:A3)",
        "LAMBDA([x],ARRAYFORMULA(ADD(IF(ISOMITTED(x),{1;2},x),1)))()",
        "LAMBDA(IF,LAMBDA(x,ARRAYFORMULA(ADD(x,IF))))(10)(A1:A3)",
        "LET(fn,LAMBDA(x,ARRAYFORMULA(ADD(x,1))),fn(A1:A3)+ARRAYFORMULA(ADD(A1:A3,10)))",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 1, 0, "0"),
                (0, 2, 0, "3"),
                (0, 0, 3, &format!("={expression}")),
            ],
            LIMIT,
        )
        .unwrap();
        let mut reopened = standard_excel(&book);
        for input in ["1", "#N/A", "9"] {
            book.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
            reopened.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
            for row in 0..4 {
                assert_eq!(
                    reopened.display(0, row, 3, LIMIT).unwrap(),
                    book.display(0, row, 3, LIMIT).unwrap(),
                    "{expression}: {row}, input {input}"
                );
            }
        }
    }
}

#[test]
fn sheets_operator_excel_translation_tracks_local_call_context() {
    for expression in [
        "LAMBDA(x,ADD(x,1))(A1:A3)",
        "ARRAYFORMULA(LAMBDA(x,ADD(x,1))(A1:A3))",
        "LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(fn(A1:A3)))",
        "LET(fn,ARRAYFORMULA(LAMBDA(x,ADD(x,1))),fn(A1:A3))",
        "LET(fn,LAMBDA(x,ADD(x,1)),HSTACK(IFERROR(fn(A1:A3),99),ARRAYFORMULA(fn(A1:A3))))",
        "LET(fn,LAMBDA(x,ADD(x,1)),other,fn,ARRAYFORMULA(other(A1:A3)))",
        "ARRAYFORMULA(LAMBDA(x,LAMBDA(y,ADD(x,y)))(10)(A1:A3))",
        "LAMBDA(x,LAMBDA(y,ADD(x,y)))(10)(A1:A3)",
        "LAMBDA(f,ARRAYFORMULA(f(A1:A3)))(LAMBDA(x,ADD(x,1)))",
        "ARRAYFORMULA(IF(TRUE,LAMBDA(x,ADD(x,1)),LAMBDA(x,x))(A1:A3))",
        "LAMBDA([x],ADD(IF(ISOMITTED(x),10,x),1))()",
        "LET(fn,LAMBDA(self,n,IF(n=0,0,ADD(n,self(self,n-1)))),fn(fn,4))",
        "LAMBDA(IF,LAMBDA(x,ADD(x,IF)))(10)(1)",
        "LAMBDA(x,ADD(x,1))(1,2)",
        "TYPE(LAMBDA(x,ADD(x,1))(1))",
        "ARRAYFORMULA(LAMBDA(x,DIVIDE(x,2))(A1:A3))",
        "ARRAYFORMULA(LAMBDA(x,ISBETWEEN(x,1,3,TRUE,FALSE))(A1:A3))",
        "LAMBDA(x,ISBETWEEN(x,1,3,TRUE,FALSE))(A1:A3)",
        r#"ARRAYFORMULA(LAMBDA(x,UPLUS(x))({"x",TRUE;0,#N/A}))"#,
        r#"ARRAYFORMULA(LAMBDA(x,UMINUS(x))({1,TRUE;"$2",#N/A}))"#,
        "TYPE(ARRAYFORMULA(LAMBDA(x,UPLUS(x))({TRUE})))",
        "LAMBDA(x,ADD(x,1))(A:XFD)",
        "ARRAYFORMULA(SUM(ADD(A1:A3,1)))",
        "LAMBDA(x,ARRAYFORMULA(SUM(ADD(x,1))))(A1:A3)",
        "LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(SUM(fn(A1:A3))))",
        "LET(fn,LAMBDA(x,ADD(x,1)),fn)",
        "MAP(A1:A3,LAMBDA(x,ADD(x,1)))",
        "LET(fn,LAMBDA(x,ADD(x,1)),MAP(A1:A3,fn))",
        "BYROW({1,2;3,4},LAMBDA(row,SUM(ADD(row,1))))",
        "ARRAYFORMULA(BYROW({1,2;3,4},LAMBDA(row,SUM(ADD(row,1)))))",
        "ARRAYFORMULA(BYCOL({1,2;3,4},LAMBDA(col,SUM(ADD(col,1)))))",
        "REDUCE(0,A1:A3,LAMBDA(acc,x,ADD(acc,x)))",
        "SCAN(0,A1:A3,LAMBDA(acc,x,ADD(acc,x)))",
        "MAKEARRAY(2,3,LAMBDA(r,c,ADD(r,c)))",
        "LET(fn,LAMBDA(x,y,ADD(x,y)),MAP(A1:A3,fn))",
        "LET(fn,LAMBDA(x,ADD(x,1)),MAP(A1:A3,42))",
        "LET(fn,LAMBDA(x,ADD(x,1)),MAP(A1:A3,))",
        "LET(fn,LAMBDA(x,ADD(x,1)),MAP(A1:A3,#N/A))",
        "LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(fn)(A1:A3))",
        "LET(fn,LAMBDA(x,ARRAYFORMULA(LAMBDA(y,ADD(x,y)))),fn(1)({2;3}))",
        "LET(_SC_0,10,fn,LAMBDA(x,ADD(x,_SC_0)),ARRAYFORMULA(fn(A1:A3)))",
        "LET(_ſc_0,10,fn,LAMBDA(x,ADD(x,_ſc_0)),ARRAYFORMULA(fn(A1:A3)))",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 1, 0, "2"),
                (0, 2, 0, "3"),
                (0, 0, 4, &format!("={expression}")),
            ],
            LIMIT,
        )
        .unwrap();
        let mut reopened = standard_excel(&book);
        for input in ["1", "9", "#N/A"] {
            book.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
            reopened.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
            for row in 0..4 {
                for column in 4..8 {
                    assert_eq!(
                        reopened.display(0, row, column, LIMIT).unwrap(),
                        book.display(0, row, column, LIMIT).unwrap(),
                        "{expression}: {row},{column}, input {input}"
                    );
                }
            }
        }
    }
}

#[test]
fn sheets_operator_export_translates_explicit_array_context_in_named_expressions() {
    let mut book = Spreadsheet::new();
    for (name, expression, sheet) in [
        ("Shifted", "ARRAYFORMULA(ADD(Sheet1!$A$1:$A$3,1))", None),
        ("Shift", "LAMBDA(x,ARRAYFORMULA(ADD(x,1)))", None),
        (
            "Between",
            "LAMBDA(x,ARRAYFORMULA(ISBETWEEN(x,1,2)))",
            Some(0),
        ),
    ] {
        book.options.names.push(super::model::NamedExpression {
            name: name.into(),
            expression: expression.into(),
            sheet,
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        });
    }
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 1, 0, "2"),
            (0, 2, 0, "3"),
            (0, 0, 3, "=Shifted"),
            (0, 0, 5, "=Shift(A1:A3)"),
            (0, 0, 7, "=Between(A1:A3)"),
        ],
        LIMIT,
    )
    .unwrap();
    let archive =
        crate::commands::structured::read_office_archive(&book.export_xlsx(LIMIT).unwrap());
    let workbook = std::str::from_utf8(&archive["xl/workbook.xml"]).unwrap();
    for name in ["ADD(", "ISBETWEEN(", "ARRAYFORMULA("] {
        assert!(!workbook.contains(name), "{workbook}");
    }
    let mut reopened = standard_excel(&book);
    for input in ["1", "#N/A", "9"] {
        book.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
        reopened.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
        for column in [3, 5, 7] {
            for row in 0..4 {
                assert_eq!(
                    reopened.display(0, row, column, LIMIT).unwrap(),
                    book.display(0, row, column, LIMIT).unwrap(),
                    "{row},{column}, input {input}"
                );
            }
        }
    }
}

#[test]
fn sheets_operator_excel_translation_reaches_tables_conditions_and_validation() {
    let mut book = Spreadsheet::new();
    book.options.names.push(super::NamedExpression {
        name: "Extra".into(), expression: "=2".into(), sheet: None,
        openformula: None, position: (0, 0, 0), compiled: None,
    });
    book.edit(
        &[(0, 0, 0, "Units"), (0, 0, 1, "Total"), (0, 1, 0, "2")],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Orders", [0, 0, 1, 1], LIMIT).unwrap();
    book.set_calculated_column(0, 1, "ARRAYFORMULA(ADD([@Units],Extra))", false, LIMIT)
        .unwrap();
    book.set_conditional_formats(
        vec![super::ConditionalFormat {
            sheet: 0,
            ranges: vec![[1, 0, 1, 1]],
            priority: 1,
            stop_if_true: false,
            rule: super::ConditionalRule::Formula("ARRAYFORMULA(ISBETWEEN(A2,Extra,4))".into()),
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
            formula: Some("ARRAYFORMULA(MINUS(3,Extra-1))".into()),
            formula2: Some("ARRAYFORMULA(ADD(8,Extra))".into()),
        });
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&bytes);
    for (path, tags) in [
        (
            "xl/worksheets/sheet1.xml",
            vec!["formula", "formula1", "formula2"],
        ),
        ("xl/tables/table1.xml", vec!["calculatedColumnFormula"]),
    ] {
        let parsed = crate::commands::structured::xml::parse(
            std::str::from_utf8(&archive[path]).unwrap(),
            None,
            None,
        )
        .unwrap();
        for tag in tags {
            let nodes = super::xml_elements(&parsed.nodes, tag);
            assert!(!nodes.is_empty());
            for node in nodes {
                let formula = super::xml_text(node);
                assert!(formula.contains("_xlfn.LAMBDA("), "{formula}");
                for name in ["ADD(", "MINUS(", "ISBETWEEN("] {
                    assert!(!formula.contains(name), "{formula}");
                }
            }
        }
    }
    let mut reopened = standard_excel(&book);
    assert_eq!(reopened.display(0, 1, 1, LIMIT).unwrap(), "4");
    reopened.edit(&[(0, 1, 0, "7")], LIMIT).unwrap();
    assert_eq!(reopened.display(0, 1, 1, LIMIT).unwrap(), "9");
}

#[test]
fn sheets_operator_export_keeps_other_arrayformula_functions() {
    for source in [
        r#"=ARRAYFORMULA(ISDATE({"2026-01-01";"bad"}))"#,
        r#"=ARRAYFORMULA(ISEMAIL({"a@example.com";"bad"}))"#,
        r#"=ARRAYFORMULA(ISURL({"https://example.com";"bad"}))"#,
        r#"=ARRAYFORMULA(ADD(ISDATE({"2026-01-01";"bad"}),1))"#,
        r#"=ARRAYFORMULA(REGEXEXTRACT({"abc-12";"de-3"},"(.*)-(.*)"))"#,
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, source)], LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for row in 0..2 {
            for col in 0..2 {
                assert_eq!(
                    reopened.display(0, row, col, LIMIT).unwrap(),
                    book.display(0, row, col, LIMIT).unwrap(),
                    "{source}: {row},{col}"
                );
            }
        }
    }
}

#[test]
fn sheets_excel_helpers_do_not_capture_authored_local_function_names() {
    for source in [
        "=LET(IF,LAMBDA(x,y,z,x+y+z),ADD(1,2))",
        "=LET(INDEX,99,ADD(1,2))",
        "=LET(_xlfn.LAMBDA,99,ADD(1,2))",
        "=LAMBDA([IF],FLATTEN(1,2))()",
        "=_xlfn.LAMBDA(_xlop.IF,FLATTEN(1,2))()",
        "=LET(_xlop.IF,99,ADD(1,2))",
        "=LAMBDA(INDEX,ARRAY_CONSTRAIN({1;2},1,1))(99)",
        "=LET(N,LAMBDA(x,99),ADD(1,2))",
        "=LET(ROWS,99,ADD({1;2},3))",
        "=LET(IFERROR,LAMBDA(x,y,FALSE),ADD({1;2},3))",
        "=LET(IF,LAMBDA(x,y,z,x+y+z),_sx_0,7,ADD(1,2)+_sx_0)",
        "=LET(IF,LAMBDA(x,y,z,x+y+z),ADD(1,2)+_sx_0)",
        "=LET(IF,LAMBDA(x,y,z,x+y+z),_ſx_0,7,ADD(1,2)+_ſx_0)",
        "=LET(IF,LAMBDA(x,y,z,x+y+z),ADD(1,2)+_ſx_0)",
        "=LET(IF,99,ADD(LET(IF,1,IF),2))",
        "=LET(IF,LAMBDA(x,y,z,x+y+z),FLATTEN({1;2},3))",
        "=LET(INDEX,99,ARRAY_CONSTRAIN({1;2},1,1))",
        "=LET(ROWS,99,ARRAYFORMULA(ADD({1;2},3)))",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, source)], LIMIT).unwrap();
        let reopened = standard_excel(&book);
        for row in 0..3 {
            for column in 0..2 {
                assert_eq!(
                    reopened.display(0, row, column, LIMIT).unwrap(),
                    book.display(0, row, column, LIMIT).unwrap(),
                    "{source}: {row},{column}"
                );
            }
        }
    }
}

#[test]
fn sheets_groupby_exports_standard_callback_expressions() {
    for (source, expected) in [
        ("=ARRAYFORMULA(GROUPBY({1;1;2},{2;3;4},LAMBDA(x,SUM(ADD(x,1))),0,0))", vec![vec!["1", "7"], vec!["2", "5"]]),
        ("=ARRAYFORMULA(GROUPBY({1;1;2},{2;3;4},HSTACK(LAMBDA(x,SUM(ADD(x,1))),LAMBDA(x,SUM(ADD(x,2)))),0,0))", vec![vec!["", "LAMBDA", "LAMBDA"], vec!["1", "7", "9"], vec!["2", "5", "6"]]),
        ("=LET(fn,LAMBDA(x,SUM(ADD(x,1))),ARRAYFORMULA(GROUPBY({1;1;2},{2;3;4},VSTACK(fn,fn),0,0)))", vec![vec!["1", "LAMBDA", "7"], vec!["1", "LAMBDA", "7"], vec!["2", "LAMBDA", "5"], vec!["2", "LAMBDA", "5"]]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, source)], LIMIT).unwrap();
        for cycle in 0..3 {
            for (row, values) in expected.iter().enumerate() {
                for (column, expected) in values.iter().enumerate() {
                    assert_eq!(book.display(0, row, column, LIMIT).unwrap(), *expected,
                        "{source}, cycle {cycle}, cell {row},{column}");
                }
            }
            // Remove private metadata so only standard Excel formulas can restore it.
            book = standard_excel(&book);
        }
    }
}

#[test]
fn sheets_builtin_callbacks_export_standard_excel_across_caller_modes() {
    for (source, expected) in [
        ("=ARRAYFORMULA(BYROW(ADD({1,2;3,4},1),SUM))", vec![vec!["5"], vec!["9"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,2;3,4}),SUM)))", vec![vec!["5"], vec!["9"]]),
        ("=LET(total,SUM,shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(total(shift({1;2;3}))))", vec![vec!["9"]]),
        ("=LET(make,LAMBDA(x,SUM),ARRAYFORMULA(make(0)(ADD({1;2},1))))", vec![vec!["5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(GROUPBY({1;1;2},shift({2;3;4}),SUM,0,0)))", vec![vec!["1", "7"], vec!["2", "5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(GROUPBY({1;1;2},shift({2;3;4}),HSTACK(SUM,AVERAGE),0,0)))", vec![vec!["", "SUM", "AVERAGE"], vec!["1", "7", "3.5"], vec!["2", "5", "5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(GROUPBY({1;1;2},shift({0;1;2}),VSTACK(SUM,PERCENTOF),0,0)))", vec![vec!["1", "SUM", "3"], vec!["1", "PERCENTOF", "0.5"], vec!["2", "SUM", "3"], vec!["2", "PERCENTOF", "0.5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(REDUCE(0,shift({1;2}),SUM)))", vec![vec!["5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(SCAN(0,shift({1;2}),SUM)))", vec![vec!["2"], vec!["5"]]),
        ("=ARRAYFORMULA(ADD(MAKEARRAY(2,2,SUM),1))", vec![vec!["3", "4"], vec!["4", "5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYCOL(shift({1,2;3,4}),SUM)))", vec![vec!["6", "8"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(MAP(shift({1;3}),{4;8},PERCENTOF)))", vec![vec!["0.5"], vec!["0.5"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,2;3,4}),PERCENTOF)))", vec![vec!["#VALUE!"]]),
        ("=LET(shift,LAMBDA(x,ADD(x,1)),BYROW(shift({1,2;3,4}),SUM))", vec![vec!["#VALUE!"]]),
        ("=LET(SUM,LAMBDA(x,MAX(x)),shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,2;3,4}),_xleta.SUM)))", vec![vec!["5"], vec!["9"]]),
        ("=LET(SUM,LAMBDA(x,MAX(x)),shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,2;3,4}),SUM)))", vec![vec!["3"], vec!["5"]]),
        ("=LET(_xlfn.LAMBDA,99,_sc_0,7,shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,2;3,4}),SUM)))", vec![vec!["5"], vec!["9"]]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, source)], LIMIT).unwrap();
        for cycle in 0..3 {
            for (row, values) in expected.iter().enumerate() {
                for (column, value) in values.iter().enumerate() {
                    assert_eq!(book.display(0, row, column, LIMIT).unwrap(), *value,
                        "{source}, cycle {cycle}, cell {row},{column}");
                }
            }
            book = standard_excel(&book);
        }
    }
}

#[test]
fn sheets_callback_export_distinguishes_workbook_names_from_excel_tokens() {
    let mut book = Spreadsheet::new();
    book.options.names.push(super::NamedExpression {
        name: "SUM".into(), expression: "=LAMBDA(x,MAX(x))".into(),
        sheet: None, openformula: None, position: (0, 0, 0), compiled: None,
    });
    book.edit(&[
        (0, 0, 0, "=ARRAYFORMULA(BYROW(ADD({1,2;3,4},1),SUM))"),
        (0, 0, 1, "=ARRAYFORMULA(BYROW(ADD({1,2;3,4},1),_xleta.SUM))"),
    ], LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&book.export_xlsx(LIMIT).unwrap());
    let parsed = crate::commands::structured::xml::parse(std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap(), None, None).unwrap();
    let formulas = super::xml_elements(&parsed.nodes, "f").into_iter().map(super::xml_text).collect::<Vec<_>>();
    // A value-returning named callback keeps its public arity and remains
    // distinct from Excel's built-in callback with the same spelling.
    assert!(!formulas[0].contains("ARRAYFORMULA("), "{}", formulas[0]);
    assert!(!formulas[1].contains("ARRAYFORMULA("), "{}", formulas[1]);
    assert!(formulas[1].contains("_xleta.SUM"), "{}", formulas[1]);
    for _ in 0..3 {
        for (row, column, expected) in [(0,0,"3"),(1,0,"5"),(0,1,"5"),(1,1,"9")] {
            assert_eq!(book.display(0,row,column,LIMIT).unwrap(), expected);
        }
        book = standard_excel(&book);
    }
}

#[test]
fn sheets_builtin_callback_export_does_not_repair_unknown_function_calls() {
    let source = "=LET(f,LAMBDA(x,ADD(x,1)+_xleta.SUM(x)),ARRAYFORMULA(f(1)))";
    let exported = super::formulas::xlsx_variables(false, source, None, &mut { LIMIT }).unwrap();
    assert!(exported.contains("ARRAYFORMULA("), "{exported}");
    assert!(exported.contains("ADD(_xlpm.x,1)"), "{exported}");
    assert!(exported.contains("_xleta.SUM(_xlpm.x)"), "{exported}");
}

#[test]
fn sheets_operator_export_resolves_named_ranges_constants_and_aliases() {
    let mut book = Spreadsheet::new();
    for (name, expression, sheet) in [
        ("Source", "=Sheet1!$A$1:$A$3", None),
        ("Amount", "=2", None),
        ("Alias", "=Source", None),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet,
            openformula: None, position: (0, 0, 0), compiled: None,
        });
    }
    book.edit(&[
        (0,0,0,"1"), (0,1,0,"2"), (0,2,0,"3"),
        (0,0,2,"=ARRAYFORMULA(ADD(Alias,Amount))"),
        (0,0,4,"=LET(shift,LAMBDA(x,ADD(x,Amount)),ARRAYFORMULA(shift(Source)))"),
    ], LIMIT).unwrap();
    for cycle in 0..3 {
        for column in [2,4] {
            for (row, expected) in ["3","4","5"].iter().enumerate() {
                assert_eq!(book.display(0,row,column,LIMIT).unwrap(), *expected, "cycle {cycle}");
            }
        }
        book = standard_excel(&book);
    }
}

#[test]
fn sheets_named_range_export_keeps_global_and_local_scopes() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Other sheet").unwrap();
    for (name, expression, sheet) in [
        ("Amount", "=2", None),
        ("Amount", "=10", Some(0)),
        ("Amount", "=20", Some(1)),
        ("GlobalAlias", "=Amount", None),
        ("NamedResult", "=ARRAYFORMULA(ADD(GlobalAlias,{1;2}))", None),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet,
            openformula: None, position: (sheet.unwrap_or(0), 0, 0), compiled: None,
        });
    }
    book.edit(&[
        (0,0,0,"=ARRAYFORMULA(ADD(Amount,{1;2}))"),
        (0,0,2,"=ARRAYFORMULA(ADD('Other sheet'!Amount,{1;2}))"),
        (0,0,4,"=NamedResult"),
        (0,0,6,"=ARRAYFORMULA(ADD([0]!Amount,{1;2}))"),
    ], LIMIT).unwrap();
    for cycle in 0..3 {
        for (column, values) in [(0,["11","12"]),(2,["21","22"]),(4,["3","4"]),(6,["3","4"])] {
            for (row, expected) in values.iter().enumerate() {
                assert_eq!(book.display(0,row,column,LIMIT).unwrap(), *expected,
                    "cycle {cycle}, {row},{column}");
            }
        }
        book = standard_excel(&book);
    }
}

#[test]
fn sheets_export_preserves_callable_and_cyclic_name_dependencies() {
    let mut book = Spreadsheet::new();
    for (name, expression) in [
        ("Shift", "=LAMBDA(x,ADD(x,1))"),
        ("Alias", "=Shift"),
        ("One", "=Two"), ("Two", "=One"),
        ("Identity", "=LAMBDA(x,x)"),
        ("Positive", "=LAMBDA(x,+x)"),
        ("ArrayPositive", "=LAMBDA(x,ARRAYFORMULA(UPLUS(x)))"),
        ("Returned", "=LAMBDA(x,LAMBDA(y,ADD(x,y)))"),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet: None,
            openformula: None, position: (0, 0, 0), compiled: None,
        });
    }
    let sheets = vec!["Sheet1".to_owned()];
    let mut work = LIMIT;
    let names = super::formulas::XlsxNames::new(&book.options, &sheets, &mut work).unwrap();
    for source in [
        "ARRAYFORMULA(Alias({1;2}))", "ARRAYFORMULA(ADD(One,1))",
        "ARRAYFORMULA(Identity(LAMBDA(x,ADD(x,1)))({1;2}))",
        "ARRAYFORMULA(Positive(LAMBDA(x,ADD(x,1)))({1;2}))",
        "ARRAYFORMULA(ArrayPositive(LAMBDA(x,ADD(x,1)))({1;2}))",
        "ARRAYFORMULA(Returned(1)({1;2}))",
    ] {
        let exported = super::formulas::xlsx_variables(false, source,
            Some((&names, Some(0))), &mut work).unwrap();
        assert_eq!(exported.replace("_xlpm.", ""), source);
    }
    assert!(super::formulas::XlsxNames::new(&book.options, &sheets, &mut 1).is_none());
}

#[test]
fn sheets_named_expression_analysis_does_not_capture_worksheet_callables() {
    let mut book = Spreadsheet::new();
    for (expression, sheet) in [("=2", None), ("=LAMBDA(x,ADD(x,1))", Some(0))] {
        book.options.names.push(super::NamedExpression {
            name: "Amount".into(), expression: expression.into(), sheet,
            openformula: None, position: (0, 0, 0), compiled: None,
        });
    }
    let sheets = vec!["Sheet1".to_owned()];
    let mut work = LIMIT;
    let names = super::formulas::XlsxNames::new(&book.options, &sheets, &mut work).unwrap();
    let formula = "ARRAYFORMULA(ADD(Amount,1))";
    let global = super::formulas::xlsx_variables(true, formula,
        Some((&names, None)), &mut work).unwrap();
    assert!(!global.contains("ARRAYFORMULA("), "{global}");
    let local = super::formulas::xlsx_variables(true, formula,
        Some((&names, Some(0))), &mut work).unwrap();
    assert_eq!(local, formula);
    let unknown = "LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW({1,2},SUM)))";
    let exported = super::formulas::xlsx_variables(false, unknown, None, &mut work).unwrap();
    assert!(exported.contains("ARRAYFORMULA("), "{exported}");
}

#[test]
fn sheets_export_calls_explicit_array_named_functions_and_aliases() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Other sheet").unwrap();
    for (name, expression, sheet) in [
        ("Adjustment", "=10", None),
        ("Shift", "=LAMBDA(x,ARRAYFORMULA(ADD(x,Adjustment)))", None),
        ("Alias", "=(NextAlias)", None),
        ("NextAlias", "=(Shift)", None),
        ("Shift", "=LAMBDA(x,ARRAYFORMULA(ADD(x,20)))", Some(0)),
        ("Shift", "=LAMBDA(x,ARRAYFORMULA(ADD(x,30)))", Some(1)),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet,
            openformula: None, position: (sheet.unwrap_or(0), 0, 0), compiled: None,
        });
    }
    for (column, formula) in [
        (2,"=ARRAYFORMULA(Shift(A1:A2))"),
        (4,"=ARRAYFORMULA(Alias(A1:A2))"),
        (6,"=LET(fn,Alias,ARRAYFORMULA(fn(A1:A2)))"),
        (8,"=LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(fn(Alias(A1:A2))))"),
        (10,"=ARRAYFORMULA('Other sheet'!Shift(A1:A2))"),
        (12,"=ARRAYFORMULA([0]!Shift(A1:A2))"),
        (14,"=LET(fn,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(A1:A2,Alias))+fn(2))"),
    ] {
        book.edit(&[(0,0,column,formula)], LIMIT).unwrap();
    }
    for cycle in 0..3 {
        for input in ["1", "5", "#N/A"] {
            book.edit(&[(0,0,0,input),(0,1,0,"2")], LIMIT).unwrap();
            let reopened = standard_excel(&book);
            for (column, offset) in [(2,20),(4,10),(6,10),(8,11),(10,30),(12,10),(14,13)] {
                for row in 0..3 {
                    let expected = if row == 2 { String::new() }
                        else if row == 0 && input == "#N/A" { "#N/A".into() }
                        else { (if row == 1 { 2 } else { input.parse::<i32>().unwrap() } + offset).to_string() };
                    assert_eq!(book.display(0,row,column,LIMIT).unwrap(), expected, "source {row},{column}");
                    assert_eq!(reopened.display(0,row,column,LIMIT).unwrap(), expected,
                        "cycle {cycle}, input {input}, {row},{column}");
                }
            }
        }
        book = standard_excel(&book);
    }
}

#[test]
fn sheets_named_function_exports_keep_one_editable_definition() {
    let mut book = Spreadsheet::new();
    book.set_named_expression(None, super::NamedExpression {
        name: "Shift".into(), expression: "=LAMBDA(x,ARRAYFORMULA(ADD(x,10)))".into(),
        sheet: None, openformula: None, position: (0, 0, 0), compiled: None,
    }, LIMIT).unwrap();
    book.edit(&[
        (0,0,0,"2"), (0,1,0,"3"),
        (0,0,2,"=ARRAYFORMULA(Shift(A1:A2))"),
        (0,0,4,"=Shift(A1:A2)"),
        (0,0,6,"=LET(fn,Shift,ARRAYFORMULA(fn(A1:A2)))"),
        (0,0,8,"=ARRAYFORMULA(Shift())"),
        (0,0,10,"=ARRAYFORMULA(Shift(1,2))"),
    ], LIMIT).unwrap();
    let mut reopened = standard_excel(&book);
    assert_eq!(reopened.options.names.len(), 1);
    for (index, expression) in ["=LAMBDA(x,x+20)", "=LAMBDA(x,ARRAYFORMULA(ADD(x,30)))"].into_iter().enumerate() {
        let mut definition = reopened.options.names[0].clone();
        definition.expression = expression.into();
        definition.openformula = None;
        definition.name = "RenamedShift".into();
        reopened.set_named_expression(Some(0), definition, LIMIT).unwrap();
        for column in [2,4,6] {
            for row in 0..2 {
                assert_eq!(reopened.display(0,row,column,LIMIT).unwrap(),
                    (22 + row + index * 10).to_string(), "{row},{column}");
            }
        }
        for column in [8,10] {
            assert_eq!(reopened.display(0,0,column,LIMIT).unwrap(), "#VALUE!");
        }
        reopened = standard_excel(&reopened);
    }
}

#[test]
fn sheets_named_aggregate_callbacks_export_as_standard_excel() {
    for (body, values) in [
        ("SUM(x)", ["4", "8"]), ("COUNT(x)", ["2", "2"]),
        ("COUNTA(x)", ["2", "2"]), ("MIN(x)", ["2", "4"]),
        ("MAX(x)", ["2", "4"]), ("AVERAGE(x)", ["2", "4"]),
        ("MEDIAN(x)", ["2", "4"]), ("MODE.SNGL(x)", ["2", "4"]),
        ("STDEV.S(x)", ["0", "0"]), ("STDEV.P(x)", ["0", "0"]),
        ("VAR.S(x)", ["0", "0"]), ("VAR.P(x)", ["0", "0"]),
        ("PRODUCT(x)", ["4", "16"]), ("ARRAYTOTEXT(x)", ["2, 2", "4, 4"]),
        ("CONCAT(x)", ["22", "44"]), ("PERCENTOF(x,{4,4})", ["0.5", "1"]),
        ("AND(x)", ["TRUE", "TRUE"]), ("OR(x)", ["TRUE", "TRUE"]),
        ("MAX(ARRAYFORMULA(ADD(x,1)))", ["3", "5"]),
        ("SUM(x,MAX(x))", ["6", "12"]),
    ] {
        let mut book = Spreadsheet::new();
        book.options.names.push(super::NamedExpression {
            name: "Total".into(), expression: format!("=LAMBDA(x,{body})"),
            sheet: None, openformula: None, position: (0,0,0), compiled: None,
        });
        book.edit(&[
            (0,0,0,"=ARRAYFORMULA(BYROW(ADD({1,1;3,3},1),Total))"),
            (0,0,2,"=LET(shift,LAMBDA(x,ADD(x,1)),ARRAYFORMULA(BYROW(shift({1,1;3,3}),Total)))"),
        ], LIMIT).unwrap();
        for cycle in 0..3 {
            for column in [0,2] {
                for (row, value) in values.iter().enumerate() {
                    assert_eq!(book.display(0,row,column,LIMIT).unwrap(), *value,
                        "{body}, cycle {cycle}, {row},{column}");
                }
            }
            book = standard_excel(&book);
        }
    }
}

#[test]
fn sheets_named_aggregate_exports_keep_scopes_aliases_errors_and_editable_definitions() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Other sheet").unwrap();
    for (name, expression, sheet) in [
        ("Total", "=LAMBDA(x,MAX(x))", None),
        ("Alias", "=NextAlias", None), ("NextAlias", "=Total", None),
        ("Total", "=LAMBDA(x,MIN(x))", Some(0)),
        ("Total", "=LAMBDA(x,SUM(x))", Some(1)),
        ("Adjustment", "=SUM(2,3)", None),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet,
            openformula: None, position: (sheet.unwrap_or(0),0,0), compiled: None,
        });
    }
    book.edit(&[
        (0,0,0,"1"), (0,0,1,"2"), (0,1,0,"3"), (0,1,1,"4"),
        (0,0,3,"=ARRAYFORMULA(BYROW(ADD(A1:B2,1),Total))"),
        (0,0,5,"=LET(f,Alias,ARRAYFORMULA(BYROW(ADD(A1:B2,1),f)))"),
        (0,0,7,"=ARRAYFORMULA(BYROW(ADD(A1:B2,1),'Other sheet'!Total))"),
        (0,0,9,"=ARRAYFORMULA(BYROW(ADD(A1:B2,1),[0]!Total))"),
        (0,0,11,"=ARRAYFORMULA(ADD(A1:A2,Adjustment))"),
        (0,0,13,"=ARRAYFORMULA(Alias())"),
        (0,0,14,"=ARRAYFORMULA(Alias(1,2))"),
    ], LIMIT).unwrap();
    for cycle in 0..3 {
        for (column, expected) in [(3,["2","4"]),(5,["3","5"]),(7,["5","9"]),(9,["3","5"]),(11,["6","8"])] {
            for (row, value) in expected.iter().enumerate() {
                assert_eq!(book.display(0,row,column,LIMIT).unwrap(), *value,
                    "cycle {cycle}, {row},{column}");
            }
        }
        for column in [13,14] { assert_eq!(book.display(0,0,column,LIMIT).unwrap(), "#VALUE!"); }
        book = standard_excel(&book);
    }
    assert_eq!(book.options.names.len(), 6);
    let mut definition = book.options.names[0].clone();
    definition.expression = "=LAMBDA(x,AVERAGE(x))".into();
    definition.openformula = None;
    definition.name = "RenamedTotal".into();
    book.set_named_expression(Some(0), definition, LIMIT).unwrap();
    for column in [5,9] { assert_eq!(book.display(0,0,column,LIMIT).unwrap(), "2.5"); }
    book.edit(&[(0,0,0,"#N/A")], LIMIT).unwrap();
    book = standard_excel(&book);
    for column in [3,5,7,9,11] { assert_eq!(book.display(0,0,column,LIMIT).unwrap(), "#N/A"); }
    assert_eq!(book.display(0,1,5,LIMIT).unwrap(), "4.5");
}

#[test]
fn sheets_named_aggregates_do_not_hide_mode_dependent_or_recursive_arguments() {
    let mut book = Spreadsheet::new();
    for (name, expression) in [
        ("ModeDependent", "=LAMBDA(x,SUM(ADD(x,1)))"),
        ("Recursive", "=LAMBDA(x,SUM(Recursive(x)))"),
        ("Returned", "=LAMBDA(x,IF(x,SUM,MAX))"),
        ("Unknown", "=LAMBDA(x,_xleta.SUM(x))"),
        ("TextFormats", "=LAMBDA(x,ARRAYTOTEXT(x,A1:A2))"),
    ] {
        book.options.names.push(super::NamedExpression {
            name: name.into(), expression: expression.into(), sheet: None,
            openformula: None, position: (0,0,0), compiled: None,
        });
    }
    let sheets = vec!["Sheet1".to_owned()];
    let mut work = LIMIT;
    let names = super::formulas::XlsxNames::new(&book.options, &sheets, &mut work).unwrap();
    for name in ["ModeDependent", "Recursive", "Returned", "Unknown", "TextFormats"] {
        let source = format!("ARRAYFORMULA(BYROW(ADD({{1,2;3,4}},1),{name}))");
        let exported = super::formulas::xlsx_variables(false, &source,
            Some((&names, Some(0))), &mut work).unwrap();
        assert_eq!(exported, source);
    }
}
