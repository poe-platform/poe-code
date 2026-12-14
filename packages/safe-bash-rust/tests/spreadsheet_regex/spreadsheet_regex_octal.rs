use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn sheets_octal_escapes_preserve_values_through_json_and_standard_excel() {
    // RE2 2da0056814cf180480a19f5cf811e7e1c054bf6d re2/parse.cc,
    // ParseEscape: consume up to three octal digits; only zero may stand alone.
    for (formula, expected) in [
        (r#"=REGEXMATCH(CHAR(10),"\12")"#, "TRUE"),
        (r#"=REGEXMATCH("a","\0")"#, "FALSE"),
        (r#"=REGEXMATCH("8","^\08$")"#, "FALSE"),
        (r#"=REGEXMATCH("S4","^\1234$")"#, "TRUE"),
        (r#"=REGEXMATCH("ǿ","^\777$")"#, "TRUE"),
        (r#"=REGEXMATCH("AZ","^[\101-\132]+$")"#, "TRUE"),
        (r#"=REGEXMATCH("a"&CHAR(10),"^(a)\12$")"#, "TRUE"),
        (
            r#"=REGEXMATCH("abcdefghijkl"&CHAR(10),"^(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)\12$")"#,
            "TRUE",
        ),
        (r#"=REGEXMATCH("\12","^\Q\12\E$")"#, "TRUE"),
        (r#"=REGEXMATCH("\12","^\\12$")"#, "TRUE"),
        (r#"=REGEXMATCH("\12S","^\Q\12\E\123$")"#, "TRUE"),
        (r#"=REGEXEXTRACT("xS4y","\1234")"#, "S4"),
        (r#"=REGEXREPLACE("SS","\123","x")"#, "xx"),
        (r#"=REGEXMATCH("a","(a)\1")"#, "#VALUE!"),
        (r#"=REGEXMATCH("a","\7")"#, "#VALUE!"),
        (r#"=REGEXMATCH("a","\8")"#, "#VALUE!"),
        (r#"=REGEXMATCH("S","\o{123}")"#, "#VALUE!"),
        (r#"=REGEXTEST("S","\o{123}")"#, "TRUE"),
        (r#"=REGEXEXTRACT("SS","\o{123}",0)"#, "S"),
        (r#"=REGEXREPLACE("SS","\o{123}","x",0)"#, "xx"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for stage in 0..3 {
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "stage {stage}: {formula}"
            );
            if stage < 2 {
                assert_eq!(book.input(0, 0, 0), formula, "JSON keeps authored input");
            }
            book = if stage == 0 {
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
            } else {
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
            };
        }
    }
}

#[test]
fn dynamic_octal_patterns_recalculate_arrays_and_recover_from_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "S"),
            (0, 1, 0, "ǿ"),
            (0, 0, 1, r"\123"),
            (0, 1, 1, r"\777"),
            (
                0,
                0,
                2,
                "=ARRAYFORMULA(IFERROR(REGEXMATCH(A1:A2,B1:B2),\"invalid\"))",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "TRUE");
        current
            .edit(&[(0, 0, 1, r"\o{123}"), (0, 1, 1, r"[\Q\777\E]")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "invalid");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "invalid");
        current
            .edit(&[(0, 0, 1, r"[\123]"), (0, 1, 1, r"[\777]")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "TRUE");
        let before = current.to_json();
        assert!(current.edit(&[(0, 0, 1, r"\123")], 1).is_err());
        assert_eq!(current.to_json(), before);
    }
}

#[test]
fn saved_syntax_helpers_upgrade_without_losing_authored_octal_patterns() {
    // Original expressions from Poe Code 350504f2, before octal translation.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-octal-legacy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |v: &json::Value| {
        let json::Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    let mut legacy = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        legacy
            .edit(&[(0, row, 0, &format!("={}", text(&case[1])))], LIMIT)
            .unwrap();
        let cell = legacy.sheets[0].cells.get_mut(&(row, 0)).unwrap();
        let code = text(&case[2]);
        cell.formula = Some(code.clone());
        cell.openformula = Some(format!("msoxl:={code}"));
    }
    let book = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for current in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, expected) in ["TRUE", "xx", "S4"].iter().enumerate() {
            assert_eq!(
                current.display(0, row, 0, LIMIT).unwrap(),
                *expected,
                "row {row}"
            );
        }
    }
}
