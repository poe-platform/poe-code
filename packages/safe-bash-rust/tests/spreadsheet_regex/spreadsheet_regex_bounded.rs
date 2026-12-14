// Original repeated-capture cases from PCRE2 10.46, commit
// b2bd4254b379b9d7dc9a3dda060a7e27009ccdff, testdata/test{input,output}1.
// Patterns, subjects and captures are unchanged.
// PCRE2 LICENCE.md declares testdata public domain; no PCRE2 dependency is used.
use mcp_protocol_rust::json;
use safe_bash_rust::commands::{search::ZeroRegex, spreadsheet::Spreadsheet};
const LIMIT: usize = 128 * 1024 * 1024;

fn text(value: &json::Value) -> String {
    let json::Value::String(value) = value else {
        panic!("Expected text")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn original_pcre2_repeated_captures_survive_json_and_excel() {
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/pcre2-bounded-captures.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 26);
    let json::Value::Array(unbounded) = json::parse(
        include_bytes!("../fixtures/pcre2-unbounded-captures.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(unbounded.len(), 40);
    let cases: Vec<_> = cases.into_iter().chain(unbounded).collect();
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let (pattern, subject) = (text(&case[0]), text(&case[1]));

        let mut work = LIMIT;
        let regex = ZeroRegex::excel(&pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let matches = regex
            .office_matches(&subject, false, true, &mut work)
            .unwrap();
        let actual = matches.first().map(|m| {
            m.iter()
                .map(|span| span.map(|(a, b)| subject[a..b].to_string()))
                .collect::<Vec<_>>()
        });
        let expected = if let json::Value::Array(values) = &case[2] {
            Some(
                values
                    .iter()
                    .map(|v| (v != &json::Value::Null).then(|| text(v)))
                    .collect::<Vec<_>>(),
            )
        } else {
            None
        };
        assert_eq!(actual, expected, "{pattern}: {subject}");
        book.edit(
            &[
                (0, row, 0, &subject),
                (0, row, 1, &pattern),
                (
                    0,
                    row,
                    2,
                    &format!("=REGEXEXTRACT(A{},B{},2)", row + 1, row + 1),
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
            let json::Value::Array(expected) = &case[2] else {
                assert_eq!(book.display(0, row, 2, LIMIT).unwrap(), "#N/A");
                continue;
            };
            for (index, value) in expected.iter().skip(1).enumerate() {
                assert_eq!(
                    book.display(0, row, 2 + index, LIMIT).unwrap(),
                    if *value == json::Value::Null {
                        String::new()
                    } else {
                        text(value)
                    },
                    "stage {stage}, case {row}, capture {index}"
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
fn nullable_bounded_captures_follow_pcre2_and_re2() {
    // Independently checked with PCRE2 10.42 and RE2 5723bb8950318135ed9cf4fc76bed988a087f536.
    // Empty finite copies are meaningful; a suffix may backtrack into them.
    for (pattern, subject, expected) in [
        ("(a?|b){1,3}", "ab", vec![Some("a"), Some("")]),
        ("(a?|b){1,3}c", "abc", vec![Some("abc"), Some("b")]),
        ("((a)?){2,4}", "a", vec![Some("a"), Some(""), Some("a")]),
        ("(a|){2,3}a", "aaa", vec![Some("aaa"), Some("")]),
        ("(a?){1,3}?", "aaa", vec![Some("a"), Some("a")]),
        ("(a?){1,3}?b", "aab", vec![Some("aab"), Some("a")]),
        ("(a?)?", "", vec![Some(""), Some("")]),
        ("(a?)??", "", vec![Some(""), None]),
        ("((a)?){0}", "a", vec![Some(""), None, None]),
        ("(α?){1,3}", "αα", vec![Some("αα"), Some("")]),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let found = regex
            .office_matches(subject, false, true, &mut work)
            .unwrap();
        let actual = found[0]
            .iter()
            .map(|span| span.map(|(a, b)| &subject[a..b]))
            .collect::<Vec<_>>();
        assert_eq!(actual, expected, "{pattern}: {subject}");
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, subject),
                (0, 0, 1, pattern),
                (0, 1, 0, "=REGEXEXTRACT(A1,B1)"),
                (0, 2, 0, "=REGEXEXTRACT(A1,B1,2)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            for row in [1, 2] {
                for (col, capture) in expected.iter().skip(1).enumerate() {
                    assert_eq!(
                        book.display(0, row, col, LIMIT).unwrap(),
                        capture.unwrap_or(""),
                        "{stage}: {pattern}: {subject}"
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
}

#[test]
fn bounded_captures_recalculate_replacements_arrays_and_lookups() {
    let mut book = Spreadsheet::new();
    let cases = [
        (r#"=REGEXREPLACE("aaa","(a?){1,4}","[$1]",0)"#, "[][]"),
        (r#"=REGEXREPLACE("abc","(a?|b){1,3}c","[$1]",0)"#, "[b]"),
        (r#"=REGEXREPLACE("abc","(a?|b){1,3}c","[$1]")"#, "[b]"),
        (
            r#"=TEXTJOIN("|",FALSE,REGEXEXTRACT("a","((a)?){2,4}",2))"#,
            "|a",
        ),
        (
            r#"=ISTEXT(INDEX(REGEXEXTRACT("aaa","(a?){1,4}",2),1,1))"#,
            "TRUE",
        ),
        (r#"=REGEXTEST("aaa","^(a?){1,4}\1$")"#, "TRUE"),
        (r#"=XMATCH("^(a?){1,4}\1$",{"aaa","bbb"},3)"#, "1"),
        (
            r#"=XLOOKUP("^(a?){1,4}\1$",{"bbb","aaa"},{10,20},"absent",3)"#,
            "20",
        ),
        (
            r#"=TEXTJOIN("|",FALSE,REGEXEXTRACT({"aaa";"a"},"(a?){1,4}",2))"#,
            "|",
        ),
        (r#"=REGEXEXTRACT("aaa","(a*)*")"#, "aaa"),
    ];
    for (row, (formula, _)) in cases.iter().enumerate() {
        book.edit(&[(0, row, 0, formula)], LIMIT).unwrap();
    }
    for stage in 0..3 {
        for (row, (_, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 0, LIMIT).unwrap(),
                *expected,
                "stage {stage}, case {row}"
            );
        }
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
    book.edit(
        &[
            (0, 12, 0, "aaa"),
            (0, 12, 1, "(a?){1,4}"),
            (0, 13, 0, "=REGEXREPLACE(A13,B13,\"[$1]\",0)"),
            (0, 14, 0, "=REGEXEXTRACT(A13,B13)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 13, 0, LIMIT).unwrap(), "[][]");
    assert_eq!(book.display(0, 14, 0, LIMIT).unwrap(), "");
    book.edit(&[(0, 12, 1, "(a?){1,3}")], LIMIT).unwrap();
    assert_eq!(book.display(0, 13, 0, LIMIT).unwrap(), "[a][]");
    assert_eq!(book.display(0, 14, 0, LIMIT).unwrap(), "a");
    let saved = book.to_json();
    assert!(book.edit(&[(0, 12, 1, "(a?){1,4}")], 1).is_err());
    assert_eq!(book.to_json(), saved);
    let mut work = LIMIT;
    let regex = ZeroRegex::excel("((a)?){1,1000}", false, &mut work)
        .unwrap()
        .unwrap();
    assert!(regex.office_matches("a", false, true, &mut 100).is_none());
    assert!(regex.office_matches("a", false, true, &mut work).is_some());
    // Cell search keeps JavaScript's optional-empty-capture behavior.
    let regex = ZeroRegex::office("(a?){1,4}", false, &mut work)
        .unwrap()
        .unwrap();
    assert_eq!(
        regex.office_replace("aaa", "[$1]", &mut work).unwrap(),
        "[a][]"
    );
}
