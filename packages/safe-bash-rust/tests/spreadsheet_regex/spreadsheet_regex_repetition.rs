use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn original_re2_nested_repetition_and_count_errors_survive_json_and_excel() {
    // All four nested_tests and all five count-related badtests from RE2
    // 2da0056814cf180480a19f5cf811e7e1c054bf6d re2/testing/parse_test.cc.
    // Patterns unchanged; matching lengths follow their expected rep ASTs.
    // BSD-3-Clause, LICENSE.RE2.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-repetition.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 9);
    for case in cases {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let (json::Value::String(pattern), json::Value::Number(count), json::Value::Bool(valid)) =
            (&case[0], &case[1], &case[2])
        else {
            panic!()
        };
        let pattern = String::from_utf16(pattern).unwrap();
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, &format!("'{}", "x".repeat(*count as usize))),
                (0, 0, 1, &pattern),
                (0, 0, 2, "=REGEXMATCH(A1,B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            assert_eq!(
                book.display(0, 0, 2, LIMIT).unwrap(),
                if *valid { "TRUE" } else { "#VALUE!" },
                "stage {stage}: {pattern}"
            );
            if stage == 0 {
                book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            }
            if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn malformed_counts_are_literal_but_excessive_valid_counts_are_errors() {
    for (formula, expected) in [
        (r#"=REGEXMATCH("a{01}","^a{01}$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{,2}","^a{,2}$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{1,02}","^a{1,02}$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{1000000000}","^a{1000000000}$")"#, "TRUE"),
        (
            r#"=REGEXMATCH("a{999999999999999999999999}","^a{999999999999999999999999}$")"#,
            "TRUE",
        ),
        (r#"=REGEXMATCH("a{ 2 }","^a{ 2 }$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{}","^a{}$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{2","^a{2$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{{","^a{{2}$")"#, "TRUE"),
        (r#"=REGEXMATCH("a{01}}","^a{01}+$")"#, "TRUE"),
        (r#"=REGEXEXTRACT("a{,2}","a{,2}")"#, "a{,2}"),
        (r#"=REGEXREPLACE("a{01}a{01}","a{01}","x")"#, "xx"),
        (r#"=REGEXMATCH(REPT("a",1000),"^a{1000}$")"#, "TRUE"),
        (r#"=REGEXMATCH(REPT("a",1001),"a{1001}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","a{1001,}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","a{0,1001}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","a{999999999}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","(a{20}){51}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","((a{1000}){0}){2}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("x","(a{10}|b{1000}){2}")"#, "#VALUE!"),
        (r#"=REGEXMATCH(REPT("a",1000),"^(a{20}){50}$")"#, "TRUE"),
        (
            r#"=REGEXMATCH(REPT("a",1000)&"bb","^(a{1000})b{2}$")"#,
            "TRUE",
        ),
        (r#"=REGEXMATCH("{1001}","\Q{1001}\E")"#, "TRUE"),
        (r#"=REGEXMATCH("{","[a{1001}]")"#, "TRUE"),
        (r#"=REGEXMATCH(CHAR(1),"\x{00000001}")"#, "TRUE"),
        (r#"=REGEXMATCH("SS","\123{2}")"#, "TRUE"),
        (r#"=REGEXMATCH("\{01}","^\\{01}$")"#, "TRUE"),
        (r#"=REGEXMATCH("","(?:){1000}")"#, "TRUE"),
        (r#"=REGEXMATCH("","(){1000}")"#, "TRUE"),
        (r#"=REGEXMATCH("a","a{2}{3}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("a","a*{2}")"#, "#VALUE!"),
        (r#"=REGEXMATCH("a","a{2}?{3}")"#, "#VALUE!"),
        (r#"=REGEXTEST("","(?:){1000}")"#, "TRUE"),
        (r#"=REGEXTEST("a","a{01}")"#, "TRUE"),
        (r#"=REGEXTEST(REPT("a",1001),"a{1001}")"#, "TRUE"),
        (r#"=REGEXEXTRACT("aa","a{01}",0)"#, "a"),
        (r#"=REGEXREPLACE("aa","a{01}","x",0)"#, "xx"),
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
                assert_eq!(book.input(0, 0, 0), formula);
            }
            if stage == 0 {
                book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            }
            if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn dynamic_counts_preserve_array_errors_captures_and_recovery() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "a{01}"),
            (0, 1, 0, "aabb"),
            (0, 0, 1, "a{01}"),
            (0, 1, 1, "(a{2})(b{2})"),
            (
                0,
                0,
                2,
                "=ARRAYFORMULA(IFERROR(REGEXMATCH(A1:A2,B1:B2),\"invalid\"))",
            ),
            (0, 0, 3, "=ARRAYFORMULA(REGEXEXTRACT(A1:A2,B1:B2))"),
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
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), "a{01}");
        assert_eq!(current.display(0, 1, 3, LIMIT).unwrap(), "aa");
        assert_eq!(current.display(0, 1, 4, LIMIT).unwrap(), "bb");
        current
            .edit(&[(0, 0, 1, "a{1001}"), (0, 1, 1, "(a{1000}){2}")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "invalid");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "invalid");
        current
            .edit(&[(0, 0, 1, "a{01}"), (0, 1, 1, "(a{2})(b{2})")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.display(0, 1, 4, LIMIT).unwrap(), "bb");
        let before = current.to_json();
        assert!(current.edit(&[(0, 0, 1, "a{1001}")], 1).is_err());
        assert_eq!(current.to_json(), before);
    }
}

#[test]
fn saved_octal_helpers_upgrade_repetition_without_changing_authored_input() {
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-repetition-legacy.json"),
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
        for (row, want) in ["TRUE", "#VALUE!", "a{,2}"].iter().enumerate() {
            assert_eq!(
                current.display(0, row, 0, LIMIT).unwrap(),
                *want,
                "row {row}"
            );
        }
    }
}

#[test]
fn repetition_checks_preserve_scalar_and_array_result_types() {
    for (formula, expected) in [
        ("=TYPE(REGEXMATCH(\"a\",\"a\"))", "4"),
        ("=TYPE(REGEXMATCH(\"a\",{\"a\"}))", "64"),
        ("=SUM(REGEXMATCH(\"a\",\"a\"))", "1"),
        ("=SUM(REGEXMATCH(\"a\",{\"a\"}))", "0"),
        ("=TYPE(REGEXEXTRACT(\"ab\",\"(a)(b)\"))", "64"),
        ("=COLUMNS(REGEXEXTRACT(\"ab\",\"(a)(b)\"))", "2"),
        ("=TYPE(REGEXREPLACE(\"a\",\"a\",\"b\"))", "2"),
        ("=TYPE(REGEXREPLACE(\"a\",{\"a\"},\"b\"))", "64"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for stage in 0..3 {
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "stage {stage}: {formula}"
            );
            if stage == 0 {
                book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            }
            if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}
