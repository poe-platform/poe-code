#[path = "support/spreadsheet_formula.rs"]
mod spreadsheet_formula;
use mcp_protocol_rust::json;
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 256 * 1024 * 1024;

#[test]
fn re2_word_classes_preserve_ascii_and_case_folded_boundaries_through_excel() {
    // Unchanged RE2 parse_test.cc patterns and expected codepoint ranges:
    // 2da0056814cf180480a19f5cf811e7e1c054bf6d. BSD-3-Clause, LICENSE.RE2.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("fixtures/re2-word-classes.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 4);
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
            0xe9, 0x130, 0x131, 0x17f, 0x301, 0x3b2, 0x663, 0x212a, 0x4e2d, 0xff15, 0x1f642,
            0x10ffff,
        ]);
        for &(lo, hi) in &ranges {
            points.extend([lo.saturating_sub(1), lo, hi, hi.saturating_add(1)]);
        }
        let points: Vec<_> = points.into_iter().filter_map(char::from_u32).collect();
        let (flags, atom) = if let Some(atom) = pattern.strip_prefix("(?i)") {
            ("(?i)", atom)
        } else {
            ("", pattern.as_str())
        };
        for (expression, invert) in [
            (pattern.clone(), false),
            (format!("{flags}[{atom}]"), false),
            (format!("{flags}[^{atom}]"), true),
        ] {
            let mut book = Spreadsheet::new();
            let inputs: Vec<_> = points.iter().map(|c| format!("'{c}")).collect();
            // Batch the same reference points through one formula instead of
            // serializing a copy of the generated Excel helper for every point.
            let formula = format!(
                "=ARRAYFORMULA(REGEXMATCH(A1:A{},\"{expression}\"))",
                points.len()
            );
            let mut edits: Vec<_> = inputs
                .iter()
                .enumerate()
                .map(|(row, text)| (0, row, 0, text.as_str()))
                .collect();
            edits.push((0, 0, 1, &formula));
            book.edit(&edits, LIMIT).unwrap();
            for stage in 0..3 {
                for (row, c) in points.iter().enumerate() {
                    let matched = ranges
                        .iter()
                        .any(|&(lo, hi)| (lo..=hi).contains(&(*c as u32)))
                        ^ invert;
                    assert_eq!(
                        book.display(0, row, 1, LIMIT).unwrap(),
                        if matched { "TRUE" } else { "FALSE" },
                        "{expression:?}, {c:?}, stage {stage}"
                    );
                }
                if stage == 0 {
                    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
                }
                if stage == 1 {
                    book =
                        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
                }
            }
        }
    }
}

#[test]
fn word_class_unions_complements_quotes_and_scoped_flags_keep_their_meaning() {
    for (pattern, subject, expected) in [
        (r"(?i)[a\W]", "a", "TRUE"),
        (r"(?i)[a\W]", "K", "FALSE"),
        (r"(?i)[a\W]", "K", "FALSE"),
        (r"(?i)[a\W]", "é", "TRUE"),
        (r"(?i)[^a\W]", "a", "FALSE"),
        (r"(?i)[^a\W]", "K", "TRUE"),
        (r"(?i)[^a\W]", "é", "FALSE"),
        (r"[a\W\W]", "é", "TRUE"),
        (r"[\W][\W]", "éβ", "TRUE"),
        (r"[^\W][\W]", "aé", "TRUE"),
        (r"[\w\W]", "é", "TRUE"),
        (r"[^\w\W]", "é", "FALSE"),
        (r"(?i)\w(?-i:\W)", "KK", "TRUE"),
        (r"(?i)\w(?-i:\W)", "Kk", "FALSE"),
        (r"[\Q]\W\E\w]", "]", "#VALUE!"),
        (r"[\Q]\W\E\w]", "é", "#VALUE!"),
        (r"[\Q]\W\E\W]", "é", "#VALUE!"),
        (r"[]\W]", "]", "TRUE"),
        (r"[^]\W]", "a", "TRUE"),
        (r"[a-\W]", "é", "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, subject),
                (0, 0, 1, pattern),
                (0, 0, 2, "=REGEXMATCH(A1,B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(
            book.display(0, 0, 2, LIMIT).unwrap(),
            expected,
            "{pattern:?} {subject:?}"
        );
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            excel.display(0, 0, 2, LIMIT).unwrap(),
            expected,
            "Excel {pattern:?} {subject:?}"
        );
    }
}

#[test]
fn dynamic_word_patterns_keep_sheets_captures_separate_from_excel() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "éalphaβ"),
            (0, 0, 1, r"(\w+)"),
            (0, 0, 2, "=REGEXEXTRACT(A1,B1)"),
            (0, 1, 2, "=REGEXREPLACE(A1,B1,\"|\")"),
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
        for (row, want) in ["alpha", "é|β", "éalphaβ"].iter().enumerate() {
            assert_eq!(current.display(0, row, 2, LIMIT).unwrap(), *want);
        }
        current.edit(&[(0, 0, 1, r"(\W+)")], LIMIT).unwrap();
        for (row, want) in ["é", "|alpha|", "#N/A"].iter().enumerate() {
            assert_eq!(current.display(0, row, 2, LIMIT).unwrap(), *want);
        }
        current
            .edit(&[(0, 0, 0, "Kſé"), (0, 0, 1, r"(?i)(\w+)")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "Kſ");
        current.edit(&[(0, 0, 1, r"(?i)(\W+)")], LIMIT).unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "é");
    }
}

#[test]
fn word_class_exports_preserve_class_structure_and_quoted_escapes() {
    let terminal =
        "_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._a)+ISLOGICAL(_xlpm._a),#VALUE!,_xlpm._a),_xlpm._b)";
    for (pattern, expected) in [
        (r"\w", "[0-9A-Za-z_]"),
        (r"\W", "[^0-9A-Za-z_]"),
        (r"[\w]", "[0-9A-Za-z_]"),
        (r"[^\W]", r"(?:(?=[0-9A-Za-z_])[^\P{Any}])"),
        (r"[[:^digit:]\W]", r"(?:[^0-9A-Za-z_]|[[:^digit:]\P{Any}])"),
        (r"[[\w]", "[[0-9A-Za-z_]"),
        (r"\Q\w\W\E", r"\Q\w\W\E"),
        (r"\\w\\W", r"\\w\\W"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, &format!("=REGEXMATCH(\"a\",\"{pattern}\")"))],
            LIMIT,
        )
        .unwrap();
        let formula = spreadsheet_formula::exported_formula(&book, LIMIT);
        assert_eq!(formula.matches(terminal).count(), 1);
        let inspect = formula.replace(terminal, "_xlpm._b");
        book.edit(&[(0, 0, 1, &format!("={inspect}"))], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected, "{pattern}");
    }
}

#[test]
fn saved_word_helpers_upgrade_without_losing_authored_formulas() {
    // Stored helper expressions from Poe Code e5a5c834, before word classes.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("fixtures/regex-words-legacy.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |v: &json::Value| {
        let json::Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    let mut legacy = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        legacy
            .edit(&[(0, row, 0, &format!("={}", text(&case[1])))], LIMIT)
            .unwrap();
        let cell = legacy.sheets[0].cells.get_mut(&(row, 0)).unwrap();
        let code = text(&case[2]);
        cell.formula = Some(code.clone());
        cell.openformula = Some(format!("msoxl:={code}"));
    }
    let book = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for current in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, want) in ["FALSE", "é|β", "alpha"].iter().enumerate() {
            assert_eq!(
                current.display(0, row, 0, LIMIT).unwrap(),
                *want,
                "row {row}"
            );
        }
    }
}
