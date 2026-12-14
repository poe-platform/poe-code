use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn re2_invalid_operators_remain_errors_through_json_and_excel() {
    // Unchanged only_posix and LookAround/ErrorArgs patterns from RE2
    // 2da0056814cf180480a19f5cf811e7e1c054bf6d, re2/testing/parse_test.cc.
    // BSD-3-Clause, LICENSE.RE2. These are invalid with RE2 Perl syntax.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-invalid-operators.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 9);
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::String(s) = case else {
            panic!()
        };
        let pattern = String::from_utf16(s).unwrap();
        book.edit(
            &[
                (0, row, 0, &pattern),
                (0, row, 1, &format!("=REGEXMATCH(\"fooaa\",A{})", row + 1)),
                (0, row, 2, &format!("=REGEXEXTRACT(\"fooaa\",A{})", row + 1)),
                (
                    0,
                    row,
                    3,
                    &format!("=REGEXREPLACE(\"fooaa\",A{},\"x\")", row + 1),
                ),
            ],
            LIMIT,
        )
        .unwrap();
    }
    for stage in 0..3 {
        for row in 0..cases.len() {
            for column in 1..=3 {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    "#VALUE!",
                    "stage {stage}, case {row}, column {column}"
                );
            }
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
fn pcre_only_syntax_is_rejected_before_translation_but_excel_modes_still_work() {
    for (subject, pattern, excel) in [
        ("aa", r"(a)\1", "TRUE"),
        ("aa", r"(?<a>a)\k<a>", "TRUE"),
        ("aa", r"(?P<a>a)(?P=a)", "TRUE"),
        ("ab", r"a(?=b)", "TRUE"),
        ("ab", r"(?<=a)b", "TRUE"),
        ("ab", r"a(?!c)", "TRUE"),
        ("ab", r"(?<!c)b", "TRUE"),
        ("a", r"(?>a)", "TRUE"),
        ("a", r"(?#comment)a", "TRUE"),
        ("a", r"(?x) a", "TRUE"),
        ("a", r"(?u)a", "TRUE"),
        ("a", r"a++", "TRUE"),
        ("a", r"a*+", "TRUE"),
        ("a", r"a?+", "TRUE"),
        ("aa", r"a{2}+", "TRUE"),
        (" ", r"\h", "TRUE"),
        ("a", r"\H", "TRUE"),
        ("\u{1b}", r"\e", "TRUE"),
        ("a", r"\x61\K", "TRUE"),
        ("a", r"\Ga", "TRUE"),
        ("a", r"a\Z", "TRUE"),
        ("a", r"\u0061", "TRUE"),
        ("a", r"\U00000061", "TRUE"),
        ("\u{8}", r"[\b]", "TRUE"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, subject),
                (0, 0, 1, pattern),
                (0, 0, 2, "=REGEXMATCH(A1,B1)"),
                (0, 0, 3, "=REGEXTEST(A1,B1)"),
                (0, 0, 4, "=IFERROR(REGEXMATCH(A1,B1),\"invalid\")"),
            ],
            LIMIT,
        )
        .unwrap();
        for current in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(
                current.display(0, 0, 2, LIMIT).unwrap(),
                "#VALUE!",
                "{pattern}"
            );
            assert_eq!(
                current.display(0, 0, 3, LIMIT).unwrap(),
                excel,
                "Excel {pattern}"
            );
            assert_eq!(
                current.display(0, 0, 4, LIMIT).unwrap(),
                "invalid",
                "{pattern}"
            );
        }
    }
}

#[test]
fn invalid_escapes_after_quotes_and_classes_are_still_rejected() {
    for pattern in [
        r"[\B]",
        r"[\A]",
        r"[\C]",
        r"[\z]",
        r"[\Q\h\E]",
        r"[\Q]\b\E]",
        r"\8",
        r"\9",
        r"\é",
        r"\E",
        r"\F",
        r"\q",
        r"a???",
        r"[[:alpha:]\b]",
        r"[\Q]\E\b]",
    ] {
        for prefix in [
            "",
            r"\Q(?=foo)\E",
            r"[[]",
            r"[]a]",
            r"[[:alpha:]]",
            r"\\",
            r"[^\Q]\E]",
        ] {
            let mut book = Spreadsheet::new();
            book.edit(
                &[
                    (0, 0, 0, &format!("{prefix}{pattern}")),
                    (0, 0, 1, "=REGEXMATCH(\"abc\",A1)"),
                ],
                LIMIT,
            )
            .unwrap();
            assert_eq!(
                book.display(0, 0, 1, LIMIT).unwrap(),
                "#VALUE!",
                "{prefix}{pattern}"
            );
            let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            assert_eq!(
                excel.display(0, 0, 1, LIMIT).unwrap(),
                "#VALUE!",
                "Excel {prefix}{pattern}"
            );
        }
    }
}

#[test]
fn quoted_and_class_literals_are_not_mistaken_for_operators() {
    for (subject, pattern) in [
        ("(?=foo)", r"\Q(?=foo)\E"),
        ("(?=foo)", r"\(\?=foo\)"),
        ("(?=foo)", r"\Q(?=foo)"),
        ("=", r"[(?=)]"),
        ("+", r"[a++]"),
        ("\\1", r"\Q\1\E"),
        ("\\1", r"\\1"),
        ("\\h", r"\Q\h\E"),
        ("a", r"(?i-m:a)"),
        ("a", r"(?P<name>a)"),
        ("a", r"(?<name>a)"),
        ("a", r"(?U)a+?"),
        ("a", r"a??"),
        ("aa", r"a{2}?"),
        ("éalphaβ", r"\b\w+\b"),
        ("é", r"[\W]"),
        ("_", r"\_"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, subject),
                (0, 0, 1, pattern),
                (0, 0, 2, "=REGEXMATCH(A1,B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "TRUE", "{pattern}");
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            excel.display(0, 0, 2, LIMIT).unwrap(),
            "TRUE",
            "Excel {pattern}"
        );
    }
}

#[test]
fn invalid_pattern_edits_recalculate_arrays_and_recover_without_losing_formulas() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "ab"),
            (0, 1, 0, "aa"),
            (0, 0, 1, r"a(?=b)"),
            (0, 1, 1, r"(a)\1"),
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
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "invalid");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "invalid");
        current
            .edit(&[(0, 0, 1, "a[b]"), (0, 1, 1, "a+")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "TRUE");
        let before = current.to_json();
        assert!(current.edit(&[(0, 0, 1, "(a)\\1")], 1).is_err());
        assert_eq!(current.to_json(), before);
    }
}

#[test]
fn old_sheets_helpers_upgrade_without_changing_explicit_excel_formulas() {
    // Original expressions from Poe Code 46c8603f, before syntax validation.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-syntax-legacy.json"),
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
    legacy
        .edit(&[(0, 3, 0, r#"=REGEXTEST("aa","(a)\1")"#)], LIMIT)
        .unwrap();
    let book = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for current in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for row in 0..3 {
            assert_eq!(current.display(0, row, 0, LIMIT).unwrap(), "#VALUE!");
        }
        assert_eq!(current.display(0, 3, 0, LIMIT).unwrap(), "TRUE");
    }
}
