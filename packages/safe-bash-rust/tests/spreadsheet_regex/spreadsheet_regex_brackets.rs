use mcp_protocol_rust::json;
use safe_bash_rust::commands::{search::ZeroRegex, spreadsheet::Spreadsheet};
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn bracket_literals_are_not_nested_sets_in_office_patterns() {
    for (pattern, subject, expected) in [
        ("(?x)[ #]", " ", Some(" ")),
        ("(?x)[ #]", "#", Some("#")),
        ("(?x)# [ ignored\n[[]", "[", Some("[")),
        ("(?x:(?-x:[ #]))", "#", Some("#")),
        (r"[[]", "[", Some("[")),
        (r"[a[b]", "[", Some("[")),
        (r"[a[b]", "b", Some("b")),
        (r"[a[b]", "c", None),
        (r"[[]]", "[]", Some("[]")),
        (r"[^[]+", "ab[c", Some("ab")),
        (r"[[-a]", "]", Some("]")),
        (r"[a&&b]", "&", Some("&")),
        (r"[a&&b]", "a", Some("a")),
        (r"[a~~b]", "~", Some("~")),
        (r"[[\h]", "\u{180e}", Some("\u{180e}")),
        (r"[[\h]", "[", Some("[")),
        (r"[[\H]", "a", Some("a")),
        (r"[[\H]", " ", None),
        (r"[][\h]", "]", Some("]")),
        (r"[\Q[\E]", "[", Some("[")),
        (r"[[:digit:][abc]", "3", Some("3")),
        (r"[[:digit:][abc]", "[", Some("[")),
        (r"[[:^digit:][abc]", "3", None),
        (r"[[:^digit:][abc]", "[", Some("[")),
    ] {
        for excel in [false, true] {
            let mut work = LIMIT;
            let regex = if excel {
                ZeroRegex::excel(pattern, false, &mut work)
            } else {
                ZeroRegex::office(pattern, false, &mut work)
            }
            .unwrap()
            .unwrap_or_else(|| panic!("invalid {pattern:?}"));
            let matches = regex
                .office_matches(subject, false, true, &mut work)
                .unwrap();
            assert_eq!(
                matches
                    .first()
                    .and_then(|m| m[0])
                    .map(|(a, b)| &subject[a..b]),
                expected,
                "{pattern:?} {subject:?}, excel={excel}"
            );
        }
    }
}

#[test]
fn bracket_formulas_recalculate_captures_replacements_queries_and_lookups() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "item[12]"),
            (0, 0, 1, r"[[](\d+)[]]"),
            (0, 0, 2, "=REGEXMATCH(A1,B1)"),
            (0, 1, 2, "=REGEXEXTRACT(A1,B1)"),
            (0, 2, 2, "=REGEXREPLACE(A1,B1,\"$1\")"),
            (0, 3, 2, "=REGEXEXTRACT(A1,B1,0)"),
            (0, 4, 2, "=XMATCH(B1,A1:A1,3)"),
            (0, 5, 2, "=XLOOKUP(B1,A1:A1,{\"found\"},\"missing\",3)"),
            (
                0,
                6,
                2,
                r#"=QUERY(A1:A1,"select A where A matches '.*[[][0-9]+[]]'",0)"#,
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
        for (row, expected) in ["TRUE", "12", "item12", "[12]", "1", "found", "item[12]"]
            .iter()
            .enumerate()
        {
            assert_eq!(
                current.display(0, row, 2, LIMIT).unwrap(),
                *expected,
                "row {row}"
            );
        }
        current.edit(&[(0, 0, 0, "item[34]")], LIMIT).unwrap();
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "34");
        assert_eq!(current.display(0, 2, 2, LIMIT).unwrap(), "item34");
    }
}

// Original matching cases from PCRE2 10.46, commit
// b2bd4254b379b9d7dc9a3dda060a7e27009ccdff, testdata/testoutput1.
// Patterns, subjects, /i flags and captures are unchanged. /B only prints
// bytecode. PCRE2's LICENCE.md declares testdata public domain.
#[test]
fn pcre2_class_literals_survive_json_and_excel_reopening() {
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/pcre2-class-literals.json"),
        json::Limits::default(),
    )
    .unwrap() else {
        panic!("Expected cases")
    };
    assert_eq!(cases.len(), 50);
    let text = |value: &json::Value| match value {
        json::Value::String(units) => String::from_utf16(units).unwrap(),
        _ => panic!("Expected text"),
    };
    let mut book = Spreadsheet::new();
    let mut expected = Vec::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!("Expected case")
        };
        let (pattern, subject) = (text(&case[0]), text(&case[1]));
        let ignore_case = case[2] == json::Value::Bool(true);
        let formula = format!(
            "=REGEXEXTRACT(A{},B{},0,{})",
            row + 1,
            row + 1,
            usize::from(ignore_case)
        );
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(&pattern, ignore_case, &mut work)
            .unwrap()
            .unwrap();
        let matches = regex
            .office_matches(&subject, false, true, &mut work)
            .unwrap();
        let want = if case[3] == json::Value::Null {
            None
        } else {
            Some(text(&case[3]))
        };
        assert_eq!(
            matches
                .first()
                .and_then(|m| m[0])
                .map(|(a, b)| &subject[a..b]),
            want.as_deref(),
            "PCRE2 case {row}"
        );
        book.edit(
            &[
                (0, row, 0, &subject),
                (0, row, 1, &pattern),
                (0, row, 2, &formula),
            ],
            LIMIT,
        )
        .unwrap();
        expected.push(want.unwrap_or_else(|| "#N/A".into()));
    }
    for stage in 0..3 {
        for (row, expected) in expected.iter().enumerate() {
            assert_eq!(
                &book.display(0, row, 2, LIMIT).unwrap(),
                expected,
                "stage {stage}, PCRE2 case {row}"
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
fn literal_brackets_preserve_vertical_space_dialects_and_invalid_ranges() {
    for excel in [false, true] {
        for pattern in [r"[[\v]", r"[[\V]"] {
            let mut work = LIMIT;
            let compiled = if excel {
                ZeroRegex::excel(pattern, false, &mut work)
            } else {
                ZeroRegex::office(pattern, false, &mut work)
            }
            .unwrap();
            if !excel && pattern == r"[[\V]" {
                assert!(compiled.is_none());
                continue;
            }
            let regex = compiled.unwrap();
            for (subject, vertical) in [
                ("[", false),
                ("\u{b}", true),
                ("\n", excel),
                ("\u{2028}", excel),
                ("x", false),
            ] {
                let expected = subject == "[" || vertical ^ (pattern == r"[[\V]");
                assert_eq!(
                    !regex
                        .office_matches(subject, false, true, &mut work)
                        .unwrap()
                        .is_empty(),
                    expected,
                    "{pattern:?}, {subject:?}, excel={excel}"
                );
            }
        }
        let mut work = LIMIT;
        let regex = if excel {
            ZeroRegex::excel("[a--b]", false, &mut work)
        } else {
            ZeroRegex::office("[a--b]", false, &mut work)
        };
        assert!(regex.unwrap().is_none());
    }
}
