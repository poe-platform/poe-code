use super::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn generated_helpers_do_not_repair_invalid_lambda_parameter_names() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            0,
            r#"=LAMBDA(_xlfn.IFNA,REGEXEXTRACT("item-012","([a-z]+)-(\d+)"))(1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#VALUE!");
}

#[test]
fn sheets_capture_helpers_do_not_capture_authored_local_functions() {
    for formula in [
        r#"=LET(_xlfn.IFNA,LAMBDA(x,y,99),REGEXEXTRACT("item-012","([a-z]+)-(\d+)"))"#,
        r#"=LET(_xlfn.REGEXEXTRACT,LAMBDA(x,y,z,99),REGEXEXTRACT("item-012","([a-z]+)-(\d+)"))"#,
        r#"=LET(_xlfn.LAMBDA,LAMBDA(x,y,z,99),REGEXEXTRACT("item-012","([a-z]+)-(\d+)"))"#,
        r#"=LET(_xlfn.IFNA,LAMBDA(x,y,"012"),REGEXEXTRACT("item-"&_xlfn.IFNA(1,2),"([a-z]+)-(\d+)"))"#,
        r#"=LET(_xlfn.IFNA,LAMBDA(x,y,99),REGEXEXTRACT("item-012",{"([a-z]+)-(\d+)"}))"#,
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let original = book.to_json();
        let mut entries =
            crate::commands::codecs::parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
        for entry in &mut entries {
            if entry.name.ends_with(".xml") {
                entry.content = String::from_utf8(entry.content.clone())
                    .unwrap()
                    .replace("ssc:openformula=", "ssc:ignored=")
                    .into_bytes();
            }
        }
        assert_eq!(book.to_json(), original);
        let standard = Spreadsheet::import_xlsx(
            &crate::commands::codecs::serialize_zip_archive(&entries),
            LIMIT,
        )
        .unwrap();
        for current in [
            &book,
            &Spreadsheet::from_json(&original, LIMIT).unwrap(),
            &standard,
        ] {
            assert_eq!(
                current.display(0, 0, 0, LIMIT).unwrap(),
                "item",
                "{formula}"
            );
            assert_eq!(current.display(0, 0, 1, LIMIT).unwrap(), "012", "{formula}");
        }
    }
}

