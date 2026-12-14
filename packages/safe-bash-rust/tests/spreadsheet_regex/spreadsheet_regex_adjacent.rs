use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn sheets_replacements_skip_empty_matches_after_nonempty_matches() {
    for (subject, pattern, replacement, expected) in [
        ("aaa", "a*", "x", "x"),
        ("aba", "a*", "x", "xbx"),
        ("ab", "a*", "x", "xbx"),
        ("b", "a*", "x", "xbx"),
        ("", "a*", "x", "x"),
        ("aaa", "a?", "x", "xxx"),
        ("aaa", "a*?", "x", "xaxaxax"),
        ("ab", "|a", "x", "xaxbx"),
        ("aaa", "a|$", "x", "xxx"),
        ("ab", "a|$", "x", "xbx"),
        ("aaa", "(a*)", "[$1]", "[aaa]"),
        ("ab", "(a?)", "[$1]", "[a]b[]"),
        ("aba", "(a+)|(b*)", "[$1:$2]", "[a:][:b][a:]"),
        ("αα😀", "(α*)", "[$1]", "[αα]😀[]"),
        ("😀a", "a*?", "x", "x😀xax"),
        ("abc", "", "x", "xaxbxcx"),
        ("aaa", "^", "x", "xaaa"),
        ("aaa", "$", "x", "aaax"),
        ("α\nβ", "(?m)^|$", "x", "xαx\nxβx"),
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
                "stage {stage}: {pattern:?} on {subject:?}"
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

fn text(value: &mcp_protocol_rust::json::Value) -> String {
    let mcp_protocol_rust::json::Value::String(value) = value else {
        panic!("Expected text")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn all_original_re2_global_replace_cases_survive_standard_excel_export() {
    use mcp_protocol_rust::json;
    use safe_bash_rust::commands::{
        codecs::{parse_zip_archive, serialize_zip_archive},
        search::ZeroRegex,
    };
    // All eleven original RE2::Replace GlobalReplace cases from
    // RE2 5723bb8950318135ed9cf4fc76bed988a087f536, re2/testing/re2_test.cc.
    // BSD-3-Clause, LICENSE.RE2. Only capture references change from \n to $n.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-global-replacement.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 11);
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let subject = text(&case[0]);
        let pattern = text(&case[1]);
        let replacement = text(&case[2]);
        book.edit(
            &[
                (0, row, 0, &format!("'{subject}")),
                (0, row, 1, &format!("'{pattern}")),
                (0, row, 2, &format!("'{replacement}")),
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
        let mut work = LIMIT;
        let wrapper = format!(r"(?:(?=\G)(?s:.)\K)??(?>{pattern})(?:(?!\G)|\A)");
        let matches = ZeroRegex::excel(&wrapper, false, &mut work)
            .unwrap()
            .unwrap()
            .office_matches(&subject, true, true, &mut work)
            .unwrap();
        assert_eq!(
            json::Value::Number(matches.len() as f64),
            case[4],
            "case {row}: match count"
        );
    }
    for stage in 0..3 {
        for (row, case) in cases.iter().enumerate() {
            let json::Value::Array(case) = case else {
                panic!()
            };
            assert_eq!(
                book.display(0, row, 3, LIMIT).unwrap(),
                text(&case[3]),
                "stage {stage}, case {row}"
            );
        }
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        if stage == 1 {
            let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
            for part in &mut parts {
                if part.name.ends_with(".xml") {
                    part.content = String::from_utf8(part.content.clone())
                        .unwrap()
                        .replace("ssc:openformula=", "ssc:ignored=")
                        .into_bytes();
                }
            }
            book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        }
    }
}

#[test]
fn saved_helpers_upgrade_without_changing_explicit_excel_calls() {
    use mcp_protocol_rust::json;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-adjacent-legacy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for case in cases {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let mut book = Spreadsheet::new();
        let authored = format!("={}", text(&case[0]));
        book.edit(
            &[
                (0, 0, 0, &authored),
                (0, 1, 0, r#"=REGEXREPLACE("aaa","a*","x",0)"#),
            ],
            LIMIT,
        )
        .unwrap();
        let cell = book.sheets[0].cells.get_mut(&(0, 0)).unwrap();
        cell.formula = Some(text(&case[1]));
        cell.openformula = Some(format!("msoxl:={}", text(&case[1])));
        let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        for stage in 0..2 {
            if stage == 0 {
                assert_eq!(book.input(0, 0, 0), authored);
            }
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "x", "stage {stage}");
            assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "xx");
            assert!(
                book.sheets[0].cells[&(0, 0)]
                    .formula
                    .as_ref()
                    .unwrap()
                    .len()
                    < 8192
            );
            if stage == 0 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn replacement_arrays_recalculate_patterns_and_keep_error_rows() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "aaa"),
            (0, 1, 0, "ab"),
            (0, 2, 0, "😀a"),
            (0, 3, 0, "=NA()"),
            (0, 0, 1, "a*"),
            (0, 1, 1, "a|$"),
            (0, 2, 1, "a*?"),
            (0, 3, 1, "a*"),
            (0, 0, 2, "=ARRAYFORMULA(REGEXREPLACE(A1:A4,B1:B4,\"x\"))"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, want) in ["x", "xbx", "x😀xax", "#N/A"].iter().enumerate() {
        assert_eq!(book.display(0, row, 2, LIMIT).unwrap(), *want);
    }
    book.edit(&[(0, 0, 1, "a*?")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "xaxaxax");
    book.edit(&[(0, 0, 1, "[")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "#VALUE!");
    book.edit(&[(0, 0, 1, "a*")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "x");
    let saved = book.to_json();
    assert!(book.edit(&[(0, 0, 1, "a*?")], 1).is_err());
    assert_eq!(book.to_json(), saved);
}
