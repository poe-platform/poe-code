use safe_bash_rust::commands::spreadsheet::{Spreadsheet, parse_delimited};
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn custom_separators_keep_quoted_fields_and_live_formulas() {
    for separator in [';', '|', ' ', '💠'] {
        let source = format!(
            "Name{separator}Amount{separator}Total\r\n\"Paris{separator}west\"{separator}12{separator}=B2*3\r\n"
        );
        let book = Spreadsheet::import_csv(source.as_bytes(), separator, true, LIMIT).unwrap();
        assert_eq!(
            book.display(0, 1, 0, LIMIT).unwrap(),
            format!("Paris{separator}west")
        );
        assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "36");
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(reopened.display(0, 1, 2, LIMIT).unwrap(), "36");
    }
}

#[test]
fn csv_imports_calculate_typed_fields_and_survive_json_and_excel() {
    let source = "Name,Amount,Result,Date,Flag\r\n\"東京, 🦀\",25%,=B2*2,2026-12-02,TRUE\r\n\"a\"\"b\",0012,=SEQUENCE(2),,FALSE\r\n";
    let book = Spreadsheet::import_csv(source.as_bytes(), ',', true, LIMIT).unwrap();
    for (r, c, value) in [
        (1, 0, "東京, 🦀"),
        (1, 1, "25%"),
        (1, 2, "0.5"),
        (1, 3, "2026-12-02"),
        (1, 4, "TRUE"),
        (2, 0, "a\"b"),
        (2, 1, "12"),
        (2, 2, "1"),
        (3, 2, "2"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), value);
    }
    assert_eq!(book.input(0, 1, 2), "=B2*2");
    for reopened in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(reopened.display(0, 1, 0, LIMIT).unwrap(), "東京, 🦀");
        assert_eq!(reopened.display(0, 3, 2, LIMIT).unwrap(), "2");
        assert_eq!(reopened.input(0, 1, 2), "=B2*2");
    }
}

#[test]
fn text_import_preserves_identifiers_formulas_whitespace_and_blank_rows() {
    let source = "0012\t=1+2\t'quoted\tTRUE\t25%\t2026-12-02\n\n\"line\r\nnext\"\t\"a\"\"b\"\t  spaced  \nlast\t\t\n";
    let rows = parse_delimited(source, '\t').unwrap();
    let book = Spreadsheet::import_csv(source.as_bytes(), '\t', false, LIMIT).unwrap();
    for (r, row) in rows.iter().enumerate() {
        for (c, value) in row.iter().enumerate() {
            assert_eq!(book.display(0, r, c, LIMIT).unwrap(), *value);
            assert!(
                book.sheets[0]
                    .cells
                    .get(&(r, c))
                    .is_none_or(|cell| cell.formula.is_none())
            );
        }
    }
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "last");
    assert_eq!(book.sheets[0].cells.len(), 10);
}

#[test]
fn imports_decode_utf_boms_without_replacing_invalid_characters() {
    let source = "名前\t🦀\r\n甲\t0012\r\n";
    let expected = Spreadsheet::import_csv(source.as_bytes(), '\t', false, LIMIT)
        .unwrap()
        .to_json();
    let mut utf8 = vec![0xef, 0xbb, 0xbf];
    utf8.extend_from_slice(source.as_bytes());
    let mut le = vec![0xff, 0xfe];
    let mut be = vec![0xfe, 0xff];
    for u in source.encode_utf16() {
        le.extend_from_slice(&u.to_le_bytes());
        be.extend_from_slice(&u.to_be_bytes());
    }
    // The encoding marker is removed once; a second BOM belongs to the field.
    for bytes in [
        vec![0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, b'x'],
        vec![0xff, 0xfe, 0xff, 0xfe, b'x', 0],
        vec![0xfe, 0xff, 0xfe, 0xff, 0, b'x'],
    ] {
        assert_eq!(
            Spreadsheet::import_csv(&bytes, ',', false, LIMIT)
                .unwrap()
                .display(0, 0, 0, LIMIT)
                .unwrap(),
            "\u{feff}x"
        );
    }
    for bytes in [utf8, le, be] {
        assert_eq!(
            Spreadsheet::import_csv(&bytes, '\t', false, LIMIT)
                .unwrap()
                .to_json(),
            expected
        );
    }
    for bytes in [
        vec![0xff],
        vec![0xff, 0xfe, 1],
        vec![0xff, 0xfe, 0, 0xd8],
        vec![0xfe, 0xff, 0xdc, 0],
    ] {
        assert!(Spreadsheet::import_csv(&bytes, ',', true, LIMIT).is_err());
    }
}

#[test]
fn import_limits_reject_malformed_or_oversized_documents_before_editing() {
    assert!(Spreadsheet::import_csv(b"\"unfinished", ',', true, LIMIT).is_err());
    for separator in ['"', '\r', '\n', '\0'] {
        assert!(Spreadsheet::import_csv(b"a", separator, true, LIMIT).is_err());
    }
    assert!(Spreadsheet::import_csv(b"hello", ',', true, 4).is_err());
    assert!(Spreadsheet::import_csv(&vec![b','; 16_384], ',', false, LIMIT).is_err());
    assert!(Spreadsheet::import_csv(&vec![b'\n'; 1_048_577], ',', false, LIMIT).is_err());
    assert!(Spreadsheet::import_csv(&vec![b','; 1000], ',', false, 2000).is_err());
    let empty = Spreadsheet::import_csv(b"", ',', true, LIMIT).unwrap();
    assert_eq!(empty.sheets.len(), 1);
    assert!(empty.sheets[0].cells.is_empty());
}