#[test]
fn regex_scalar_contracts_and_excel_roundtrip() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=REGEXTEST("Hello","hello")"#, "FALSE"),
        (r#"=REGEXTEST("Hello","hello",1)"#, "TRUE"),
        (r#"=REGEXMATCH("abc123","[0-9]+")"#, "TRUE"),
        (r#"=REGEXMATCH(TRUE,"^TRUE$")"#, "#VALUE!"),
        (r#"=REGEXTEST(123,"^123$")"#, "TRUE"),
        (
            r#"=_xlfn.REGEXEXTRACT("2024-01-15","(\d{4})-\d{2}-\d{2}")"#,
            "2024-01-15",
        ),
        (r#"=REGEXEXTRACT("É12","(é)([0-9]+)",0,1)"#, "É12"),
        (
            r#"=REGEXREPLACE("JamesBond","([A-Z][a-z]+)([A-Z][a-z]+)","$2, $1 $2")"#,
            "Bond, James Bond",
        ),
        (r#"=REGEXREPLACE("a1 b2 c3","[0-9]","X",2)"#, "a1 bX c3"),
        (r#"=REGEXREPLACE("a1 b2 c3","[0-9]","X",-1)"#, "a1 b2 cX"),
        (r#"=REGEXREPLACE("a1 b2 c3","[0-9]","X",9)"#, "a1 b2 c3"),
        (r#"=REGEXREPLACE("aA","a","X",,1)"#, "XX"),
        (r#"=REGEXREPLACE("é","","-")"#, "-é-"),
        // Three arguments use Sheets/RE2 iteration; an explicit occurrence
        // argument selects Excel/PCRE's nonempty retry after an empty match.
        (r#"=REGEXREPLACE("a",".*?","-")"#, "-a-"),
        (r#"=REGEXREPLACE("a",".*?","-",0)"#, "---"),
        (r#"=REGEXREPLACE("ab","(a)(z)?","$2$1$$$0")"#, "a$ab"),
        (r#"=REGEXEXTRACT("abc","(?<=a)b")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT("abc","(?<=a)b",0)"#, "b"),
        (r#"=REGEXTEST("aabb","(.)\1")"#, "TRUE"),
        (r#"=REGEXEXTRACT("hello","[0-9]+")"#, "#N/A"),
        (r#"=REGEXTEST("hello","[")"#, "#VALUE!"),
        (r#"=REGEXREPLACE("hello","[","x")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT("hello",".",3)"#, "#VALUE!"),
        (r#"=REGEXTEST("hello",".",2)"#, "#VALUE!"),
        (r#"=REGEXTEST(#REF!,".")"#, "#REF!"),
        (r#"=REGEXREPLACE("hello",".",#N/A)"#, "#N/A"),
        (r#"=REGEXMATCH("hello",".",1,0)"#, "#ERROR!"),
        (r#"=REGEXEXTRACT("hello")"#, "#ERROR!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            excel.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "Excel: {formula}"
        );
    }
}

#[test]
fn regex_extract_spills_captures_all_matches_and_preserves_text() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, r#"=REGEXEXTRACT("é12 é003","(é)([0-9]+)",2)"#),
            (0, 2, 0, r#"=REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1)"#),
            (0, 4, 0, r#"=REGEXEXTRACT("b","(a)?(b)",2)"#),
            (0, 6, 0, r#"=REGEXEXTRACT("012 003","[0-9]+",1)"#),
        ],
        LIMIT,
    )
    .unwrap();
    for restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, c, expected) in [
            (0, 0, "é"),
            (0, 1, "12"),
            (2, 0, "Lonely"),
            (2, 1, "Planet"),
            (4, 0, ""),
            (4, 1, "b"),
            (6, 0, "012"),
            (6, 1, "003"),
        ] {
            assert_eq!(
                restored.display(0, r, c, LIMIT).unwrap(),
                expected,
                "{r},{c}"
            );
        }
    }
}

#[test]
fn regex_broadcast_arrays_tables_and_map_recalculate() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Code"),
            (0, 1, 0, "item-12"),
            (0, 2, 0, "item-34"),
            (0, 3, 0, "none"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Items", [0, 0, 3, 0], LIMIT).unwrap();
    book.edit(
        &[
            (0, 1, 2, r#"=REGEXEXTRACT(Items[Code],"[0-9]+")"#),
            (0, 1, 4, r#"=REGEXTEST(Items[Code],{"item","34"})"#),
            (
                0,
                6,
                0,
                r#"=MAP({"a1";"b2"},LAMBDA(x,REGEXREPLACE(x,"[0-9]","!")))"#,
            ),
            (0, 9, 0, r#"=REGEXEXTRACT({"a1";"b2"},"(.)(.)",2)"#),
        ],
        LIMIT,
    )
    .unwrap();
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (r, c, e) in [
            (1, 2, "12"),
            (2, 2, "34"),
            (3, 2, "#N/A"),
            (1, 4, "TRUE"),
            (1, 5, "FALSE"),
            (2, 5, "TRUE"),
            (6, 0, "a!"),
            (7, 0, "b!"),
            (9, 0, "a"),
            (10, 0, "b"),
        ] {
            assert_eq!(restored.display(0, r, c, LIMIT).unwrap(), e, "{r},{c}");
        }
        restored.edit(&[(0, 2, 0, "item-56")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 2, 2, LIMIT).unwrap(), "56");
        assert_eq!(restored.display(0, 2, 5, LIMIT).unwrap(), "FALSE");
    }
}

#[test]
fn regex_compilation_is_reused_and_expensive_edits_roll_back() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, r#"=REGEXTEST(SEQUENCE(1000),"[0-9]+")"#)],
        2_000_000,
    )
    .unwrap();
    assert_eq!(book.display(0, 999, 0, LIMIT).unwrap(), "TRUE");
    let before = book.to_json();
    assert!(
        book.edit(
            &[(0, 0, 0, r#"=REGEXTEST(REPT("a",50)&"b","(a+)+$")"#)],
            100_000
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    book.edit(
        &[(
            0,
            0,
            0,
            r#"=REGEXREPLACE(REPT("a",1000),"a",REPT("x",100))"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#VALUE!");
}

#[test]
fn regex_spill_obstacles_and_legacy_intersection_survive_reopening() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "item-12"),
            (0, 1, 0, "item-34"),
            (0, 2, 0, "none"),
            // This fixture models an imported legacy Excel formula, not a
            // newly authored Sheets call (which exports a dynamic LAMBDA).
            (0, 1, 1, r#"=_xlfn.REGEXEXTRACT(A1:A3,"[0-9]+")"#),
            (0, 6, 0, r#"=REGEXEXTRACT("one two","[a-z]+",1)"#),
            (0, 6, 1, "obstacle"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 6, 0, LIMIT).unwrap(), "#SPILL!");
    let mut cell = book.sheets[0].cells[&(1, 1)].clone();
    cell.legacy_formula = true;
    book.replace_cells(vec![(0, 1, 1, Some(cell))], LIMIT)
        .unwrap();
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.display(0, 1, 1, LIMIT).unwrap(), "34");
        assert_eq!(restored.display(0, 2, 1, LIMIT).unwrap(), "");
        assert_eq!(restored.display(0, 6, 1, LIMIT).unwrap(), "obstacle");
        restored.edit(&[(0, 6, 1, "")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 6, 0, LIMIT).unwrap(), "one");
        assert_eq!(restored.display(0, 6, 1, LIMIT).unwrap(), "two");
        restored.edit(&[(0, 1, 0, "item-56")], LIMIT).unwrap();
        assert_eq!(restored.display(0, 1, 1, LIMIT).unwrap(), "56");
    }
}

#[test]
fn regex_unicode_replacement_lengths_and_per_element_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, r#"=REGEXREPLACE("a","a",REPT("😀",16383)&"x")"#),
            (0, 1, 0, r#"=REGEXREPLACE("ab","a",REPT("😀",16383)&"x")"#),
            (0, 3, 0, r#"=REGEXTEST({"a",#N/A,"a"},{"a","a","["})"#),
            (0, 5, 0, r#"=REGEXREPLACE({"a","b"},".",{"$0!",#REF!})"#),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        book.display(0, 0, 0, LIMIT).unwrap().encode_utf16().count(),
        32767
    );
    assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "#VALUE!");
    for (r, c, e) in [
        (3, 0, "TRUE"),
        (3, 1, "#N/A"),
        (3, 2, "#VALUE!"),
        (5, 0, "a!"),
        (5, 1, "#REF!"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), e);
    }
}

// Google Sheets' capture default, including all groups as adjacent columns:
// https://support.google.com/docs/answer/3098244.
#[test]
fn sheets_regexextract_defaults_to_captures_and_falls_back_to_whole_matches() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (
            r#"=REGEXEXTRACT("2024-01-15","(\d{4})-\d{2}-\d{2}")"#,
            vec!["2024"],
        ),
        (
            r#"=REGEXEXTRACT("You can also extract multiple values from text.","You can also (\w+) multiple (\w+) from text.")"#,
            vec!["extract", "values"],
        ),
        (
            r#"=REGEXEXTRACT("111aaa111","(\d+)([a-z]+)(\d+)")"#,
            vec!["111", "aaa", "111"],
        ),
        (
            r#"=REGEXEXTRACT("abcd","((((a)b)c)d)")"#,
            vec!["abcd", "abc", "ab", "a"],
        ),
        (
            r#"=REGEXEXTRACT("我的生日20220104","生日(?:2022)(\d+)")"#,
            vec!["0104"],
        ),
        (r#"=REGEXEXTRACT("number 241 and 17","\d+")"#, vec!["241"]),
        (r#"=REGEXEXTRACT("b","(a)?(b)")"#, vec!["", "b"]),
        (r#"=REGEXEXTRACT("abc","missing")"#, vec!["#N/A"]),
        (r#"=REGEXEXTRACT("abc","[")"#, vec!["#VALUE!"]),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.input(0, 0, 0), formula);
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for current in [&book, &json, &excel] {
            for (column, text) in expected.iter().enumerate() {
                assert_eq!(
                    current.display(0, 0, column, LIMIT).unwrap(),
                    *text,
                    "{formula} column {column}"
                );
            }
            assert_eq!(
                current.display(0, 0, expected.len(), LIMIT).unwrap(),
                "",
                "old capture spill {formula}"
            );
        }
    }
}

#[test]
fn sheets_regexextract_respects_scopes_explicit_excel_modes_and_errors() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=regexextract("ab","(a)b")"#, "a"),
        (r#"=REGEXEXTRACT("ab","(a)b""#, "a"),
        (r#"=_xlfn.REGEXEXTRACT("ab","(a)b")"#, "ab"),
        (r#"=REGEXEXTRACT("ab","(a)b",0)"#, "ab"),
        (r#"=REGEXEXTRACT("AB","(a)b",0,1)"#, "AB"),
        (r#"=REGEXEXTRACT("ab","(a)b",)"#, "ab"),
        (
            r#"=LET(REGEXEXTRACT,LAMBDA(x,y,x&y),REGEXEXTRACT("ab","(a)b"))"#,
            "ab(a)b",
        ),
        (
            r#"=LAMBDA(REGEXEXTRACT,REGEXEXTRACT("ab","(a)b"))(LAMBDA(x,y,x&y))"#,
            "ab(a)b",
        ),
        (
            r#"=LET(_regex_text,"ab",_regex_pattern,"(a)b",REGEXEXTRACT(_regex_text,_regex_pattern))"#,
            "a",
        ),
        (
            r#"=REGEXEXTRACT(REGEXEXTRACT("item-012","item-(\d+)"),"(0)\d+")"#,
            "0",
        ),
        (r#"=INDEX(REGEXEXTRACT("a12","(.)(\d+)"),1,2)"#, "12"),
        (r#"=REGEXEXTRACT("a,b)","(a),b\)")"#, "a"),
        (r#"=REGEXEXTRACT("ab",#REF!)"#, "#REF!"),
        (r#"=REGEXEXTRACT(#N/A,"(a)")"#, "#N/A"),
        (r#"=REGEXEXTRACT("ab","(.)",2,0,0)"#, "#ERROR!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for current in [&book, &json, &excel] {
            assert_eq!(
                current.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{formula}: {}",
                current.input(0, 0, 0)
            );
        }
    }
}

#[test]
fn sheets_regexextract_updates_ranges_spills_and_preserves_array_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "a12"),
            (0, 1, 0, "b34"),
            (0, 2, 0, "missing"),
            (0, 0, 1, "([a-z])(\\d+)"),
            (0, 0, 3, "=REGEXEXTRACT(A1,B1)"),
            (0, 2, 3, r#"=REGEXEXTRACT(A1:A3,"(\d+)")"#),
            (0, 6, 3, r#"=REGEXEXTRACT(A1:A2,"(.)(\d+)")"#),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, c, text) in [
            (0, 3, "a"),
            (0, 4, "12"),
            (2, 3, "12"),
            (3, 3, "34"),
            (4, 3, "#N/A"),
            (6, 3, "a"),
            (7, 3, "b"),
        ] {
            assert_eq!(current.display(0, r, c, LIMIT).unwrap(), text, "{r},{c}");
        }
        current.edit(&[(0, 0, 0, "c056")], LIMIT).unwrap();
        assert_eq!(current.display(0, 0, 4, LIMIT).unwrap(), "056");
        current.edit(&[(0, 0, 1, "\\d+")], LIMIT).unwrap();
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), "056");
        assert_eq!(current.display(0, 0, 4, LIMIT).unwrap(), "");
        current
            .edit(&[(0, 0, 4, "occupied"), (0, 0, 1, "(.)(\\d+)")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 0, 3, LIMIT).unwrap(), "#SPILL!");
        assert_eq!(current.display(0, 0, 4, LIMIT).unwrap(), "occupied");
    }
}

// Sheets ARRAYFORMULA expands each source row's captures into columns.
// Observed in the public example linked from https://webapps.stackexchange.com/q/144031:
// exported TEXTJOIN/INDEX results include both captures across a column of patterns.
#[test]
fn sheets_arrayformula_regexextract_expands_captures_down_and_across() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "item-012"),
            (0, 1, 0, "record-003"),
            (
                0,
                0,
                2,
                r#"=ARRAYFORMULA(REGEXEXTRACT(A1:A2,"([a-z]+)-(\d+)"))"#,
            ),
            (
                0,
                4,
                0,
                r#"=ARRAYFORMULA(REGEXEXTRACT("a12",{"(.)(\d+)";"(.)(.)\d"}))"#,
            ),
            (
                0,
                8,
                0,
                r#"=TEXTJOIN("|",TRUE,ARRAYFORMULA(REGEXEXTRACT({"a12";"b34"},"(.)(\d+)")))"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, c, text) in [
            (0, 2, "item"),
            (0, 3, "012"),
            (1, 2, "record"),
            (1, 3, "003"),
            (4, 0, "a"),
            (4, 1, "12"),
            (5, 0, "a"),
            (5, 1, "1"),
            (8, 0, "a|12|b|34"),
        ] {
            assert_eq!(
                current.display(0, r, c, LIMIT).unwrap(),
                text,
                "{r},{c}: {}",
                current.input(0, r, c)
            );
        }
    }
}

#[test]
fn sheets_array_captures_preserve_errors_optional_groups_and_clear_old_spills() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Codes"),
            (0, 1, 0, "a12"),
            (0, 2, 0, "b003"),
            (0, 3, 0, "none"),
            (0, 0, 1, "(.)(\\d+)"),
            (0, 1, 3, "=ARRAYFORMULA(REGEXEXTRACT(Codes[Codes],B1))"),
            (0, 1, 6, "=REGEXEXTRACT(Codes[Codes],B1)"),
            (
                0,
                6,
                0,
                r#"=ARRAYFORMULA(REGEXEXTRACT({"b";"ab";#REF!},"(a)?(b)"))"#,
            ),
            (
                0,
                10,
                0,
                r#"=ARRAYFORMULA(REGEXEXTRACT({"a12";"b34"},{"(.)(\d+)";"["}))"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Codes", [0, 0, 3, 0], LIMIT).unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, c, text) in [
            (1, 3, "a"),
            (1, 4, "12"),
            (2, 3, "b"),
            (2, 4, "003"),
            (3, 3, "#N/A"),
            (3, 4, ""),
            (1, 6, "a"),
            (2, 6, "b"),
            (6, 0, ""),
            (6, 1, "b"),
            (7, 0, "a"),
            (7, 1, "b"),
            (8, 0, "#REF!"),
            (8, 1, ""),
            (10, 0, "a"),
            (10, 1, "12"),
            (11, 0, "#VALUE!"),
            (11, 1, ""),
        ] {
            assert_eq!(current.display(0, r, c, LIMIT).unwrap(), text, "{r},{c}");
        }
        current.edit(&[(0, 2, 0, "z056")], LIMIT).unwrap();
        assert_eq!(current.display(0, 2, 3, LIMIT).unwrap(), "z");
        assert_eq!(current.display(0, 2, 4, LIMIT).unwrap(), "056");
        current.edit(&[(0, 0, 1, "\\d+")], LIMIT).unwrap();
        assert_eq!(current.display(0, 2, 3, LIMIT).unwrap(), "056");
        assert_eq!(current.display(0, 2, 4, LIMIT).unwrap(), "");
        current
            .edit(&[(0, 2, 4, "occupied"), (0, 0, 1, "(.)(\\d+)")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 1, 3, LIMIT).unwrap(), "#SPILL!");
        assert_eq!(current.display(0, 2, 4, LIMIT).unwrap(), "occupied");
    }
}

#[test]
fn sheets_array_captures_use_bounded_linear_output_and_roll_back_limited_edits() {
    // The Rust matcher charges its backtracking states as well as the output.
    // Keep a fixed per-row budget across a tenfold increase in input size.
    for n in [1_000, 10_000] {
        let mut book = Spreadsheet::new();
        let formula = format!(r#"=ARRAYFORMULA(REGEXEXTRACT("x"&SEQUENCE({n}),"(x)(\d+)"))"#);
        book.edit(&[(0, 0, 0, &formula)], n * 40_000).unwrap();
        assert_eq!(book.display(0, n - 1, 0, LIMIT).unwrap(), "x");
        assert_eq!(book.display(0, n - 1, 1, LIMIT).unwrap(), n.to_string());
        let before = book.to_json();
        assert!(
            book.edit(
                &[(
                    0,
                    0,
                    0,
                    r#"=ARRAYFORMULA(REGEXEXTRACT("x"&SEQUENCE(100000),"(x)(\d+)"))"#,
                )],
                100_000
            )
            .is_err()
        );
        assert_eq!(book.to_json(), before);
    }
}

// Excel 365's captured result for a spilled range is one capture per source.
// Example and screenshots: https://superuser.com/questions/1869746/
#[test]
fn excel_regexextract_capture_arrays_keep_the_input_shape() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 1, r"(\d+).(\d+)"),
            (0, 1, 1, "100x110\n200x220\n300x330"),
            (0, 4, 1, "=TRANSPOSE(_xlfn.REGEXEXTRACT(B2,B1,1,1))"),
            (0, 4, 2, "=_xlfn.REGEXEXTRACT(B5#,$B$1,2,1)"),
            (0, 4, 5, "=ARRAYFORMULA(REGEXEXTRACT(B5#,$B$1))"),
            (0, 4, 8, "=_xlfn.REGEXEXTRACT(B5,$B$1,2,1)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, first, second) in [(4, "100", "110"), (5, "200", "220"), (6, "300", "330")] {
            assert_eq!(current.display(0, row, 2, LIMIT).unwrap(), first);
            assert_eq!(current.display(0, row, 3, LIMIT).unwrap(), "");
            assert_eq!(current.display(0, row, 5, LIMIT).unwrap(), first);
            assert_eq!(current.display(0, row, 6, LIMIT).unwrap(), second);
        }
        assert_eq!(current.display(0, 4, 8, LIMIT).unwrap(), "100");
        assert_eq!(current.display(0, 4, 9, LIMIT).unwrap(), "110");
        current
            .edit(&[(0, 1, 1, "007x009\n012x015")], LIMIT)
            .unwrap();
        assert_eq!(current.display(0, 4, 2, LIMIT).unwrap(), "007");
        assert_eq!(current.display(0, 5, 2, LIMIT).unwrap(), "012");
        assert_eq!(current.display(0, 6, 2, LIMIT).unwrap(), "");
        assert_eq!(current.display(0, 5, 6, LIMIT).unwrap(), "015");
        current.edit(&[(0, 5, 2, "occupied")], LIMIT).unwrap();
        assert_eq!(current.display(0, 4, 2, LIMIT).unwrap(), "#SPILL!");
        assert_eq!(current.display(0, 5, 2, LIMIT).unwrap(), "occupied");
    }
}

#[test]
fn excel_capture_arrays_preserve_first_optional_capture_and_element_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (
                0,
                0,
                0,
                r#"=_xlfn.REGEXEXTRACT({"b","ab";"no",#REF!},"(a)?(b)",2)"#,
            ),
            (
                0,
                4,
                0,
                r#"=_xlfn.REGEXEXTRACT({"a12";"b34"},{"(.)(\d+)","["},2)"#,
            ),
            (
                0,
                8,
                0,
                r#"=_xlfn.REGEXEXTRACT({"a12";"b34"},"(.)(\d+)",{0,2})"#,
            ),
            (
                0,
                12,
                0,
                r#"=ARRAYFORMULA(REGEXEXTRACT({"a12","b34"},"(.)(\d+)"))"#,
            ),
            (0, 15, 0, r#"=REGEXEXTRACT({"a12";"b34"},"[0-9]",1)"#),
            (
                0,
                18,
                0,
                r#"=TEXTJOIN("|",FALSE,_xlfn.REGEXEXTRACT({"a12";"b34"},"(.)(\d+)",2))"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    for current in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (r, c, text) in [
            (0, 0, ""),
            (0, 1, "a"),
            (1, 0, "#N/A"),
            (1, 1, "#REF!"),
            (4, 0, "a"),
            (4, 1, "#VALUE!"),
            (5, 0, "b"),
            (5, 1, "#VALUE!"),
            (8, 0, "a12"),
            (8, 1, "a"),
            (9, 0, "b34"),
            (9, 1, "b"),
            (12, 0, "#CALC!"),
            (12, 1, "#CALC!"),
            (15, 0, "#CALC!"),
            (16, 0, "#CALC!"),
            (18, 0, "a|b"),
        ] {
            assert_eq!(current.display(0, r, c, LIMIT).unwrap(), text, "{r},{c}");
        }
    }
}

#[test]
fn sheets_word_boundaries_are_ascii_and_survive_standard_excel() {
    let cases = [
        (r#"=REGEXMATCH("é","\b")"#, "FALSE"),
        (r#"=REGEXMATCH("é","\B")"#, "TRUE"),
        (r#"=REGEXMATCH("éa","\ba")"#, "TRUE"),
        (r#"=REGEXMATCH("áxβ","\bx\b")"#, "TRUE"),
        (r#"=REGEXMATCH("áxβ","\Bx\B")"#, "FALSE"),
        (r#"=REGEXMATCH("K","(?i)\b")"#, "FALSE"),
        (r#"=REGEXMATCH("ſ","(?i)\B")"#, "TRUE"),
        (r#"=REGEXEXTRACT("éalphaβ","\b(alpha)\b")"#, "alpha"),
        (r#"=REGEXREPLACE("éalphaβ","\b","|")"#, "é|alpha|β"),
        (r#"=REGEXREPLACE("é","\B","|")"#, "|é|"),
        (r#"=REGEXMATCH("\b","\Q\b\E")"#, "TRUE"),
        (r#"=REGEXMATCH("\b","\\b")"#, "TRUE"),
        (r#"=REGEXMATCH("bé","[b]\b")"#, "TRUE"),
        (r#"=REGEXMATCH("bβ","[[:alpha:]]\b")"#, "TRUE"),
        (r#"=REGEXMATCH("[a","[\[]\ba")"#, "TRUE"),
        (r#"=REGEXMATCH("aβ","(?i)\b(a)\b")"#, "TRUE"),
    ];
    let mut book = Spreadsheet::new();
    let edits: Vec<_> = cases.iter().enumerate().map(|(row, (formula, _))| (0, row, 0, *formula)).collect();
    book.edit(&edits, LIMIT).unwrap();
    let mut entries = crate::commands::codecs::parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    for entry in &mut entries {
        if entry.name.ends_with(".xml") {
            entry.content = String::from_utf8(entry.content.clone()).unwrap().replace("ssc:openformula=", "ssc:ignored=").into_bytes();
        }
    }
    let standard = Spreadsheet::import_xlsx(&crate::commands::codecs::serialize_zip_archive(&entries), LIMIT).unwrap();
    for current in [&book, &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(), &standard] {
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(current.display(0, row, 0, LIMIT).unwrap(), *expected, "{formula}");
        }
    }
}

#[test]
fn sheets_digit_and_space_classes_are_ascii_in_brackets_and_excel() {
    let cases = [
        (r#"=REGEXMATCH("٣","\d")"#, "FALSE"),
        (r#"=REGEXMATCH("٣","\D")"#, "TRUE"),
        (r#"=REGEXMATCH("٣","[\d]")"#, "FALSE"),
        (r#"=REGEXMATCH("٣","[^\D]")"#, "FALSE"),
        (r#"=REGEXMATCH(CHAR(11),"\s")"#, "FALSE"),
        (r#"=REGEXMATCH(CHAR(11),"\S")"#, "TRUE"),
        (r#"=REGEXMATCH(CHAR(160),"[\s]")"#, "FALSE"),
        (r#"=REGEXMATCH(CHAR(160),"[^\S]")"#, "FALSE"),
        (r#"=REGEXMATCH(" ","[\d\s]")"#, "TRUE"),
        (r#"=REGEXMATCH("5","[\d\s]")"#, "TRUE"),
        (r#"=REGEXMATCH("٣","[\D\S]")"#, "TRUE"),
        (r#"=REGEXMATCH("\d\s","\Q\d\s\E")"#, "TRUE"),
        (r#"=REGEXMATCH("\d\s","\\d\\s")"#, "TRUE"),
        (r#"=REGEXMATCH("٣","(?i)[\D]")"#, "TRUE"),
        (r#"=REGEXMATCH("K","(?i)[\S]")"#, "TRUE"),
        (r#"=REGEXEXTRACT("٣12","(\d+)")"#, "12"),
        (r#"=REGEXREPLACE("٣12","\d","x")"#, "٣xx"),
        (r#"=REGEXTEST("٣","\d")"#, "TRUE"),
        (r#"=REGEXTEST(CHAR(160),"\s")"#, "TRUE"),
        (r#"=REGEXEXTRACT("٣12","\d+",0)"#, "٣12"),
        (r#"=REGEXREPLACE("٣12","\d","x",0)"#, "xxx"),
    ];
    let mut book = Spreadsheet::new();
    let edits: Vec<_> = cases.iter().enumerate().map(|(row, (formula, _))| (0, row, 0, *formula)).collect();
    book.edit(&edits, LIMIT).unwrap();
    let mut entries = crate::commands::codecs::parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    for entry in &mut entries {
        if entry.name.ends_with(".xml") {
            entry.content = String::from_utf8(entry.content.clone()).unwrap().replace("ssc:openformula=", "ssc:ignored=").into_bytes();
        }
    }
    let standard = Spreadsheet::import_xlsx(&crate::commands::codecs::serialize_zip_archive(&entries), LIMIT).unwrap();
    for current in [&book, &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(), &standard] {
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(current.display(0, row, 0, LIMIT).unwrap(), *expected, "{formula}");
        }
    }
}
