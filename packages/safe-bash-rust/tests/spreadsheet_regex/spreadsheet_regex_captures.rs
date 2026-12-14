// Original nested-capture cases from PCRE2 10.46, commit
// b2bd4254b379b9d7dc9a3dda060a7e27009ccdff, testdata/test{input,output}2.
// Patterns, subjects and captures are unchanged. /I only prints compile info.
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
fn original_pcre2_nested_captures_survive_json_and_excel() {
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/pcre2-nested-captures.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 16);
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let (pattern, subject) = (text(&case[0]), text(&case[1]));
        let json::Value::Array(expected) = &case[2] else {
            panic!()
        };
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(&pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let matches = regex
            .office_matches(&subject, false, true, &mut work)
            .unwrap();
        assert_eq!(matches.len(), 1, "{pattern}: {subject}");
        let actual = matches[0]
            .iter()
            .map(|span| span.map(|(a, b)| subject[a..b].to_string()))
            .collect::<Vec<_>>();
        let expected = expected
            .iter()
            .map(|v| (v != &json::Value::Null).then(|| text(v)))
            .collect::<Vec<_>>();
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
                panic!()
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
fn retained_captures_follow_backtracking_unicode_and_new_matches() {
    for (pattern, subject, expected) in [
        ("(a|(b))+", "ba", vec![Some("ba"), Some("a"), Some("b")]),
        (
            "((a)|(b))+",
            "aba",
            vec![Some("aba"), Some("a"), Some("a"), Some("b")],
        ),
        (
            "(a(b)?){2,3}",
            "aba",
            vec![Some("aba"), Some("a"), Some("b")],
        ),
        (
            "(a(b)?)+?c",
            "abac",
            vec![Some("abac"), Some("a"), Some("b")],
        ),
        (
            "(a(b)?)+ab",
            "abaab",
            vec![Some("abaab"), Some("a"), Some("b")],
        ),
        (
            "(a(bc)?)+",
            "abca",
            vec![Some("abca"), Some("a"), Some("bc")],
        ),
        ("(a(bc)?)+", "abac", vec![Some("a"), Some("a"), None]),
        (
            r"^(a(b)?)+\2$",
            "abab",
            vec![Some("abab"), Some("a"), Some("b")],
        ),
        (
            "(?<outer>a(?<inner>b)?)+",
            "aba",
            vec![Some("aba"), Some("a"), Some("b")],
        ),
        ("(α(β)?)+", "αβα", vec![Some("αβα"), Some("α"), Some("β")]),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let found = regex
            .office_matches(subject, false, true, &mut work)
            .unwrap();
        assert_eq!(found.len(), 1, "{pattern}, {subject}");
        let actual = found[0]
            .iter()
            .map(|s| s.map(|(a, b)| &subject[a..b]))
            .collect::<Vec<_>>();
        assert_eq!(actual, expected, "{pattern}, {subject}");
    }
    let mut work = LIMIT;
    let regex = ZeroRegex::excel("(a(b)?)+", false, &mut work)
        .unwrap()
        .unwrap();
    let found = regex
        .office_matches("aba aa", true, true, &mut work)
        .unwrap();
    assert_eq!(
        found,
        vec![
            vec![Some((0, 3)), Some((2, 3)), Some((1, 2))],
            vec![Some((4, 6)), Some((5, 6)), None]
        ]
    );
    assert!(regex.office_matches("aba aa", true, true, &mut 1).is_none());
    assert!(ZeroRegex::excel("(a(b)?)+", false, &mut 1).is_none());
    // Cell search retains its String.replace semantics, including clearing
    // skipped inner groups. A formula compiler flag must not leak to it.
    let cell = ZeroRegex::office("(a(b)?)+", false, &mut work)
        .unwrap()
        .unwrap();
    assert_eq!(
        cell.office_replace("aba", "$2:$1", &mut work).unwrap(),
        ":a"
    );
}

#[test]
fn spreadsheet_captures_replacements_arrays_and_lookups_use_the_retained_group() {
    let formulas = [
        (
            r#"=TEXTJOIN("|",FALSE,REGEXEXTRACT("aba","(a(b)?)+",2))"#,
            "a|b",
        ),
        (r#"=REGEXREPLACE("aba","(a(b)?)+","$2:$1",0)"#, "b:a"),
        (
            r#"=TEXTJOIN("|",FALSE,REGEXEXTRACT({"aba";"aa"},"(a(b)?)+",2))"#,
            "a|a",
        ),
        (
            r#"=TEXTJOIN("|",FALSE,REGEXEXTRACT("aba","(a(b)?)+"))"#,
            "a|b",
        ),
        (r#"=REGEXTEST("abab","^(a(b)?)+\2$")"#, "TRUE"),
        (r#"=XMATCH("^(a(b)?)+\2$",{"aa";"abab"},3)"#, "2"),
        (
            r#"=XLOOKUP("^(a(b)?)+\2$",{"aa";"abab"},{"miss";"found"},"none",3)"#,
            "found",
        ),
        (r#"=REGEXREPLACE("aba aa","(a(b)?)+","$2:$1",0)"#, "b:a :a"),
        (r#"=REGEXREPLACE("aba aa","(a(b)?)+","$2:$1",-1)"#, "aba :a"),
    ];
    let mut book = Spreadsheet::new();
    book.edit(
        &formulas
            .iter()
            .enumerate()
            .map(|(r, (f, _))| (0, r, 0, *f))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for stage in 0..3 {
        for (row, (formula, expected)) in formulas.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 0, LIMIT).unwrap(),
                *expected,
                "stage {stage}: {formula}"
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
