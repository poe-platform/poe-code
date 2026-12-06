use safe_bash_rust::Shell;

#[test]
fn printf_accepts_binary_operands_and_dynamic_fields_without_a_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        ("printf '%d|%u|%x' 0b10 -0b1 0B1111", "2|18446744073709551615|f"),
        ("printf '%*.*s' -0b101 0b10 abcde", "ab   "),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}
