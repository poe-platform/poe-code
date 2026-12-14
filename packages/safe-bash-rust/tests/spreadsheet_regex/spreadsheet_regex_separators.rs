use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 256 * 1024 * 1024;
#[test]
fn separated_repetitions_preserve_sheets_matching_through_excel() {
    for (formula, expected) in [
        (r#"=REGEXMATCH("aaaaaa","^a{2}(?i){3}$")"#, "TRUE"),
        (r#"=REGEXMATCH("aaaaaa","^a{2}\Q\E{3}$")"#, "TRUE"),
        (r#"=REGEXREPLACE("aaaaaa","a{2}\Q\E{3}","x")"#, "x"),
        (r#"=REGEXMATCH("aaaB","^a(?i){3}b$")"#, "TRUE"),
        (r#"=REGEXMATCH("aaaB","^a(?i)*b$")"#, "TRUE"),
        (r#"=REGEXEXTRACT("aaaa","a(?U)+")"#, "a"),
        (r#"=REGEXEXTRACT("aaaa","a(?U)+?")"#, "aaaa"),
        (r#"=REGEXTEST("aaaaaa","a{2}(?i){3}")"#, "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        for stage in 0..3 {
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{stage}: {formula}"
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

#[test]
fn re2_reference_quotes_flags_and_capture_groups_survive_json_and_excel() {
    use mcp_protocol_rust::json;
    // The complete seven quoted-atom parse cases and empty-quote repeat error
    // from RE2 5723bb8950318135ed9cf4fc76bed988a087f536 parse_test.cc.
    // Quoted patterns are unchanged; matching subjects follow their ASTs.
    // Additional separated-operator cases were checked against that RE2 build.
    // BSD-3-Clause, LICENSE.RE2.
    let text = |v: &json::Value| {
        let json::Value::String(s) = v else { panic!() };
        String::from_utf16(s).unwrap()
    };
    for fixture in [
        include_bytes!("../fixtures/re2-quoted-atoms.json").as_slice(),
        include_bytes!("../fixtures/re2-separated-repetitions.json").as_slice(),
    ] {
        let json::Value::Array(cases) = json::parse(fixture, Default::default()).unwrap() else {
            panic!()
        };
        for case in cases {
            let json::Value::Array(case) = case else {
                panic!()
            };
            let pattern = text(&case[0]);
            let subject = text(&case[1]);
            let (matched, extracted) = match &case[2] {
                json::Value::Null => ("FALSE", vec!["#N/A".into()]),
                json::Value::String(_) => ("#VALUE!", vec!["#VALUE!".into()]),
                json::Value::Array(captures) => (
                    "TRUE",
                    captures[usize::from(captures.len() > 1)..]
                        .iter()
                        .map(|v| {
                            if matches!(v, json::Value::Null) {
                                String::new()
                            } else {
                                text(v)
                            }
                        })
                        .collect(),
                ),
                _ => panic!(),
            };
            let mut book = Spreadsheet::new();
            book.edit(
                &[
                    (0, 0, 0, &format!("'{subject}")),
                    (0, 0, 1, &format!("'{pattern}")),
                    (0, 0, 2, "=REGEXMATCH(A1,B1)"),
                    (0, 0, 3, "=REGEXEXTRACT(A1,B1)"),
                ],
                LIMIT,
            )
            .unwrap();
            for stage in 0..3 {
                assert_eq!(
                    book.display(0, 0, 2, LIMIT).unwrap(),
                    matched,
                    "{stage}: {pattern:?} on {subject:?}"
                );
                for (column, want) in extracted.iter().enumerate() {
                    assert_eq!(
                        book.display(0, 0, 3 + column, LIMIT).unwrap(),
                        *want,
                        "capture {column}, {stage}: {pattern:?} on {subject:?}"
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
fn saved_count_helpers_upgrade_without_changing_authored_input() {
    use mcp_protocol_rust::json;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/regex-separators-legacy.json"),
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
            .edit(&[(0, row, 0, &format!("={}", text(&case[0])))], LIMIT)
            .unwrap();
        let cell = legacy.sheets[0].cells.get_mut(&(row, 0)).unwrap();
        let old = text(&case[1]);
        cell.formula = Some(old.clone());
        cell.openformula = Some(format!("msoxl:={old}"));
    }
    let book = Spreadsheet::from_json(&legacy.to_json(), LIMIT).unwrap();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!()
        };
        assert_eq!(book.input(0, row, 0), format!("={}", text(&case[0])));
        assert!(
            book.sheets[0].cells[&(row, 0)]
                .formula
                .as_ref()
                .unwrap()
                .len()
                < 8192
        );
    }
    for current in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, want) in ["TRUE", "x", "a"].iter().enumerate() {
            assert_eq!(current.display(0, row, 0, LIMIT).unwrap(), *want);
        }
    }
}

#[test]
fn dynamic_pattern_arrays_preserve_types_errors_and_captures() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "aaaa"),
            (0, 1, 0, "aabbbb"),
            (0, 0, 1, "a(?U)+"),
            (0, 1, 1, "(a)(?i){2}(b{2})\\Q\\E{2}"),
            (0, 0, 2, "=ARRAYFORMULA(REGEXEXTRACT(A1:A2,B1:B2))"),
            (0, 3, 0, "=TYPE(REGEXMATCH(\"a\",\"a(?i)*\"))"),
            (0, 4, 0, "=TYPE(REGEXMATCH(\"a\",{\"a(?i)*\"}))"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "a");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "a");
        assert_eq!(current.display(0, 1, 3, LIMIT).unwrap(), "bb");
        assert_eq!(current.display(0, 3, 0, LIMIT).unwrap(), "4");
        assert_eq!(current.display(0, 4, 0, LIMIT).unwrap(), "64");
        current
            .edit(&[(0, 0, 1, "a(?U)+?"), (0, 1, 1, "a{20}(?i){51}")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 2, LIMIT).unwrap(), "aaaa");
        assert_eq!(current.display(0, 1, 2, LIMIT).unwrap(), "#VALUE!");
        let before = current.to_json();
        assert!(current.edit(&[(0, 0, 1, "a(?i)+")], 1).is_err());
        assert_eq!(current.to_json(), before);
    }
}
