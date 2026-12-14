use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn sheets_replacements_do_not_retry_nonempty_alternatives_after_empty_matches() {
    for (subject, pattern, replacement, expected) in [
        ("aaa", "a*?", "x", "xaxaxax"),
        ("aba", "a??", "x", "xaxbxax"),
        ("ab", "|a", "x", "xaxbx"),
        ("ab", "(?:|a|b)", "x", "xaxbx"),
        ("😀a", "a*?", "x", "x😀xax"),
        ("ab", "(a*?)", "[$1]", "[]a[]b[]"),
        ("ab", "(?P<x>a*?)", "[$1]", "[]a[]b[]"),
        ("ab", "(?i)a*?", "x", "xaxbx"),
        ("ab", "(?U)a*", "x", "xaxbx"),
        ("", "a*?", "x", "x"),
        ("abc", "", "x", "xaxbxcx"),
        ("ab", r"\Qab", "x", "x"),
        ("ab", r"\Q\E|a", "x", "xaxbx"),
        ("a", r"\", "x", "#VALUE!"),
        ("a", "(", "x", "#VALUE!"),
        ("a", "[", "x", "#VALUE!"),
        ("aaa", "(a+)", "$1$1", "aaaaaa"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, &format!("'{subject}")),
                (0, 0, 1, &format!("'{pattern}")),
                (0, 0, 2, &format!("'{replacement}")),
                (0, 0, 3, "=REGEXREPLACE(A1,B1,C1)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            assert_eq!(
                book.display(0, 0, 3, LIMIT).unwrap(),
                expected,
                "{stage}: {pattern:?} on {subject:?}"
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
fn explicit_excel_replacements_keep_pcre_empty_match_iteration() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=REGEXREPLACE("aaa","a*?","x",0)"#, "xxxxxxx"),
        (r#"=REGEXREPLACE("ab","|a","x",0)"#, "xxxbx"),
        (r#"=REGEXREPLACE("aaa","a*","x",0)"#, "xx"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn re2_lazy_replacement_reference_and_issue104_survive_json_and_excel() {
    use mcp_protocol_rust::json;
    // RE2 5723bb8950318135ed9cf4fc76bed988a087f536 GlobalReplace reference
    // results plus all three original re2_test.cc Issue104 cases.
    // BSD-3-Clause, LICENSE.RE2. Capture syntax is converted from \\1 to $1.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-lazy-replacement.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |v: &json::Value| {
        let json::Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        book.edit(
            &[
                (0, row, 0, &format!("'{}", text(&case[0]))),
                (0, row, 1, &format!("'{}", text(&case[1]))),
                (0, row, 2, &format!("'{}", text(&case[2]))),
                (
                    0,
                    row,
                    3,
                    &format!("=REGEXREPLACE(A{},B{},C{})", row + 1, row + 1, row + 1),
                ),
            ],
            LIMIT,
        )
        .unwrap();
    }
    for stage in 0..3 {
        for (row, case) in cases.iter().enumerate() {
            let json::Value::Array(case) = case else {
                panic!()
            };
            assert_eq!(
                book.display(0, row, 3, LIMIT).unwrap(),
                text(&case[3]),
                "{stage}: case {row}"
            );
        }
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}

#[test]
fn saved_named_helpers_upgrade_replacements_without_changing_authored_input() {
    use mcp_protocol_rust::json;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-global-legacy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let json::Value::Array(case) = &cases[0] else {
        panic!()
    };
    let text = |v: &json::Value| {
        let json::Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    let mut legacy = Spreadsheet::new();
    legacy
        .edit(&[(0, 0, 0, &format!("={}", text(&case[0])))], LIMIT)
        .unwrap();
    let cell = legacy.sheets[0].cells.get_mut(&(0, 0)).unwrap();
    cell.formula = Some(text(&case[1]));
    cell.openformula = Some(format!("msoxl:={}", text(&case[1])));
    let current = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    assert_eq!(current.input(0, 0, 0), format!("={}", text(&case[0])));
    for book in [
        &current,
        &Spreadsheet::import_xlsx(&current.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "xaxbx");
        assert!(
            book.sheets[0].cells[&(0, 0)]
                .formula
                .as_ref()
                .unwrap()
                .len()
                < 8192
        );
    }
}

#[test]
fn lazy_replacement_arrays_preserve_errors_and_recalculate_dynamic_patterns() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "aaa"),
            (0, 1, 0, "bb"),
            (0, 0, 1, "a*?"),
            (0, 1, 1, "|b"),
            (0, 0, 2, "=ARRAYFORMULA(REGEXREPLACE(A1:A2,B1:B2,\"x\"))"),
            (0, 3, 0, r#"=REGEXEXTRACT("a","(a?)*")"#),
            (0, 4, 0, r#"=REGEXREPLACE(12,".*?","x")"#),
            (0, 5, 0, r#"=IFERROR(REGEXREPLACE("a","[","x"),"invalid")"#),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, col, want) in [
            (0, 2, "xaxaxax"),
            (1, 2, "xbxbx"),
            (3, 0, "a"),
            (4, 0, "#VALUE!"),
            (5, 0, "invalid"),
        ] {
            assert_eq!(current.display(0, row, col, LIMIT).unwrap(), want);
        }
        current.edit(&[(0, 1, 1, "[")], LIMIT).unwrap();
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "#VALUE!");
        current.edit(&[(0, 1, 1, "(?P<1>b*?)")], LIMIT).unwrap();
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "xbxbx");
        let saved = current.to_json();
        assert!(current.edit(&[(0, 1, 1, "b+")], 1).is_err());
        assert_eq!(current.to_json(), saved);
    }
}
