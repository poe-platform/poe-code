use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 128 * 1024 * 1024;

fn check(book: &Spreadsheet, expected: &[&str]) {
    for (row, expected) in expected.iter().enumerate() {
        assert_eq!(
            book.display(0, row, 0, LIMIT).unwrap(),
            *expected,
            "row {row}"
        );
    }
}

#[test]
fn excel_vertical_space_and_sheets_vertical_tabs_keep_distinct_results() {
    let mut book = Spreadsheet::new();
    let formulas = [
        r#"=REGEXTEST(CHAR(10),"\v")"#,
        r#"=REGEXTEST("A","\V")"#,
        r#"=REGEXMATCH(CHAR(10),"\v")"#,
        r#"=REGEXMATCH(CHAR(11),"\v")"#,
        r#"=REGEXMATCH("A","\V")"#,
        r#"=REGEXREPLACE("a"&CHAR(10)&"b","\v","|",0)"#,
        r#"=REGEXREPLACE("a"&CHAR(10)&"b","\v","|")"#,
        r#"=REGEXREPLACE("a"&CHAR(11)&"b","\v","|")"#,
        r#"=REGEXEXTRACT(CHAR(10)&"a","\v(.)",2)"#,
        r#"=REGEXEXTRACT(CHAR(10)&"a","\v(.)")"#,
        r#"=REGEXEXTRACT(CHAR(11)&"a","\v(.)")"#,
        r#"=REGEXMATCH("\v","\\v")"#,
        r#"=REGEXMATCH("\v","\Q\v\E")"#,
        r#"=REGEXMATCH(CHAR(11)&CHAR(11),"\v\v")"#,
        r#"=REGEXMATCH("\V","\Q\V\E")"#,
        r#"=REGEXMATCH("\V","\\V")"#,
        r#"=REGEXMATCH(CHAR(10),"[\v]")"#,
        r#"=REGEXMATCH(CHAR(11),"[\v]")"#,
        r#"=REGEXMATCH("A","[^\V]")"#,
    ];
    for (row, formula) in formulas.into_iter().enumerate() {
        book.edit(&[(0, row, 0, formula)], LIMIT).unwrap();
    }
    let expected = [
        "TRUE", "TRUE", "FALSE", "TRUE", "#VALUE!", "a|b", "a\nb", "a|b", "a", "#N/A", "a", "TRUE",
        "TRUE", "TRUE", "TRUE", "TRUE", "FALSE", "TRUE", "#VALUE!",
    ];
    check(&book, &expected);
    check(
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &expected,
    );
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    for part in &mut parts {
        if part.name.ends_with(".xml") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("ssc:openformula=", "ssc:ignored=")
                .into_bytes();
        }
    }
    check(
        &Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap(),
        &expected,
    );
}

#[test]
fn previously_saved_sheets_patterns_keep_their_dialect() {
    // Produced by Poe Code ed2be8f before vertical-space support.
    let source = mcp_protocol_rust::json::parse(
        include_bytes!("../fixtures/regex-vertical-legacy.json"),
        Default::default(),
    )
    .unwrap();
    let mcp_protocol_rust::json::Value::Array(cases) = source else {
        panic!()
    };
    let mut legacy = Spreadsheet::new();
    for case in cases {
        let mcp_protocol_rust::json::Value::Array(case) = case else {
            panic!()
        };
        let mcp_protocol_rust::json::Value::Number(row) = case[0] else {
            panic!()
        };
        let text = |value: &mcp_protocol_rust::json::Value| {
            let mcp_protocol_rust::json::Value::String(s) = value else {
                panic!()
            };
            String::from_utf16(s).unwrap()
        };
        let display = text(&case[1]);
        let code = text(&case[2]);
        let row = row as usize;
        legacy
            .edit(&[(0, row, 0, &format!("={display}"))], LIMIT)
            .unwrap();
        let cell = legacy.sheets[0].cells.get_mut(&(row, 0)).unwrap();
        cell.formula = Some(code.clone());
        cell.openformula = Some(format!("msoxl:={code}"));
        for array in &mut legacy.sheets[0].arrays {
            if array.range[0] == row {
                array.expression = code.clone();
                array.openformula = Some(format!("msoxl:={code}"));
            }
        }
    }
    let book = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for reopened in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, expected) in [
            (0, "FALSE"),
            (2, "a\nb"),
            (4, "#N/A"),
            (6, "FALSE"),
            (8, "FALSE"),
            (9, "TRUE"),
            (10, "FALSE"),
            (12, "FALSE"),
        ] {
            assert_eq!(
                reopened.display(0, row, 0, LIMIT).unwrap(),
                expected,
                "legacy row {row}"
            );
        }
    }
}

