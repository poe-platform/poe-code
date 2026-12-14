use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn re2_digit_and_space_ranges_match_at_every_boundary() {
    // RE2 2da0056814cf180480a19f5cf811e7e1c054bf6d,
    // re2/testing/parse_test.cc: unchanged patterns and expected codepoint
    // ranges for the four digit/space shorthands. BSD-3-Clause, LICENSE.RE2.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/re2-ascii-classes.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for case in cases {
        let json::Value::Array(case) = case else {
            panic!()
        };
        let json::Value::String(pattern) = &case[0] else {
            panic!()
        };
        let pattern = String::from_utf16(pattern).unwrap();
        let json::Value::Array(ranges) = &case[1] else {
            panic!()
        };
        let ranges: Vec<_> = ranges
            .iter()
            .map(|range| {
                let json::Value::Array(range) = range else {
                    panic!()
                };
                let (json::Value::Number(lo), json::Value::Number(hi)) = (&range[0], &range[1])
                else {
                    panic!()
                };
                (*lo as u32, *hi as u32)
            })
            .collect();
        let mut points: std::collections::BTreeSet<_> = (0..128).collect();
        points.extend([
            0x85, 0xa0, 0x660, 0x6f0, 0x180e, 0x2003, 0x2028, 0x2029, 0x3000, 0xff10, 0x1d7ce,
            0x10ffff,
        ]);
        for &(lo, hi) in &ranges {
            points.extend([lo.saturating_sub(1), lo, hi, hi.saturating_add(1)]);
        }
        let points: Vec<_> = points.into_iter().filter_map(char::from_u32).collect();
        for (pattern, negate) in [
            (pattern.clone(), false),
            (format!("[{pattern}]"), false),
            (format!("[^{pattern}]"), true),
            (format!("(?i)[{pattern}]"), false),
        ] {
            let mut book = Spreadsheet::new();
            let inputs: Vec<_> = points.iter().map(|c| format!("'{c}")).collect();
            // Batch the same reference points through one formula instead of
            // serializing a copy of the generated Excel helper for every point.
            let formula = format!(
                "=ARRAYFORMULA(REGEXMATCH(A1:A{},\"{pattern}\"))",
                points.len()
            );
            let mut edits: Vec<_> = inputs
                .iter()
                .enumerate()
                .map(|(row, text)| (0, row, 0, text.as_str()))
                .collect();
            edits.push((0, 0, 1, &formula));
            book.edit(&edits, LIMIT).unwrap();
            let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            for current in [&book, &json, &excel] {
                for (row, c) in points.iter().enumerate() {
                    let matched = ranges
                        .iter()
                        .any(|&(lo, hi)| (lo..=hi).contains(&(*c as u32)))
                        != negate;
                    assert_eq!(
                        current.display(0, row, 1, LIMIT).unwrap(),
                        if matched { "TRUE" } else { "FALSE" },
                        "{pattern:?} {c:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn dynamic_digit_and_space_classes_update_captures_without_changing_excel_modes() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "٣12\u{a0}x"),
            (0, 0, 1, r"([\d]+)([\S]+)"),
            (0, 0, 2, "=REGEXEXTRACT(A1,B1)"),
            (0, 1, 2, "=REGEXREPLACE(A1,B1,\"$2-$1\")"),
            (0, 2, 2, "=REGEXEXTRACT(A1,B1,0)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "12");
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), "\u{a0}x");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "٣\u{a0}x-12");
        assert_eq!(current.display(0, 2, 2, LIMIT).unwrap(), "٣12");
        current
            .edit(&[(0, 0, 1, r"([\D]+)([\s]+)")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "#N/A");
        current.edit(&[(0, 0, 0, "٣ x")], LIMIT).unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "٣");
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), " ");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), " -٣x");
    }
}

#[test]
fn saved_sheets_digit_and_space_helpers_upgrade_without_losing_formulas() {
    // Poe Code 2a879a38 helper expressions before ASCII digit/space support.
    let source = mcp_protocol_rust::json::parse(
        include_bytes!("../fixtures/regex-classes-legacy.json"),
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
        for (row, expected) in [(0, "FALSE"), (1, "12"), (2, "٣xx"), (3, "FALSE")] {
            assert_eq!(
                reopened.display(0, row, 0, LIMIT).unwrap(),
                expected,
                "legacy row {row}"
            );
        }
    }
}
