use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 128 * 1024 * 1024;

// Sheets documents text input for all three regex functions. Numbers require
// explicit conversion: https://support.google.com/docs/answer/3098244
// https://support.google.com/docs/answer/3098292
// https://support.google.com/docs/answer/3098245
#[test]
fn sheets_regex_requires_text_but_preserves_blanks_errors_and_explicit_conversion() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=REGEXMATCH(123,"[0-9]+")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT(123,"[0-9]+")"#, "#VALUE!"),
        (r#"=REGEXREPLACE(123,"[0-9]","x")"#, "#VALUE!"),
        (r#"=REGEXMATCH(TRUE,"TRUE")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT(FALSE,"FALSE")"#, "#VALUE!"),
        (r#"=REGEXREPLACE(TRUE,"TRUE","yes")"#, "#VALUE!"),
        (r#"=REGEXMATCH(TEXT(123,"0000"),"^0123$")"#, "TRUE"),
        (r#"=REGEXEXTRACT(123&"","[0-9]+")"#, "123"),
        (r#"=REGEXREPLACE(TEXT(123,"0000"),"[0-9]","x")"#, "xxxx"),
        (r#"=REGEXMATCH(Z1,"^$")"#, "TRUE"),
        (r#"=REGEXEXTRACT(Z1,".*")"#, ""),
        (r#"=REGEXREPLACE(Z1,"^$","blank")"#, "blank"),
        (r#"=REGEXMATCH(NA(),".")"#, "#N/A"),
        (r#"=REGEXEXTRACT(1/0,".")"#, "#DIV/0!"),
        (r#"=REGEXREPLACE(#REF!,".","x")"#, "#REF!"),
        (r#"=REGEXTEST(123,"[0-9]+")"#, "TRUE"),
        (r#"=_xlfn.REGEXEXTRACT(123,"[0-9]+")"#, "123"),
        (r#"=_xlfn.REGEXREPLACE(123,"[0-9]","x")"#, "xxx"),
        (r#"=REGEXEXTRACT(123,"[0-9]+",0)"#, "123"),
        (r#"=REGEXREPLACE(123,"[0-9]","x",1)"#, "x23"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
        for part in &mut parts {
            if part.name.ends_with(".xml") {
                part.content = String::from_utf8(part.content.clone())
                    .unwrap()
                    .replace("ssc:openformula=", "ssc:ignored=")
                    .into_bytes();
            }
        }
        let excel = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        for reopened in [&json, &excel] {
            assert_eq!(
                reopened.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "reopened {formula}"
            );
        }
    }
}

#[test]
fn sheets_regex_checks_each_array_value_and_preserves_capture_shape() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "12"),
            (0, 1, 0, "'012"),
            (0, 2, 0, "TRUE"),
            (0, 4, 0, "=NA()"),
            (0, 5, 0, "item-003"),
            (0, 0, 2, r#"=ARRAYFORMULA(REGEXMATCH(A1:A6,"[0-9]+"))"#),
            (
                0,
                0,
                3,
                r#"=ARRAYFORMULA(REGEXREPLACE(A1:A6,"[0-9]+","x"))"#,
            ),
            (
                0,
                0,
                4,
                r#"=ARRAYFORMULA(REGEXEXTRACT(A1:A6,"([a-z]*)-?([0-9]+)"))"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, expected) in [
        ["#VALUE!", "#VALUE!", "#VALUE!", ""],
        ["TRUE", "x", "", "012"],
        ["#VALUE!", "#VALUE!", "#VALUE!", ""],
        ["FALSE", "", "#N/A", ""],
        ["#N/A", "#N/A", "#N/A", ""],
        ["TRUE", "item-x", "item", "003"],
    ]
    .into_iter()
    .enumerate()
    {
        for (column, text) in expected.into_iter().enumerate() {
            assert_eq!(
                book.display(0, row, column + 2, LIMIT).unwrap(),
                text,
                "row {row} column {column}"
            );
        }
    }
}

#[test]
fn regex_input_helpers_keep_authored_bindings_and_previously_saved_behavior() {
    let mut book = Spreadsheet::new();
    for formula in [
        r#"=LET(IF,LAMBDA(x,y,z,99),REGEXMATCH(123,"."))"#,
        r#"=LET(ISNUMBER,LAMBDA(x,FALSE),REGEXEXTRACT(123,"."))"#,
        r#"=LET(ISLOGICAL,LAMBDA(x,FALSE),REGEXREPLACE(TRUE,".","x"))"#,
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 0, LIMIT).unwrap(),
            "#VALUE!",
            "{formula}"
        );
    }
    for formula in [
        r#"=LET(REGEXMATCH,LAMBDA(x,y,99),REGEXMATCH(123,"."))"#,
        r#"=LAMBDA(REGEXEXTRACT,REGEXEXTRACT(123,"."))(LAMBDA(x,y,99))"#,
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "99", "{formula}");
    }
    let cell = book.sheets[0].cells.get_mut(&(0, 0)).unwrap();
    cell.formula = Some(r#"_xlfn.REGEXTEST(123,"[0-9]+")"#.into());
    cell.openformula = Some(r#"msoxl:=_xlfn.REGEXTEST(123,"[0-9]+")"#.into());
    cell.formula_display = None;
    let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 0, LIMIT).unwrap(), "TRUE");
}
