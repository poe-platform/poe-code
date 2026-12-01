use super::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn builtin_function_arguments_calculate_and_survive_excel() {
    let cases = [
        ("=BYROW({1,2;3,4},SUM)", vec!["3", "7"]),
        ("=BYROW({1,2;3,4},_xleta.SUM)", vec!["3", "7"]),
        ("=SCAN(0,{1;2;3},SUM)", vec!["1", "3", "6"]),
        ("=REDUCE(1,{2;3;4},PRODUCT)", vec!["24"]),
        ("=LET(f,SUM,BYROW({1,2;3,4},f))", vec!["3", "7"]),
        (
            "=LET(SUM,LAMBDA(v,MAX(v)),BYROW({1,2;3,4},SUM))",
            vec!["2", "4"],
        ),
        ("=BYROW({1,2;3,4},AVERAGE)", vec!["1.5", "3.5"]),
        ("=BYROW({1,2;3,4},ARRAYTOTEXT)", vec!["1, 2", "3, 4"]),
        ("=BYROW({1,\"\";TRUE,#N/A},COUNT)", vec!["1", "0"]),
        ("=BYROW({1,\"\";TRUE,#N/A},COUNTA)", vec!["2", "2"]),
        ("=BYROW({1,\"\";TRUE,#N/A},SUM)", vec!["1", "#N/A"]),
        ("=BYROW({1,3;2,6},MEDIAN)", vec!["2", "4"]),
        ("=BYROW({1,3;2,6},STDEV.P)", vec!["1", "2"]),
        ("=BYROW({1,3;2,6},VAR.P)", vec!["1", "4"]),
        ("=BYROW({1,1;2,2},MODE.SNGL)", vec!["1", "2"]),
        ("=BYROW({\"a\",\"b\";\"c\",\"d\"},CONCAT)", vec!["ab", "cd"]),
        ("=BYROW({TRUE,FALSE;TRUE,TRUE},AND)", vec!["FALSE", "TRUE"]),
        ("=BYROW({TRUE,FALSE;FALSE,FALSE},OR)", vec!["TRUE", "FALSE"]),
        ("=MAP({2;4},{4;8},PERCENTOF)", vec!["0.5", "0.5"]),
        ("=BYROW({1,2;3,4},PERCENTOF)", vec!["#VALUE!"]),
        ("=LET(offset,100,f,SUM,f({1;2;3})+offset)", vec!["106"]),
        ("=LET(SUM,7,SUM)", vec!["7"]),
        ("=SUM(1,2)", vec!["3"]),
        ("=SUM", vec!["#CALC!"]),
        ("=BYROW({1,2;3,4},\"SUM\")", vec!["#VALUE!"]),
        ("=BYROW({1,2;3,4},MissingFunction)", vec!["#NAME?"]),
        ("=BYROW({1,2;3,4},LAMBDA(x,y,SUM(x,y)))", vec!["#VALUE!"]),
    ];
    let mut book = Spreadsheet::new();
    for (column, (formula, _)) in cases.iter().enumerate() {
        book.edit(&[(0, 0, column, formula)], LIMIT).unwrap();
    }
    for cycle in 0..3 {
        for (column, (formula, values)) in cases.iter().enumerate() {
            for (row, expected) in values.iter().enumerate() {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    *expected,
                    "{formula}, cycle {cycle}, row {row}"
                );
            }
        }
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}

