use safe_bash_command_printf::{QuoteStyle, quote};

#[test]
fn associative_keys_quote_only_when_shell_syntax_requires_it() {
    for (input, expected) in [
        ("safe", "safe"), ("@", "\"@\""), ("a@b", "a@b"),
        ("#x", "\"#x\""), ("x#", "x#"), ("~x", "\"~x\""), ("x~", "x~"),
        ("a=~", "\"a=~\""), ("a:~", "\"a:~\""), (",", ","),
        ("?", "\"?\""), ("a b", "\"a b\""), ("é\u{200b}\u{e0bf}", "é\u{200b}\u{e0bf}"),
    ] {
        assert_eq!(quote(input.as_bytes(), true, QuoteStyle::Key), expected);
    }
    assert_eq!(quote(b"\xff", true, QuoteStyle::Key), "$'\\377'");
    for offset in 1020..1028 {
        for suffix in [":~é", "=~é", "é?"] {
            let input = "a".repeat(offset) + suffix;
            assert_eq!(quote(input.as_bytes(), true, QuoteStyle::Key), format!("\"{input}\""));
        }
    }
}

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
        let style = if alternate {
            QuoteStyle::Single
        } else {
            QuoteStyle::Backslash
        };
        assert_eq!(quote(bytes, utf8, style), expected, "{bytes:?}");
    }
}

#[test]
fn quoting_preserves_utf8_units_and_tilde_context_across_bounded_pieces() {
    for offset in 1020..1028 {
        let prefix = "a".repeat(offset);
        let input = format!("{prefix}🦊:=~é\n");
        assert_eq!(
            quote(input.as_bytes(), true, QuoteStyle::Backslash),
            format!("$'{prefix}🦊:=~é\\n'")
        );
        let input = format!("{prefix}:~é");
        assert_eq!(
            quote(input.as_bytes(), true, QuoteStyle::Backslash),
            format!("{prefix}:\\~é")
        );
    }
}

#[test]
fn double_quoting_protects_expansion_and_preserves_raw_bytes() {
    for (input, utf8, expected) in [
        (&b""[..], true, "\"\""),
        (&b"'\"$`\\"[..], true, "\"'\\\"\\$\\`\\\\\""),
        (&b"\n\xff"[..], true, "$'\\n\\377'"),
        ("é".as_bytes(), false, "$'\\303\\251'"),
        ("é".as_bytes(), true, "\"é\""),
    ] {
        assert_eq!(quote(input, utf8, QuoteStyle::Double), expected);
    }
}

#[test]
fn unicode_line_and_paragraph_separators_are_not_printable() {
    for style in [QuoteStyle::Backslash, QuoteStyle::Single, QuoteStyle::Double] {
        assert_eq!(quote("\u{2028}\u{2029}".as_bytes(), true, style), "$'\\342\\200\\250\\342\\200\\251'");
    }
}
