use safe_bash_rust::commands::{search::ZeroRegex, spreadsheet::Spreadsheet};

const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn end_anchor_only_skips_the_final_line_feed() {
    for text in [
        "",
        "\n",
        "\n\n",
        "abc",
        "abc\n",
        "abc\n\n",
        "é🙂\n\n",
        "abc\r\n",
        "abc\u{2028}",
    ] {
        for pattern in [r"\Z", r"(?m)\Z", r"(?s)\Z", r"(?=\Z)", r"\Z|\z"] {
            let mut work = LIMIT;
            let regex = ZeroRegex::excel(pattern, false, &mut work)
                .unwrap()
                .unwrap();
            let found = regex.office_matches(text, true, true, &mut work).unwrap();
            let expected = if text.ends_with('\n') {
                vec![
                    vec![Some((text.len() - 1, text.len() - 1))],
                    vec![Some((text.len(), text.len()))],
                ]
            } else {
                vec![vec![Some((text.len(), text.len()))]]
            };
            assert_eq!(found, expected, "{pattern:?} on {text:?}");
        }
    }
}

#[test]
fn original_pcre2_end_anchor_captures() {
    // PCRE2 10.46 b2bd4254b379b9d7dc9a3dda060a7e27009ccdff,
    // testdata/test{input,output}1. Expected captures are unchanged;
    // PCRE2 LICENCE.md places testdata in the public domain.
    for (pattern, text, all, expected) in [
        (r"(?m)\Aabc\Z", "abc", false, vec![vec!["abc"]]),
        (r"(?m)\Aabc\Z", "abc\n", false, vec![vec!["abc"]]),
        (r"(?m)\Aabc\Z", "qqq\nabc", false, vec![]),
        (r"(?m)\Aabc\Z", "abc\nzzz", false, vec![]),
        (r"(?m)\Aabc\Z", "qqq\nabc\nzzz", false, vec![]),
        (
            r"(?s)\A(.)*\Z",
            "abc\ndef",
            false,
            vec![vec!["abc\ndef", "f"]],
        ),
        (r"(?m)\A(.)*\Z", "abc\ndef", false, vec![]),
        (r"a\Z", "aaab", false, vec![]),
        (r"a\Z", "a\nb\n", false, vec![]),
        (r"b\Z", "a\nb\n", false, vec![vec!["b"]]),
        (r"b\Z", "a\nb", false, vec![vec!["b"]]),
        (r"b\z", "a\nb", false, vec![vec!["b"]]),
        (r"\Z", "abc\n", true, vec![vec![""], vec![""]]),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let found = regex.office_matches(text, all, true, &mut work).unwrap();
        let found: Vec<Vec<_>> = found
            .iter()
            .map(|groups| {
                groups
                    .iter()
                    .map(|span| span.map(|(a, b)| &text[a..b]))
                    .collect()
            })
            .collect();
        let expected: Vec<Vec<_>> = expected
            .into_iter()
            .map(|groups| groups.into_iter().map(Some).collect())
            .collect();
        assert_eq!(found, expected, "{pattern:?} on {text:?}");
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, text),
                (0, 0, 1, pattern),
                (
                    0,
                    0,
                    2,
                    if all {
                        "=REGEXEXTRACT(A1,B1,1)"
                    } else {
                        "=REGEXEXTRACT(A1,B1,0)"
                    },
                ),
                (0, 0, 4, "=REGEXEXTRACT(A1,B1,2)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..3 {
            if expected.is_empty() {
                assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "#N/A");
            } else {
                for (row, groups) in expected.iter().enumerate() {
                    assert_eq!(
                        book.display(0, row, 2, LIMIT).unwrap(),
                        groups[0].unwrap(),
                        "{pattern} stage {stage}"
                    );
                    if row == 0 {
                        for (column, capture) in groups.iter().skip(1).enumerate() {
                            assert_eq!(
                                book.display(0, 0, 4 + column, LIMIT).unwrap(),
                                capture.unwrap()
                            );
                        }
                    }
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
fn end_anchors_in_formulas_and_lookups_survive_json_and_excel() {
    let mut book = Spreadsheet::new();
    let cases = [
        (r#"=REGEXTEST(A1,"abc\Z")"#, "FALSE"),
        (r#"=REGEXTEST(A1,"(?m)abc\Z")"#, "FALSE"),
        (r#"=REGEXTEST(A1,"abc$")"#, "FALSE"),
        (r#"=REGEXTEST(A1,"(?m)abc$")"#, "TRUE"),
        (r#"=REGEXEXTRACT(A1,"abc\Z",0)"#, "#N/A"),
        (r#"=REGEXEXTRACT(A1,"abc|\Z",0)"#, "abc"),
        (r#"=REGEXREPLACE(A1,"\Z","|",0)"#, "abc\n|\n|"),
        (r#"=REGEXREPLACE(A1,"\Z","|",1)"#, "abc\n|\n"),
        (r#"=REGEXREPLACE(A1,"\Z","|",-1)"#, "abc\n\n|"),
        (r#"=XMATCH("abc\Z",A1:A3,3)"#, "2"),
        (r#"=XMATCH("abc\Z",A1:A3,3,-1)"#, "3"),
        (r#"=XLOOKUP("abc\Z",A1:A3,{10;20;30},"missing",3)"#, "20"),
        (r#"=XLOOKUP("abc\Z",A1:A3,{10;20;30},"missing",3,-1)"#, "30"),
        (r#"=REGEXTEST("\Z","\\Z")"#, "TRUE"),
        (r#"=REGEXTEST("\Z","\Q\Z\E")"#, "TRUE"),
        (r#"=REGEXTEST(A1,"(?<=abc)\Z")"#, "FALSE"),
        (r#"=REGEXTEST(A1,"abc(?=\Z)")"#, "FALSE"),
        (r#"=REGEXTEST(A1,"abc\n\Z")"#, "TRUE"),
        (r#"=REGEXTEST(A1,"abc\n\z")"#, "FALSE"),
    ];
    book.edit(
        &[
            (0, 0, 0, "=\"abc\"&REPT(CHAR(10),2)"),
            (0, 1, 0, "=\"abc\"&CHAR(10)"),
            (0, 2, 0, "abc"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, (formula, _)) in cases.iter().enumerate() {
        book.edit(&[(0, row, 2, formula)], LIMIT).unwrap();
    }
    for stage in 0..3 {
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 2, LIMIT).unwrap(),
                *expected,
                "{formula} at stage {stage}"
            );
        }
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
    book.edit(&[(0, 0, 0, "=\"abc\"&CHAR(10)")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
    assert_eq!(book.display(0, 9, 2, LIMIT).unwrap(), "1");
    assert_eq!(book.display(0, 11, 2, LIMIT).unwrap(), "10");
    assert_eq!(book.display(0, 6, 2, LIMIT).unwrap(), "abc|\n|");
    let before = book.to_json();
    assert!(book.edit(&[(0, 0, 0, "changed")], 1).is_err());
    assert_eq!(book.to_json(), before);
}
