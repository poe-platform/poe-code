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
fn original_pcre2_branch_reset_cases_survive_json_and_excel() {
    // PCRE2 10.46 b2bd4254b379b9d7dc9a3dda060a7e27009ccdff,
    // testdata/test{input,output}1. Original patterns, subjects and captures.
    // PCRE2 LICENCE.md places testdata in the public domain.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/pcre2-branch-reset.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 14);
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let (pattern, subject) = (text(&case[0]), text(&case[1]));
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(&pattern, false, &mut work)
            .unwrap()
            .unwrap_or_else(|| panic!("Rejected {pattern}"));
        let found = regex
            .office_matches(&subject, false, true, &mut work)
            .unwrap();
        let expected = match &case[2] {
            json::Value::Array(values) => Some(
                values
                    .iter()
                    .map(|v| (v != &json::Value::Null).then(|| text(v)))
                    .collect::<Vec<_>>(),
            ),
            _ => None,
        };
        assert_eq!(
            found.first().map(|m| m
                .iter()
                .map(|span| span.map(|(a, b)| subject[a..b].to_string()))
                .collect::<Vec<_>>()),
            expected,
            "{pattern}: {subject}"
        );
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
            let expected = if let json::Value::Array(captures) = &case[2] {
                text(&captures[1])
            } else {
                "#N/A".to_string()
            };
            assert_eq!(
                book.display(0, row, 2, LIMIT).unwrap(),
                expected,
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
}

#[test]
fn nested_and_repeated_branches_keep_pcre2_capture_numbers() {
    // Independently checked against native PCRE2, including unmatched slots.
    for (pattern, subject, expected) in [
        (
            r"(x)(?|(a)|(b)(c))(z)",
            "xbcz",
            vec![Some("xbcz"), Some("x"), Some("b"), Some("c"), Some("z")],
        ),
        (
            r"(x)(?|(a)|(b)(c))(z)",
            "xaz",
            vec![Some("xaz"), Some("x"), Some("a"), None, Some("z")],
        ),
        (
            r"(?|(a)|(b)(c))(?|(d)|(e)(f))(g)",
            "bcefg",
            vec![
                Some("bcefg"),
                Some("b"),
                Some("c"),
                Some("e"),
                Some("f"),
                Some("g"),
            ],
        ),
        (
            r"(?|(a(?|(b)|(c)(d)))|(x))(z)",
            "acdz",
            vec![Some("acdz"), Some("acd"), Some("c"), Some("d"), Some("z")],
        ),
        (
            r"(?|(a(?|(b)|(c)(d)))|(x))(z)",
            "xz",
            vec![Some("xz"), Some("x"), None, None, Some("z")],
        ),
        (
            r"(?|(a)|(b)(c))+",
            "bca",
            vec![Some("bca"), Some("a"), Some("c")],
        ),
        (
            r"(?|(a)|(b)(c))+?z",
            "bcaz",
            vec![Some("bcaz"), Some("a"), Some("c")],
        ),
        (
            r"(?|(a)|(b)(c))\g{-1}",
            "bcc",
            vec![Some("bcc"), Some("b"), Some("c")],
        ),
        (
            r"(?|(a)|(b)(c))\g{-2}",
            "bcb",
            vec![Some("bcb"), Some("b"), Some("c")],
        ),
        (
            r"(?|(?<n>a)|(?<n>b))\k<n>",
            "bb",
            vec![Some("bb"), Some("b")],
        ),
        (r"(?|(?<n>a)|(b))\k<n>", "bb", vec![Some("bb"), Some("b")]),
        (r"(?|(a)|(b))(?(1)x|y)", "bx", vec![Some("bx"), Some("b")]),
        (
            r"(?|(?=(a))a|(?=(b))b)\1",
            "bb",
            vec![Some("bb"), Some("b")],
        ),
        (r"(?|()|(a))b", "b", vec![Some("b"), Some("")]),
        (r"(?|(α+)|(😀+))\1", "😀😀", vec![Some("😀😀"), Some("😀")]),
        (r"(?'x'a)\g{x}", "aa", vec![Some("aa"), Some("a")]),
        (
            r"(?|(?<n>a)|(?<n>b))(c)",
            "bc",
            vec![Some("bc"), Some("b"), Some("c")],
        ),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let matches = regex
            .office_matches(subject, false, true, &mut work)
            .unwrap();
        assert_eq!(
            matches[0]
                .iter()
                .map(|span| span.map(|(a, b)| &subject[a..b]))
                .collect::<Vec<_>>(),
            expected,
            "{pattern}: {subject}"
        );
    }
    for pattern in [
        r"(?|(?<n>a)|(?<m>b))",
        r"(?<n>a)(?<n>b)",
        r"(a)\g{0}",
        r"(a)\g{+0}",
        r"(a)\g{-0}",
        r"(a)\g{1.0}",
        r"(a)\g{-2}",
        r"(?|(a)|(b))\2",
        r"(?|(a)",
        r"(?'a b'x)",
    ] {
        let mut work = LIMIT;
        assert!(
            ZeroRegex::excel(pattern, false, &mut work)
                .unwrap()
                .is_none(),
            "{pattern}"
        );
    }
    assert!(ZeroRegex::excel("(?|(a)|(b))", false, &mut 1).is_none());
}

#[test]
fn excel_patterns_recalculate_without_enabling_the_syntax_in_sheets() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "ID:001"),
            (0, 1, 0, "SKU:042"),
            (0, 0, 1, r"(?|ID:(\d+)|SKU:(\d+))"),
            (0, 0, 2, "=REGEXEXTRACT(A1:A2,B1,2)"),
            (0, 0, 3, r#"=REGEXREPLACE(A1:A2,B1,"Item $1",0)"#),
            (0, 0, 4, "=REGEXEXTRACT(A1,B1)"),
            (0, 1, 4, "=REGEXMATCH(A1,B1)"),
            (0, 2, 4, r#"=REGEXREPLACE(A1,B1,"$1")"#),
            (0, 0, 5, "=REGEXTEST(A2,B1)"),
            (0, 0, 6, r#"=XMATCH("(?|ID:(\d+)|SKU:(\d+))",A1:A2,3)"#),
        ],
        LIMIT,
    )
    .unwrap();
    for stage in 0..3 {
        for (row, expected) in ["001", "042"].iter().enumerate() {
            assert_eq!(book.display(0, row, 2, LIMIT).unwrap(), *expected);
            assert_eq!(
                book.display(0, row, 3, LIMIT).unwrap(),
                format!("Item {expected}")
            );
        }
        for row in 0..3 {
            assert_eq!(book.display(0, row, 4, LIMIT).unwrap(), "#VALUE!");
        }
        assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "TRUE");
        assert_eq!(book.display(0, 0, 6, LIMIT).unwrap(), "1");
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
    book.edit(&[(0, 0, 1, r"(?|ID:(\d\d)\d|SKU:(\d\d)\d)")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "00");
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "04");
    book.edit(&[(0, 0, 1, r"(?|(a)")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "#VALUE!");
    book.edit(&[(0, 0, 1, r"(?|ID:(\d+)|SKU:(\d+))")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "042");
}