#[test]
fn workbook_and_sheet_names_shadow_bare_functions_but_not_excel_tokens() {
    use super::NamedExpression;
    let mut book = Spreadsheet::new();
    book.add_sheet("Other").unwrap();
    for (sheet, expression) in [(None, "=LAMBDA(v,MAX(v))"), (Some(1), "=LAMBDA(v,MIN(v))")] {
        book.options.names.push(NamedExpression {
            name: "SUM".into(),
            expression: expression.into(),
            sheet,
            openformula: None,
            position: (sheet.unwrap_or(0), 0, 0),
            compiled: None,
        });
    }
    for sheet in 0..2 {
        book.edit(
            &[
                (sheet, 0, 0, "=BYROW({1,2;3,4},SUM)"),
                (sheet, 0, 1, "=BYROW({1,2;3,4},_xleta.SUM)"),
            ],
            LIMIT,
        )
        .unwrap();
    }
    for cycle in 0..3 {
        for (sheet, values) in [(0, ["2", "4"]), (1, ["1", "3"])] {
            for (row, value) in values.iter().enumerate() {
                assert_eq!(
                    book.display(sheet, row, 0, LIMIT).unwrap(),
                    *value,
                    "cycle {cycle}"
                );
                assert_eq!(
                    book.display(sheet, row, 1, LIMIT).unwrap(),
                    ["3", "7"][row],
                    "cycle {cycle}, sheet {sheet}, cell {:?}",
                    book.cell(sheet, 0, 1).and_then(|c| c.formula.clone())
                );
            }
        }
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}

#[test]
fn defined_callbacks_and_nested_lambdas_survive_excel() {
    use super::NamedExpression;
    let mut book = Spreadsheet::new();
    for (name, expression) in [
        ("Total", "=SUM"),
        ("Summaries", "=LAMBDA(data,BYROW(data,SUM))"),
    ] {
        book.options.names.push(NamedExpression {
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
            (0, 0, 0, "=BYROW({1,2;3,4},Total)"),
            (0, 0, 1, "=Summaries({1,2;3,4})"),
        ],
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        for column in 0..2 {
            assert_eq!(
                book.display(0, 0, column, LIMIT).unwrap(),
                "3",
                "cycle {cycle}"
            );
            assert_eq!(
                book.display(0, 1, column, LIMIT).unwrap(),
                "7",
                "cycle {cycle}"
            );
        }
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    }
}

#[test]
fn function_arguments_export_excel_tokens_in_cells_and_names() {
    use super::NamedExpression;
    use crate::commands::structured::read_office_archive;
    let mut book = Spreadsheet::new();
    book.options.names.push(NamedExpression {
        name: "Total".into(),
        expression: "=SUM".into(),
        sheet: None,
        openformula: None,
        position: (0, 0, 0),
        compiled: None,
    });
    book.edit(
        &[
            (0, 0, 0, "=BYROW({1,2;3,4},SUM)"),
            (0, 0, 1, "=LET(SUM,LAMBDA(v,MAX(v)),BYROW({1,2;3,4},SUM))"),
            (0, 0, 2, "=BYROW({1,2;3,4},Total)"),
        ],
        LIMIT,
    )
    .unwrap();
    let archive = read_office_archive(&book.export_xlsx(LIMIT).unwrap());
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    assert!(
        sheet.contains(">_xlfn.BYROW({1,2;3,4},_xleta.SUM)</f>"),
        "{sheet}"
    );
    assert!(
        sheet.contains("_xlfn.BYROW({1,2;3,4},_xlpm.SUM))</f>"),
        "{sheet}"
    );
    assert!(
        sheet.contains(">_xlfn.BYROW({1,2;3,4},Total)</f>"),
        "{sheet}"
    );
    let names = std::str::from_utf8(&archive["xl/workbook.xml"]).unwrap();
    assert!(names.contains(">_xleta.SUM</definedName>"), "{names}");
}

#[test]
fn groupby_exports_standard_excel_formula_tokens() {
    use crate::commands::structured::read_office_archive;
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=GROUPBY({1;1;2},{2;3;4},SUM,0,0)")], LIMIT)
        .unwrap();
    let archive = read_office_archive(&book.export_xlsx(LIMIT).unwrap());
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    assert!(
        sheet.contains(">_xlfn.GROUPBY({1;1;2},{2;3;4},_xleta.SUM,0,0)</f>"),
        "{sheet}"
    );
}

#[test]
fn builtin_callback_factories_return_functions_without_losing_their_own_arity() {
    for (formula, expected) in [
        ("=LAMBDA(x,SUM)(0)({1;2})", "3"),
        ("=LAMBDA(SUM)()({1;2})", "3"),
        ("=LAMBDA(SUM)(1)", "#VALUE!"),
        ("=LAMBDA(x,SUM)()", "#VALUE!"),
        ("=LAMBDA(x,SUM)(1,2)", "#VALUE!"),
        ("=LET(factory,LAMBDA(x,SUM),f,factory(0),f({1;2}))", "3"),
        ("=BYROW({1,2},LAMBDA(x,SUM))", "#CALC!"),
        ("=LAMBDA(x,PERCENTOF)(0)(2,4)", "0.5"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0,0,0,formula)], LIMIT).unwrap();
        for cycle in 0..3 {
            assert_eq!(book.display(0,0,0,LIMIT).unwrap(), expected, "{formula}, cycle {cycle}");
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}
