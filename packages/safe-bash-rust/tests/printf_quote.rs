use safe_bash_rust::Shell;

#[test]
fn printf_quotes_raw_bytes_and_unprintable_characters_in_the_selected_locale() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (r"LC_ALL=C printf '%q' $'\xff'", "$'\\377'"),
        ("LC_ALL=C printf '%q' é", "$'\\303\\251'"),
        ("LC_ALL=C.UTF-8 printf '%q' '\u{378}'", "$'\\315\\270'"),
        (r"LC_ALL=C.UTF-8 printf '%q' $'\n\xff'", "$'\\n\\377'"),
        (r"LC_ALL=C.UTF-8 printf '%8q' $'\xff'", " $'\\377'"),
        ("LC_ALL=C.UTF-8 printf '%8q' '\u{e0bf}'", "     \u{e0bf}"),
        ("LC_ALL=C.UTF-8 printf '%.1Q' é", "$'\\303'"),
        (r#"printf '%#4.1Q' "'tail""#, "  \\'"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected.as_bytes(),
            "{script}"
        );
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn printf_quote_precision_and_padding_count_output_bytes() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        ("LC_ALL=C.UTF-8 printf '%.1q' é", &b"\xc3"[..]),
        ("LC_ALL=C.UTF-8 printf '%4.1q' é", &b"   \xc3"[..]),
        ("LC_ALL=C.UTF-8 printf '%-4.1q' é", &b"\xc3   "[..]),
        ("LC_ALL=C.UTF-8 printf '%8.1Q' é", &b" $'\\303'"[..]),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected,
            "{script}"
        );
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
    }
}
