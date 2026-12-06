use safe_bash_byte_codec_engine::quote::{Style, quote};

#[test]
fn quotes_raw_bytes_with_the_fixed_locale_profile() {
    assert_eq!(quote(b"\0\xff", Style::Diagnostic, false), "'\\000\\377'");
    assert_eq!(quote("é’".as_bytes(), Style::Diagnostic, true), "‘é\\’’");
    assert_eq!(
        quote("🫠".as_bytes(), Style::Diagnostic, true),
        "‘\\360\\237\\253\\240’"
    );
    assert_eq!(quote(b"a'\n", Style::Shell, false), "'''a'\\'''$'\\n'");
    assert_eq!(quote(b"{a'b}", Style::Filename, false), "'{a'\\''b}'");
    assert_eq!(quote(b"a'b", Style::Filename, false), "\"a'b\"");
    assert_eq!(quote(b"abc", Style::Filename, false), "abc");
    assert_eq!(quote(b"", Style::Filename, false), "''");
}
