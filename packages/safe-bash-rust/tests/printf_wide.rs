use safe_bash_rust::{Shell, vfs::stream_string_to_bytes};

#[test]
fn wide_printf_counts_characters_and_preserves_raw_fallback_without_a_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        ("LC_ALL=C.UTF-8 printf '%5C' é", &b"    \xc3\xa9"[..]),
        ("LC_ALL=C.UTF-8 printf '%.0C' é", &b""[..]),
        ("LC_ALL=C.UTF-8 printf '%5.1ls' é🦊", &b"    \xc3\xa9"[..]),
        (r"LC_ALL=C.UTF-8 printf '%5S' $'\xff'", &b"    "[..]),
        (r"LC_ALL=C.UTF-8 printf '%.1S' $'\xc3\xa9\xff'", &b""[..]),
        (
            r"LC_ALL=C.UTF-8 printf '%.1C' $'\xc3\xa9\xff'",
            &b"\xc3\xa9"[..],
        ),
        (
            r"LC_ALL=C.UTF-8 printf '%3C' $'\xfc\x84\x80\x80\x80\x80'",
            &b"  \xfc\x84\x80\x80\x80\x80"[..],
        ),
        ("LC_ALL=C printf '%.1ls' é", &b"\xc3"[..]),
        ("LC_ALL=C printf '%lc' é", &b"\xc3"[..]),
        ("LC_ALL=C.UTF-8 printf '%3c' é", &b"  \xc3"[..]),
        (r"LC_ALL=C.UTF-8 printf '%3s' $'\xff'", &b"  \xff"[..]),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c_locale_uppercase_character_rejects_high_bytes_before_padding() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("LC_ALL=C printf 'prefix%5C' é").unwrap();
    assert_eq!(result.stdout, "prefix");
    assert_eq!(
        result.stderr,
        "printf: Invalid or incomplete multibyte or wide character\n"
    );
    assert_eq!(result.exit_code, 1);
    assert!(!result.used_typescript_bridge);
}
