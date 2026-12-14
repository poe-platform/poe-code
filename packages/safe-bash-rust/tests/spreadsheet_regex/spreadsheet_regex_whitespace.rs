// Original horizontal-space groups from PCRE2 10.46, commit
// b2bd4254b379b9d7dc9a3dda060a7e27009ccdff, testdata/test{input,output}{1,5}.
// Patterns, subjects and expected captures are unchanged; /B is only bytecode
// output and /utf is inherent in the Rust matcher. PCRE2's LICENCE.md declares
// testdata public domain. No PCRE2 implementation or dependency is included.
use mcp_protocol_rust::json;
use safe_bash_rust::commands::{
    search::ZeroRegex,
    spreadsheet::{Spreadsheet, Value},
};

const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn pcre2_horizontal_space_captures_survive_json_and_excel_reopening() {
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/pcre2-horizontal-space.json"),
        json::Limits::default(),
    )
    .unwrap() else {
        panic!("Expected cases")
    };
    assert_eq!(cases.len(), 23);
    let text = |value: &json::Value| match value {
        json::Value::String(units) => String::from_utf16(units).unwrap(),
        _ => panic!("Expected text"),
    };
    let mut book = Spreadsheet::new();
    let mut expected = Vec::new();
    for (row, case) in cases.iter().enumerate() {
        let json::Value::Array(case) = case else {
            panic!("Expected case")
        };
        let (pattern, subject) = (text(&case[0]), text(&case[1]));
        let formula = format!("=REGEXEXTRACT(A{},B{},0)", row + 1, row + 1);
        book.edit(
            &[
                (0, row, 0, &subject),
                (0, row, 1, &pattern),
                (0, row, 2, &formula),
            ],
            LIMIT,
        )
        .unwrap();
        expected.push(if case[2] == json::Value::Null {
            Value::Error("#N/A".into())
        } else {
            Value::Text(text(&case[2]))
        });
    }
    for stage in 0..3 {
        for (row, expected) in expected.iter().enumerate() {
            let actual = book.cell(0, row, 2).unwrap().value.clone().unwrap();
            assert_eq!(&actual, expected, "stage {stage}, PCRE2 case {row}");
        }
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn horizontal_space_complements_cover_unicode_boundaries_without_matching_newlines() {
    // The fixed PCRE2 set includes U+180E even though Unicode moved it to Cf.
    let horizontal = [
        9, 32, 0xa0, 0x1680, 0x180e, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
        0x2007, 0x2008, 0x2009, 0x200a, 0x202f, 0x205f, 0x3000,
    ];
    let mut points = vec![0, 10, 11, 12, 13, 0x85, 0x2028, 0x2029, 0x1f642, 0x10ffff];
    for point in horizontal {
        points.extend([point - 1, point, point + 1]);
    }
    for (pattern, invert) in [
        (r"\h", false),
        (r"[\h]", false),
        (r"\H", true),
        (r"[^\h]", true),
        (r"[^\H]", false),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::office(&format!("^(?:{pattern})$"), false, &mut work)
            .unwrap()
            .unwrap();
        for &point in &points {
            let subject = char::from_u32(point).unwrap().to_string();
            assert_eq!(
                regex
                    .office_matches(&subject, false, false, &mut work)
                    .map(|matches| !matches.is_empty()),
                Some(horizontal.contains(&point) ^ invert),
                "{pattern}, U+{point:04X}"
            );
        }
    }
}

#[test]
fn whitespace_edits_preserve_captures_replacements_errors_and_quoted_patterns() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "one\u{180e}\ttwo"),
            (0, 0, 1, r#"=REGEXTEST(A1,"\h")"#),
            (0, 1, 1, r#"=REGEXEXTRACT(A1,"(\H+)\h+(\H+)",2)"#),
            (0, 2, 1, r#"=REGEXREPLACE(A1,"\h+","|",0)"#),
            (0, 3, 1, r#"=IFERROR(REGEXEXTRACT(A1,"\h+",0),"missing")"#),
            (0, 4, 1, r#"=REGEXTEST("\h","\Q\h\E")"#),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, column, expected) in [
        (0, 1, "TRUE"),
        (1, 1, "one"),
        (1, 2, "two"),
        (2, 1, "one|two"),
        (3, 1, "\u{180e}\t"),
        (4, 1, "TRUE"),
    ] {
        assert_eq!(book.display(0, row, column, LIMIT).unwrap(), expected);
    }
    book.edit(&[(0, 0, 0, "one\ntwo")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "FALSE");
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "#N/A");
    assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "one\ntwo");
    assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "missing");
    let before = book.to_json();
    assert!(book.edit(&[(0, 0, 0, "changed")], 1).is_err());
    assert_eq!(book.to_json(), before);
}
