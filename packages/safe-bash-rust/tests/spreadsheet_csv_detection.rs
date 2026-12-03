// Delimiter/quoting cases adapted from PapaParse 5.5.3 tests/test-cases.js.
// Copyright Matthew Holt and contributors; MIT (LICENSE.PapaParse).
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, parse_delimited};
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn upstream_delimiter_detection_keeps_quoted_and_mixed_separators() {
    for (source, delimiter) in [
        ("a,b\n1,2\n3,4\n", ','),
        ("a\tb\tc\r\nd\te\tf", '\t'),
        ("a|b|c\r\nd|e|f", '|'),
        ("a\u{1e}b\u{1e}c\r\nd\u{1e}e\u{1e}f", '\u{1e}'),
        ("a\u{1f}b\u{1f}c\r\nd\u{1f}e\u{1f}f", '\u{1f}'),
        ("one|two,two|three\nfour|five,five|six", '|'),
        ("a,b,c\na,b,c|d|e|f", ','),
        ("\"Field1,1,1\";Field2;\"Field3\";Field4;Field5;Field6", ';'),
        (
            "Field1;Field2;\"Field,3,\"\"3,3\";Field4;Field5;\"Field6,6\"",
            ';',
        ),
        ("a,b,c\r\n\"d\r\ne\",f,g", ','),
        ("a,b,\r\nd,e,f", ','),
        ("a,,c\r\n,,", ','),
        (",", ','),
        ("Abc def", ','),
        ("", ','),
    ] {
        let expected = parse_delimited(source, delimiter).unwrap();
        let book = Spreadsheet::import_csv(source.as_bytes(), None, false, LIMIT).unwrap();
        for (r, row) in expected.iter().enumerate() {
            for (c, value) in row.iter().enumerate() {
                assert_eq!(
                    book.display(0, r, c, LIMIT).unwrap(),
                    *value,
                    "{source:?}: {r},{c}"
                );
            }
            assert_eq!(
                book.display(0, r, row.len(), LIMIT).unwrap(),
                "",
                "extra column: {source:?}"
            );
        }
    }
}

#[test]
fn detection_prefers_consistent_columns_and_preserves_blank_rows() {
    let source = format!(
        "\u{feff}{}Name;Note\r\nParis;one,two,three,four\r\nRome;five,six\r\n",
        "\r\n".repeat(20)
    );
    let expected = Spreadsheet::import_csv(source.as_bytes(), ';', false, LIMIT)
        .unwrap()
        .to_json();
    assert_eq!(
        Spreadsheet::import_csv(source.as_bytes(), None, false, LIMIT)
            .unwrap()
            .to_json(),
        expected
    );
    for little in [false, true] {
        let mut bytes = if little {
            vec![0xff, 0xfe]
        } else {
            vec![0xfe, 0xff]
        };
        for unit in source.trim_start_matches('\u{feff}').encode_utf16() {
            bytes.extend_from_slice(&if little {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        assert_eq!(
            Spreadsheet::import_csv(&bytes, None, false, LIMIT)
                .unwrap()
                .to_json(),
            expected
        );
    }
    let explicit = Spreadsheet::import_csv(b"Name;Note\nParis;12\n", ',', false, LIMIT).unwrap();
    assert_eq!(explicit.display(0, 1, 0, LIMIT).unwrap(), "Paris;12");
    assert_eq!(explicit.display(0, 1, 1, LIMIT).unwrap(), "");
}

#[test]
fn detected_tables_keep_formula_edits_and_excel_reopening() {
    let mut book =
        Spreadsheet::import_csv(b"Name;Amount;Total\nParis;12;=B2*3\n", None, true, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "36");
    book.edit(&[(0, 1, 1, "20")], LIMIT).unwrap();
    for reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(reopened.display(0, 1, 2, LIMIT).unwrap(), "60");
        assert_eq!(reopened.input(0, 1, 2), "=B2*3");
    }
    let literal =
        Spreadsheet::import_csv(b"Code;Expression\n0012;=1+2\n", None, false, LIMIT).unwrap();
    assert_eq!(literal.display(0, 1, 0, LIMIT).unwrap(), "0012");
    assert_eq!(literal.display(0, 1, 1, LIMIT).unwrap(), "=1+2");
}

#[test]
fn sampling_does_not_hide_malformed_records_or_bypass_import_limits() {
    let source = format!("{}\"unfinished", "a;b\n".repeat(10));
    assert!(Spreadsheet::import_csv(source.as_bytes(), None, false, LIMIT).is_err());
    assert!(Spreadsheet::import_csv(&vec![b';'; 1000], None, false, 100_000).is_err());
    assert!(Spreadsheet::import_csv(&vec![b';'; 16_384], None, false, LIMIT).is_err());
    // An unrelated candidate exhausting its budget must not reject a valid one.
    let source = format!("{}|value", ";".repeat(1000));
    let book = Spreadsheet::import_csv(source.as_bytes(), None, false, 100_000).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "value");
    let source = format!("{}Name;Value\nParis;12\n", "\n".repeat(100));
    assert!(Spreadsheet::import_csv(source.as_bytes(), None, false, 1000).is_err());
}
