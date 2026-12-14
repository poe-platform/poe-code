use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn sheets_matches_all_original_re2_word_boundary_cases() {
    // Unchanged inputs from RE2 2da0056814cf180480a19f5cf811e7e1c054bf6d,
    // re2/testing/search_test.cc, complete Word/Non-word boundary groups,
    // including the non-ASCII cases. BSD-3-Clause, LICENSE.RE2. Expected
    // partial matches were evaluated with Go's standard RE2 regexp engine.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-word-boundaries.json"),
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
        let text = |value: &json::Value| {
            let json::Value::String(units) = value else {
                panic!()
            };
            String::from_utf16(units).unwrap()
        };
        let pattern = text(&case[0]);
        let subject = text(&case[1]);
        let json::Value::Bool(matched) = case[2] else {
            panic!()
        };
        let row = expected.len();
        let n = row + 1;
        book.edit(
            &[
                (0, row, 0, &format!("'{}", subject)),
                (0, row, 1, &format!("'{}", pattern)),
                (0, row, 2, &format!("=REGEXMATCH(A{n},B{n})")),
            ],
            LIMIT,
        )
        .unwrap();
        expected.push((pattern, subject, matched));
    }
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for current in [&book, &json, &excel] {
        for (row, (pattern, subject, matched)) in expected.iter().enumerate() {
            assert_eq!(
                current.display(0, row, 2, LIMIT).unwrap(),
                if *matched { "TRUE" } else { "FALSE" },
                "{pattern:?} {subject:?}"
            );
        }
    }
}

#[test]
fn previously_saved_sheets_word_boundaries_upgrade_without_losing_formulas() {
    // Produced by Poe Code 23a06a7f before ASCII boundary support.
    let source = mcp_protocol_rust::json::parse(
        include_bytes!("../fixtures/regex-boundaries-legacy.json"),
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
            (1, "alpha"),
            (2, "é|alpha|β"),
            (3, "TRUE"),
            (4, "TRUE"),
        ] {
            assert_eq!(
                reopened.display(0, row, 0, LIMIT).unwrap(),
                expected,
                "legacy row {row}"
            );
        }
    }
}
