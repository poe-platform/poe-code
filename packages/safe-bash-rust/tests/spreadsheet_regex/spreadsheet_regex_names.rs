use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn sheets_named_captures_preserve_numbering_and_re2_names_through_excel() {
    // Also reuse the unchanged patterns from RE2 re2_test.cc NamedGroups,
    // CapturedGroupTest and CapturingGroupNames (same revision/license below).
    for (pattern, subject, expected) in [
        ("(hello world)", "hello world", vec!["hello world"]),
        (
            "(?P<A>expr(?P<B>expr)(?P<C>expr))((expr)(?P<D>expr))",
            "exprexprexprexprexpr",
            vec!["exprexprexpr", "expr", "expr", "exprexpr", "expr", "expr"],
        ),
        (
            "directions from (?P<S>.*) to (?P<D>.*)",
            "directions from mountain view to san jose",
            vec!["mountain view", "san jose"],
        ),
        (
            "((abc)(?P<G2>)|((e+)(?P<G2>.*)(?P<G1>u+)))",
            "abc",
            vec!["abc", "abc", "", "", "", "", ""],
        ),
        (
            "((abc)(?P<G2>)|((e+)(?P<G2>.*)(?P<G1>u+)))",
            "euu",
            vec!["euu", "", "", "euu", "e", "u", "u"],
        ),
        ("(?P<x>a)(?P<x>b)", "ab", vec!["a", "b"]),
        ("(?P<1>a)(?<1>b)", "ab", vec!["a", "b"]),
        ("(?P<̀>a)", "a", vec!["a"]),
        ("(?<a²>a)", "a", vec!["#VALUE!"]),
        ("(?P<😀>a)", "a", vec!["#VALUE!"]),
        ("(?P<x-y>a)", "a", vec!["#VALUE!"]),
        ("(?P<1>a)(?i){2}(?P<1>b)?", "aa", vec!["a", ""]),
        (r"\Q(?P<1>a)\E", "(?P<1>a)", vec!["(?P<1>a)"]),
        (r"\Q(?P<a b>a)\E", "(?P<a b>a)", vec!["(?P<a b>a)"]),
        (r"[(?P<1>a)]", "1", vec!["1"]),
        (r"\(\?P<1>a\)", "(?P<1>a)", vec!["(?P<1>a)"]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, &format!("'{subject}")),
                (0, 0, 1, &format!("'{pattern}")),
                (0, 0, 2, "=REGEXEXTRACT(A1,B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            for (col, value) in expected.iter().enumerate() {
                assert_eq!(
                    book.display(0, 0, 2 + col, LIMIT).unwrap(),
                    *value,
                    "{stage}: {pattern}"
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
}

#[test]
fn original_re2_named_capture_parse_cases_survive_json_and_excel() {
    use mcp_protocol_rust::json;
    // All four named-capture parse cases and ten named-capture errors from
    // RE2 2da0056814cf180480a19f5cf811e7e1c054bf6d parse_test.cc.
    // BSD-3-Clause, LICENSE.RE2. Patterns are unchanged.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-named-captures.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let mut book = Spreadsheet::new();
    let mut expected = Vec::new();
    for case in cases {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let json::Value::String(pattern) = &case[0] else {
            panic!()
        };
        let pattern = String::from_utf16(pattern).unwrap();
        let json::Value::Bool(valid) = case[1] else {
            panic!()
        };
        let row = expected.len();
        let n = row + 1;
        book.edit(
            &[
                (0, row, 0, &format!("'{pattern}")),
                (0, row, 1, &format!("=REGEXMATCH(\"a\",A{n})")),
            ],
            LIMIT,
        )
        .unwrap();
        expected.push(if valid { "TRUE" } else { "#VALUE!" });
    }
    for current in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, want) in expected.iter().enumerate() {
            assert_eq!(
                current.display(0, row, 1, LIMIT).unwrap(),
                *want,
                "upstream case {row}"
            );
        }
    }
}

#[test]
fn capture_names_follow_re2_unicode_categories_without_normalization_or_length_caps() {
    // RE2 IsValidCaptureName permits Lu/Ll/Lt/Lm/Lo/Nl/Mn/Mc/Nd/Pc anywhere.
    // It intentionally omits Python's leading-character restriction and NFKC.
    let names = [
        ("Δ", true),
        ("é", true),
        ("ǅ", true),
        ("ʰ", true),
        ("中", true),
        ("Ⅰ", true),
        ("̀", true),
        ("ः", true),
        ("٠", true),
        ("＿", true),
        ("a²", false),
        ("a⃝", false),
        ("a\u{200c}", false),
        ("a\u{e000}", false),
        ("a\u{378}", false),
        ("a$", false),
        ("a+", false),
        ("a😀", false),
        ("a ", false),
        ("a\n", false),
        ("a\u{2028}", false),
    ];
    let mut book = Spreadsheet::new();
    for (row, (name, _)) in names.iter().enumerate() {
        let n = row + 1;
        book.edit(
            &[
                (0, row, 0, &format!("'(?P<{name}>a)")),
                (0, row, 1, &format!("=REGEXEXTRACT(\"a\",A{n})")),
            ],
            LIMIT,
        )
        .unwrap();
    }
    let long_name = "a".repeat(400);
    book.edit(
        &[
            (0, 25, 0, &format!("'(?P<{long_name}>a)")),
            (0, 25, 1, "=REGEXEXTRACT(\"a\",A26)"),
            (
                0,
                26,
                0,
                "=REGEXREPLACE(\"ab\",\"(?P<é>a)(?P<é>b)\",\"$2$1\")",
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for current in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, (_, valid)) in names.iter().enumerate() {
            assert_eq!(
                current.display(0, row, 1, LIMIT).unwrap(),
                if *valid { "a" } else { "#VALUE!" },
                "name {:?}",
                names[row].0
            );
        }
        assert_eq!(current.display(0, 25, 1, LIMIT).unwrap(), "a");
        assert_eq!(current.display(0, 26, 0, LIMIT).unwrap(), "ba");
    }
}

#[test]
fn saved_repetition_helpers_upgrade_names_without_changing_authored_input() {
    use mcp_protocol_rust::json;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-names-legacy.json"),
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
            .edit(&[(0, row, 0, &format!("={}", text(&case[0])))], LIMIT)
            .unwrap();
        let cell = legacy.sheets[0].cells.get_mut(&(row, 0)).unwrap();
        let old = text(&case[1]);
        cell.formula = Some(old.clone());
        cell.openformula = Some(format!("msoxl:={old}"));
    }
    let current = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        assert_eq!(current.input(0, row, 0), format!("={}", text(&case[0])));
        assert!(
            current.sheets[0].cells[&(row, 0)]
                .formula
                .as_ref()
                .unwrap()
                .len()
                < 8192
        );
    }
    for book in [
        &current,
        &Spreadsheet::import_xlsx(&current.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, want) in ["TRUE", "ba", "a"].iter().enumerate() {
            assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), *want);
        }
        assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "b");
    }
}

