use safe_bash_rust::Shell;

#[test]
fn printf_quoted_numbers_follow_the_character_locale() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (
            r#"LC_ALL=C printf '%d|%u|%.0f|%g' "'é" "'é" "'é" "'é""#,
            "195|195|195|195",
        ),
        (
            r#"LC_ALL=C.UTF-8 printf '%d|%u|%.0f|%g' "'é" "'é" "'é" "'é""#,
            "233|233|233|233",
        ),
        (r#"LC_ALL=C printf '%d' "'🦊""#, "240"),
        (r#"LC_ALL=C.UTF-8 printf '%d' "'🦊""#, "129418"),
        (r#"LC_ALL=C LC_CTYPE=C.UTF-8 printf '%d' "'é""#, "195"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn printf_quoted_width_precision_and_time_use_the_same_locale_rule() {
    let (mut shell, _) = Shell::with_memory_fs();
    let width = shell.exec(r#"LC_ALL=C printf '%*s' "'é" x"#).unwrap();
    assert_eq!(width.stdout, " ".repeat(194) + "x");
    let precision = shell
        .exec(&format!(
            r#"LC_ALL=C printf '%.*s' "'é" {}"#,
            "a".repeat(200)
        ))
        .unwrap();
    assert_eq!(precision.stdout, "a".repeat(195));
    let time = shell
        .exec(r#"LC_ALL=C TZ=UTC printf '%(%s)T' "'é""#)
        .unwrap();
    assert_eq!(time.stdout, "195");
    for result in [width, precision, time] {
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn printf_quoted_operands_decode_raw_bytes_before_applying_the_locale() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (operand, c, utf8) in [
        (r"$'\x27\xff'", "255", "255"),
        (r"$'\x27\xc3'", "195", "195"),
        (r"$'\x27\xee\x82\xbf'", "238", "57535"),
        (r"$'\x27\xf0\x9f\xa6\x8a'", "240", "129418"),
        (r"$'\x27\xf4\x90\x80\x80'", "244", "1114112"),
        (r"$'\x27\xf8\x88\x80\x80\x80'", "248", "2097152"),
        (r"$'\x27\xfc\x84\x80\x80\x80\x80'", "252", "67108864"),
        (r"$'\x27\xfd\xbf\xbf\xbf\xbf\xbf'", "253", "2147483647"),
        (r"$'\x27\xed\xa0\x80'", "237", "237"),
        (r"$'\x27\xf8\x80\x80\x80\x80'", "248", "248"),
    ] {
        for (locale, expected) in [("C", c), ("C.UTF-8", utf8)] {
            let script = format!("LC_ALL={locale} printf '%d|%.0f' {operand} {operand}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.stdout, format!("{expected}|{expected}"), "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert_eq!(result.exit_code, 0, "{script}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
