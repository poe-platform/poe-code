use safe_bash_command_printf::quote;

#[test]
fn quotes_bytes_with_locale_and_shell_metacharacter_rules() {
    for (bytes, utf8, alternate, expected) in [
        (&b""[..], true, false, "''"),
        (&b"a b'c\\d"[..], true, false, "a\\ b\\'c\\\\d"),
        (&b"a'b"[..], true, true, "'a'\\''b'"),
        (&b"'"[..], true, true, "\\'"),
        (&b"#x~x:~=~"[..], true, false, "\\#x~x:\\~=\\~"),
        (&b"\xff"[..], true, false, "$'\\377'"),
        (&b"\n\xff"[..], true, false, "$'\\n\\377'"),
        ("é".as_bytes(), false, false, "$'\\303\\251'"),
        ("é".as_bytes(), true, false, "é"),
        ("\u{378}".as_bytes(), true, false, "$'\\315\\270'"),
        ("\u{e0bf}".as_bytes(), true, false, "\u{e0bf}"),
        ("\u{1faea}".as_bytes(), true, false, "\u{1faea}"),
        (&b"\xed\xa0\x80"[..], true, false, "$'\\355\\240\\200'"),
    ] {
        assert_eq!(quote(bytes, utf8, alternate), expected, "{bytes:?}");
    }
}

#[test]
fn quoting_preserves_utf8_units_and_tilde_context_across_bounded_pieces() {
    for offset in 1020..1028 {
        let prefix = "a".repeat(offset);
        let input = format!("{prefix}🦊:=~é\n");
        assert_eq!(
            quote(input.as_bytes(), true, false),
            format!("$'{prefix}🦊:=~é\\n'")
        );
        let input = format!("{prefix}:~é");
        assert_eq!(
            quote(input.as_bytes(), true, false),
            format!("{prefix}:\\~é")
        );
    }
}
