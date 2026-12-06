use safe_bash_rust::Shell;

fn assert_printf(format: &str, operand: &str, expected: &str) {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(&format!("printf '{format}' '{operand}'")).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, expected);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

// Captured with GNU Bash on x86_64, LC_ALL=C.
#[test]
fn printf_keeps_extended_precision_decimal_operands() {
    assert_printf("%.0f", "9007199254740993", "9007199254740993");
}

#[test]
fn printf_accepts_hexadecimal_float_operands() {
    assert_printf("%g", "0x1p0", "1");
}

#[test]
fn printf_formats_hexadecimal_floats() {
    assert_printf("%a", "1.5", "0xcp-3");
}

#[test]
fn printf_preserves_scientific_sign_flags() {
    assert_printf("%+.1e", "2", "+2.0e+00");
}

#[test]
fn printf_preserves_the_alternate_decimal_point() {
    assert_printf("%#.0f", "2", "2.");
}