#[test]
fn named_pattern_arrays_preserve_captures_error_recovery_and_excel_dialect() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "ab"),
            (0, 1, 0, "aa"),
            (0, 0, 1, "(?P<x>a)(?P<x>b)"),
            (0, 1, 1, "(?P<1>a)(?<1>a)"),
            (0, 0, 2, "=ARRAYFORMULA(REGEXEXTRACT(A1:A2,B1:B2))"),
            (0, 3, 0, "=REGEXTEST(\"ab\",B1)"),
            (0, 4, 0, "=REGEXTEST(\"aa\",B2)"),
            (0, 5, 0, "=TYPE(REGEXMATCH(\"a\",\"(?P<1>a)\"))"),
            (0, 6, 0, "=TYPE(REGEXMATCH(\"a\",{\"(?P<1>a)\"}))"),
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
            (0, 2, "a"),
            (0, 3, "b"),
            (1, 2, "a"),
            (1, 3, "a"),
            (3, 0, "#VALUE!"),
            (4, 0, "#VALUE!"),
            (5, 0, "4"),
            (6, 0, "64"),
        ] {
            assert_eq!(current.display(0, row, col, LIMIT).unwrap(), want);
        }
        current.edit(&[(0, 1, 1, "(?P<a²>a)")], LIMIT).unwrap();
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "#VALUE!");
        assert_eq!(current.display(0, 1, 3, LIMIT).unwrap(), "");
        current.edit(&[(0, 1, 1, "(?P<̀>a)(?P<̀>a)")], LIMIT).unwrap();
        assert_eq!(current.display(0, 1, 3, LIMIT).unwrap(), "a");
        let before = current.to_json();
        assert!(current.edit(&[(0, 1, 1, "(?P<x>a)")], 1).is_err());
        assert_eq!(current.to_json(), before);
    }
}
