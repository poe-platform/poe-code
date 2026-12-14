use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn original_pcre2_newline_matches_and_captures_survive_storage() {
    // PCRE2 10.46 b2bd4254b379b9d7dc9a3dda060a7e27009ccdff,
    // testdata/testoutput{1,5}. Original subjects and expected captures retained;
    // the /s flag is expressed inline. PCRE2 places testdata in the public domain.
    use mcp_protocol_rust::json::{Value, parse};
    let Value::Array(cases) = parse(
        include_bytes!("../fixtures/pcre2-newlines.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 53);
    let text = |value: &Value| {
        let Value::String(s) = value else { panic!() };
        String::from_utf16(s).unwrap()
    };
    let mut book = Spreadsheet::new();
    for (row, case) in cases.iter().enumerate() {
        let Value::Array(case) = case else { panic!() };
        book.edit(
            &[
                (
                    0,
                    row,
                    0,
                    &format!("=\"{}\"", text(&case[1]).replace('"', "\"\"")),
                ),
                (0, row, 1, &text(&case[0])),
                (
                    0,
                    row,
                    2,
                    &format!("=REGEXEXTRACT(A{},B{},0)", row + 1, row + 1),
                ),
                (
                    0,
                    row,
                    3,
                    &format!("=REGEXEXTRACT(A{},B{},2)", row + 1, row + 1),
                ),
            ],
            LIMIT,
        )
        .unwrap();
    }
    for stage in 0..3 {
        for (row, case) in cases.iter().enumerate() {
            let Value::Array(case) = case else { panic!() };
            let captures = match &case[2] {
                Value::Array(captures) => captures
                    .iter()
                    .map(|v| {
                        if v == &Value::Null {
                            String::new()
                        } else {
                            text(v)
                        }
                    })
                    .collect::<Vec<_>>(),
                Value::Null => vec!["#N/A".into()],
                _ => panic!(),
            };
            assert_eq!(
                book.display(0, row, 2, LIMIT).unwrap(),
                captures[0],
                "stage {stage}, case {row}"
            );
            for (column, expected) in captures.iter().skip(1).enumerate() {
                assert_eq!(
                    book.display(0, row, column + 3, LIMIT).unwrap(),
                    *expected,
                    "stage {stage}, case {row}, capture {column}"
                );
            }
        }
        book = match stage {
            0 => Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            1 => {
                // Prove ordinary Excel formulas retain the pattern without our metadata.
                let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
                for part in &mut parts {
                    if part.name.ends_with(".xml") {
                        part.content = String::from_utf8(part.content.clone())
                            .unwrap()
                            .replace("ssc:openformula=", "ssc:ignored=")
                            .into_bytes();
                    }
                }
                Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
            }
            _ => break,
        };
    }
}

#[test]
fn newline_replacements_lookups_and_sheets_dialect_stay_distinct() {
    let mut book = Spreadsheet::new();
    let cases = [
        (
            r#"=REGEXREPLACE("a"&CHAR(13)&CHAR(10)&"b","\R","|",0)"#,
            "a|b",
        ),
        (r#"=REGEXTEST(CHAR(13)&CHAR(10),"\A\R\n\z")"#, "FALSE"),
        (r#"=REGEXTEST(CHAR(13)&CHAR(10),"\A\R{2}\z")"#, "FALSE"),
        (
            r#"=REGEXTEST(CHAR(13)&CHAR(10)&CHAR(10),"\A\R{2}\z")"#,
            "TRUE",
        ),
        (r#"=REGEXTEST(CHAR(13)&CHAR(10),"\R??\n")"#, "TRUE"),
        (r#"=REGEXTEST("a","[\R]")"#, "#VALUE!"),
        (r#"=REGEXMATCH(CHAR(10),"\R")"#, "#VALUE!"),
        (r#"=REGEXEXTRACT(CHAR(10),"\R")"#, "#VALUE!"),
        (r#"=REGEXREPLACE(CHAR(10),"\R","|")"#, "#VALUE!"),
        (r#"=REGEXTEST("\R","\Q\R\E")"#, "TRUE"),
        (r#"=REGEXTEST("\R","\\R")"#, "TRUE"),
        (r#"=REGEXMATCH("\R","\Q\R\E")"#, "TRUE"),
        (r#"=XMATCH("\R",{"a";CHAR(13)&CHAR(10);"b"},3)"#, "2"),
        (
            r#"=XLOOKUP("\R",{"a";CHAR(13)&CHAR(10);"b"},{1;2;3},0,3)"#,
            "2",
        ),
    ];
    for (row, (formula, _)) in cases.iter().enumerate() {
        book.edit(&[(0, row, 0, formula)], LIMIT).unwrap();
    }
    for stage in 0..3 {
        for (row, (formula, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 0, LIMIT).unwrap(),
                *expected,
                "stage {stage}: {formula}"
            );
        }
        book = match stage {
            0 => Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            1 => Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            _ => break,
        };
    }
}