#[test]
fn original_pcre2_vertical_space_cases_survive_json_and_excel() {
    // PCRE2 10.46 b2bd4254b379b9d7dc9a3dda060a7e27009ccdff,
    // testdata/test{input,output}{1,5}. The original expected captures are
    // unchanged. PCRE2's LICENCE.md places testdata in the public domain.
    let json = mcp_protocol_rust::json::parse(
        include_bytes!("../fixtures/pcre2-vertical-space.json"),
        Default::default(),
    )
    .unwrap();
    let mcp_protocol_rust::json::Value::Array(cases) = json else {
        panic!()
    };
    assert_eq!(cases.len(), 31);
    let mut book = Spreadsheet::new();
    let mut expected = Vec::new();
    for (row, case) in cases.iter().enumerate() {
        let mcp_protocol_rust::json::Value::Array(case) = case else {
            panic!()
        };
        let text = |v: &mcp_protocol_rust::json::Value| {
            let mcp_protocol_rust::json::Value::String(s) = v else {
                panic!()
            };
            String::from_utf16(s).unwrap()
        };
        let pattern = text(&case[0]);
        let subject = text(&case[1]);
        book.edit(
            &[
                (0, row, 0, &subject),
                (0, row, 1, &pattern),
                (
                    0,
                    row,
                    2,
                    &format!("=REGEXEXTRACT(A{},B{},0)", row + 1, row + 1),
                ),
            ],
            LIMIT,
        )
        .unwrap();
        expected.push(if case[2] == mcp_protocol_rust::json::Value::Null {
            "#N/A".into()
        } else {
            text(&case[2])
        });
    }
    for stage in 0..3 {
        for (row, expected) in expected.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 2, LIMIT).unwrap(),
                *expected,
                "PCRE2 case {row} stage {stage}"
            );
        }
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn vertical_space_boundaries_quotes_and_local_bindings_remain_distinct() {
    use safe_bash_rust::commands::search::ZeroRegex;
    let vertical = [10, 11, 12, 13, 0x85, 0x2028, 0x2029];
    for pattern in [r"\v", r"[\v]", r"[^\V]", r"\V", r"[\V]", r"[^\v]"] {
        let inverted = [r"\V", r"[\V]", r"[^\v]"].contains(&pattern);
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(&format!("^(?:{pattern})$"), false, &mut work)
            .unwrap()
            .unwrap();
        for point in [
            0, 9, 10, 11, 12, 13, 14, 32, 0x84, 0x85, 0x86, 0x180e, 0x2027, 0x2028, 0x2029, 0x202a,
            0x1f642, 0x10ffff,
        ] {
            let text = char::from_u32(point).unwrap().to_string();
            assert_eq!(
                regex
                    .office_matches(&text, false, false, &mut work)
                    .map(|m| !m.is_empty()),
                Some(vertical.contains(&point) ^ inverted),
                "{pattern} U+{point:04X}"
            );
        }
    }
    let mut book = Spreadsheet::new();
    for (formula, want) in [
        (
            r#"=LET(FIND,LAMBDA(x,y,1),REGEXMATCH(CHAR(10),"\v"))"#,
            "FALSE",
        ),
        (
            r#"=LET(REGEXTEST,LAMBDA(x,y,99),REGEXMATCH(CHAR(11),"\v"))"#,
            "TRUE",
        ),
        (r#"=REGEXTEST("\v","\Q\v\E")"#, "TRUE"),
        (r#"=REGEXTEST("\V","\\V")"#, "TRUE"),
        (r#"=REGEXMATCH("\v"&CHAR(11),"\Q\v\E\v")"#, "TRUE"),
        (r#"=REGEXMATCH("\v"&CHAR(10),"\Q\v\E\v")"#, "FALSE"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
    }
    let before = book.to_json();
    assert!(book.edit(&[(0, 0, 0, "changed")], 1).is_err());
    assert_eq!(before, book.to_json());
}

#[test]
fn ordinary_regex_ranges_stay_within_the_application_calculation_budget() {
    let mut book = Spreadsheet::new();
    let mut edits = vec![(0, 0, 0, "item-123")];
    for row in 0..80 {
        edits.push((0, row, 1, r#"=REGEXMATCH($A$1,"[0-9]+")"#));
    }
    book.edit(&edits, 50_000_000).unwrap();
    for row in 0..80 {
        assert_eq!(book.display(0, row, 1, LIMIT).unwrap(), "TRUE");
    }
}
