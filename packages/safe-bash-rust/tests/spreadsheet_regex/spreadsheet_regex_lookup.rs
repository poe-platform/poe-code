use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn excel_regex_lookups_match_original_pcre2_whitespace_cases() {
    // Original PCRE2 10.46 cases and expected captures are shared with the
    // regex-function tests. See those fixtures' provenance in their test files.
    let mut book = Spreadsheet::new();
    let mut wants = Vec::new();
    for source in [
        include_bytes!("../fixtures/pcre2-horizontal-space.json").as_slice(),
        include_bytes!("../fixtures/pcre2-vertical-space.json").as_slice(),
    ] {
        let json::Value::Array(cases) = json::parse(source, Default::default()).unwrap() else {
            panic!()
        };
        for case in cases {
            let json::Value::Array(case) = case else {
                panic!()
            };
            let text = |value: &json::Value| {
                let json::Value::String(units) = value else {
                    panic!()
                };
                String::from_utf16(units).unwrap()
            };
            let row = wants.len();
            let n = row + 1;
            let pattern = text(&case[0]);
            let subject = text(&case[1]);
            book.edit(
                &[
                    (0, row, 0, &subject),
                    (0, row, 1, &pattern),
                    (0, row, 2, &format!("=XMATCH(B{n},A{n}:A{n},3)")),
                    (
                        0,
                        row,
                        3,
                        &format!(r#"=XLOOKUP(B{n},A{n}:A{n},{{"found"}},"missing",3)"#),
                    ),
                ],
                LIMIT,
            )
            .unwrap();
            wants.push(case[2] != json::Value::Null);
        }
    }
    assert_eq!(wants.len(), 54);
    for stage in 0..3 {
        for (row, found) in wants.iter().enumerate() {
            for (column, expected) in [
                (2, if *found { "1" } else { "#N/A" }),
                (3, if *found { "found" } else { "missing" }),
            ] {
                assert_eq!(
                    book.display(0, row, column, LIMIT).unwrap(),
                    expected,
                    "case {row} column {column} stage {stage}"
                );
            }
        }
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn vertical_regex_lookups_follow_direction_edits_quotes_and_invalid_patterns() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "ordinary"),
            (0, 1, 0, "=CHAR(10)"),
            (0, 2, 0, "=CHAR(11)"),
            (0, 3, 0, "=UNICHAR(8233)"),
            (0, 4, 0, r"\v"),
            (0, 0, 1, "10"),
            (0, 1, 1, "20"),
            (0, 2, 1, "30"),
            (0, 3, 1, "40"),
            (0, 4, 1, "50"),
            (0, 0, 2, r"\v"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, (formula, expected)) in [
        (r#"=XMATCH(C1,A1:A5,3)"#, "2"),
        (r#"=XMATCH(C1,A1:A5,3,-1)"#, "4"),
        (r#"=XLOOKUP(C1,A1:A5,B1:B5,"missing",3)"#, "20"),
        (r#"=XLOOKUP(C1,A1:A5,B1:B5,"missing",3,-1)"#, "40"),
        (r#"=XMATCH("\\v",A1:A5,3)"#, "5"),
        (r#"=XMATCH("\Q\v\E",A1:A5,3)"#, "5"),
        (r#"=XLOOKUP("[",A1:A5,B1:B5,"missing",3)"#, "#VALUE!"),
    ]
    .into_iter()
    .enumerate()
    {
        book.edit(&[(0, row, 3, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, row, 3, LIMIT).unwrap(),
            expected,
            "{formula}"
        );
    }
    book.edit(&[(0, 0, 2, r"\V")], LIMIT).unwrap();
    for (row, expected) in ["1", "5", "10", "50"].into_iter().enumerate() {
        assert_eq!(book.display(0, row, 3, LIMIT).unwrap(), expected);
    }
    book.edit(&[(0, 0, 2, r"\v"), (0, 1, 0, "changed")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), "3");
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "30");
    let before = book.to_json();
    assert!(book.edit(&[(0, 0, 2, "changed")], 1).is_err());
    assert_eq!(book.to_json(), before);
}
