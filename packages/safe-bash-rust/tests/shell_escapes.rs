use safe_bash_rust::{Shell, vfs::stream_string_to_bytes};

#[test]
fn parameter_quoting_preserves_raw_bytes_and_locale() {
    for (locale, script, expected) in [
        ("C.UTF-8", r#"value="'"; printf %s "${value@Q}""#, "\\'"),
        (
            "C.UTF-8",
            r#"value=$'\377'; printf %s "${value@Q}""#,
            "$'\\377'",
        ),
        (
            "C.UTF-8",
            r#"value=$'\u0378'; printf %s "${value@Q}""#,
            "$'\\315\\270'",
        ),
        (
            "C.UTF-8",
            r#"value=$'\u200b\u2060'; printf %s "${value@Q}""#,
            "'\u{200b}\u{2060}'",
        ),
        (
            "C.UTF-8",
            r#"value=$'\ue0bf'; printf %s "${value@Q}""#,
            "'\u{e0bf}'",
        ),
        ("C", r#"value=é; printf %s "${value@Q}""#, "$'\\303\\251'"),
        (
            "C",
            r#"values=(é); printf %s "${values[@]@Q}""#,
            "$'\\303\\251'",
        ),
        (
            "C",
            r#"values=(é); printf %s "${values[@]@A}""#,
            "declare -a values=([0]=$'\\303\\251')",
        ),
        (
            "C",
            r#"value=é; declare -p value"#,
            "declare -- value=$'\\303\\251'\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(&format!("export LC_ALL={locale}")).unwrap();
        let result = shell.exec(script).unwrap();
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected.as_bytes(),
            "{locale}: {script}"
        );
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn declarations_quote_using_the_current_execution_locale() {
    for (initial, current, expected) in [
        ("C.UTF-8", "C", "declare -- value=$'\\303\\251'\n"),
        ("C", "C.UTF-8", "declare -- value=\"é\"\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec(&format!("export LC_ALL={initial}")).unwrap();
        let result = shell.exec(&format!("export LC_ALL={current}; value=é; declare -p value")).unwrap();
        assert_eq!(result.stdout, expected);
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn parameter_control_escapes_keep_the_next_backslash_for_decoding() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (r#"value='\c\\n'; printf %s "${value@E}""#, &b"\x1c\n"[..]),
        (r#"value='\c\\0tail'; printf %s "${value@E}""#, &b"\x1c"[..]),
        (r#"value='\c\\x41'; printf %s "${value@E}""#, &b"\x1cA"[..]),
        (r"printf %s $'\c\\n'", &b"\x1cn"[..]),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{script}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn parameter_escape_transforms_use_the_shell_locale_for_scalars_and_arrays() {
    for (locale, expected) in [
        ("C", &br"\u00E9|atail"[..]),
        ("C.UTF-8", &b"\xc3\xa9|atail"[..]),
    ] {
        for script in [
            r#"value='\uE9|a\U80000000tail'; printf %s "${value@E}""#,
            r#"values=('\uE9' 'a\U80000000tail'); printf '%s|%s' "${values[@]@E}""#,
            r#"set -- '\uE9' 'a\U80000000tail'; printf '%s|%s' "${@@E}""#,
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.exec(&format!("export LC_ALL={locale}")).unwrap();
            let result = shell.exec(script).unwrap();
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{locale}: {script}"
            );
            assert_eq!(result.stderr, "", "{locale}: {script}");
            assert_eq!(result.exit_code, 0);
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn printf_and_echo_decode_escapes_without_confusing_literal_backslashes_with_stop() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected, diagnostic) in [
        (r"printf '%b' '\\cTAIL'", &b"\\cTAIL"[..], ""),
        (r"echo -e '\\cTAIL'", &b"\\cTAIL\n"[..], ""),
        (r"printf 'a\cZ'", &b"a\\cZ"[..], ""),
        (r"echo -e '\1|\01'", &b"\\1|\x01\n"[..], ""),
        (r"printf '%b' '\1|\01'", &b"\x01|\x01"[..], ""),
        (r"printf '[%5.1b]after' 'ab\c'", &b"[    a"[..], ""),
        (r"printf '%.1b' '\xc3\xa9'", &b"\xc3"[..], ""),
        (
            r"LC_ALL=C.UTF-8 printf '%b' '\ud800\U00110000'",
            &b"\xed\xa0\x80\xf4\x90\x80\x80"[..],
            "",
        ),
        (
            r"LC_ALL=C printf '%b' '\uE9\U200000'",
            &b"\\u00E9\\U00200000"[..],
            "",
        ),
        (r"LC_ALL=C printf '\uE9'", &b"\\u00E9"[..], ""),
        (r"LC_ALL=C printf '%b' '\U80000000tail'", &b"tail"[..], ""),
        (
            r"printf '%b' '\x|\u|\U'",
            &b"\\x|\\u|\\U"[..],
            "printf: missing hex digit for \\x\nprintf: missing unicode digit for \\u\nprintf: missing unicode digit for \\U\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{script}");
        assert_eq!(result.stderr, diagnostic, "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn ansi_c_quoting_preserves_gnu_extended_bytes_and_byte_control_escapes() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (
            r"printf %s $'\ud800\U00110000\U200000\U4000000'",
            &b"\xed\xa0\x80\xf4\x90\x80\x80\xf8\x88\x80\x80\x80\xfc\x84\x80\x80\x80\x80"[..],
        ),
        (r"printf %s $'\cé'", &b"\x03\xa9"[..]),
        (r"printf %s $'a\c@tail'", &b"a"[..]),
        (r"printf %s $'\x|\u|\U'", &b"\\x|\\u|\\U"[..]),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
    shell.exec("export LC_ALL=C").unwrap();
    let result = shell.exec(r"printf %s $'\uE9\U200000\U80000000'").unwrap();
    assert_eq!(result.stdout, r"\u00E9\U00200000");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
}
