use safe_bash_rust::Shell;

#[test]
fn printf_formats_signs_prefixes_precision_and_padding_without_a_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("printf '%+08d|%#08x|%#08.4X|%#.0o|%u|%d' 42 42 42 0 18446744073709551615 -9223372036854775808").unwrap();
    assert_eq!(
        result.stdout,
        "+0000042|0x00002a|  0X002A|0|18446744073709551615|-9223372036854775808"
    );
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn printf_accepts_binary_operands_and_dynamic_fields_without_a_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        (
            "printf '%d|%u|%x' 0b10 -0b1 0B1111",
            "2|18446744073709551615|f",
        ),
        ("printf '%*.*s' -0b101 0b10 abcde", "ab   "),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}
