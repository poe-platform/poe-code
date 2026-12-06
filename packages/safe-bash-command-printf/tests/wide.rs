use safe_bash_command_printf::{QuoteStyle, quote, wide};

#[test]
fn selects_bytes_by_character_count_and_validates_the_entire_wide_string() {
    for (bytes, character, precision, expected) in [
        ("é🦊a".as_bytes(), false, Some(2), (6, 2)),
        ("é🦊a".as_bytes(), true, None, (2, 1)),
        ("é".as_bytes(), true, Some(0), (0, 0)),
        (&b""[..], true, None, (0, 1)),
        (&b""[..], true, Some(0), (0, 0)),
        (&b"\xc3\xa9\xff"[..], false, Some(1), (0, 1)),
        (&b"a\xc3\xa9\xff"[..], false, Some(1), (1, 1)),
        (&b"\xc3\xa9\xff"[..], true, None, (2, 1)),
        (&b"a\xc3\xa9\xff"[..], false, None, (0, 4)),
        (&b"\xed\xa0\x80"[..], false, None, (0, 3)),
    ] {
        assert_eq!(wide(bytes, character, precision), expected, "{bytes:?}");
    }
}

#[test]
fn gnu_extended_multibyte_characters_are_wide_but_not_unicode_quote_units() {
    for bytes in [
        &b"\xf4\x90\x80\x80"[..],
        &b"\xf8\x88\x80\x80\x80"[..],
        &b"\xfc\x84\x80\x80\x80\x80"[..],
        &b"\xfd\xbf\xbf\xbf\xbf\xbf"[..],
    ] {
        assert_eq!(wide(bytes, false, None), (bytes.len(), 1));
        let expected = format!(
            "$'{}'",
            bytes
                .iter()
                .map(|byte| format!("\\{byte:03o}"))
                .collect::<String>()
        );
        assert_eq!(quote(bytes, true, QuoteStyle::Backslash), expected);
    }
    for bytes in [
        &b"\xf0\x80\x80\x80"[..],
        &b"\xf8\x80\x80\x80\x80"[..],
        &b"\xfc\x80\x80\x80\x80\x80"[..],
    ] {
        assert_eq!(wide(bytes, false, None), (0, bytes.len()));
    }
}

#[test]
fn wide_selection_preserves_multibyte_units_across_work_pieces() {
    for length in 1020..1028 {
        let mut bytes = vec![b'a'; length];
        bytes.extend_from_slice(b"\xfc\x84\x80\x80\x80\x80z");
        assert_eq!(
            wide(&bytes, false, Some(length + 1)),
            (length + 6, length + 1)
        );
        bytes.push(255);
        assert_eq!(wide(&bytes, false, Some(length)), (length, length));
        assert_eq!(wide(&bytes, false, Some(length + 1)), (0, length + 1));
    }
}
