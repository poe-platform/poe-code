use safe_bash_rust::Shell;

fn assert_printf(format: &str, operand: &str, expected: &str) {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(&format!("printf '{format}' '{operand}'"))
        .unwrap();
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

#[test]
fn printf_negative_dynamic_width_disables_zero_padding_and_aligns_floats_left() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, expected) in [
        ("printf '%*.1f' -8 1.5", "1.5     "),
        ("printf '%+0*.1f' -8 1.5", "+1.5    "),
        ("printf '%*.1e' -12 2", "2.0e+00     "),
        ("printf '%0*.1a' -12 1.5", "0xc.0p-3    "),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn printf_rejects_overflowing_static_fields_instead_of_treating_them_as_zero() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        "printf 'prefix%9999999999999999999999999999999999999999d' 1",
        "printf 'prefix%.9999999999999999999999999999999999999999d' 1",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, "prefix", "{script}");
        assert_eq!(
            result.stderr, "printf: format width or precision is too large\n",
            "{script}"
        );
        assert_eq!(result.exit_code, 1, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn printf_rejects_dynamic_fields_before_narrowing_or_allocating() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        "printf 'prefix%*d' -9223372036854775808 1",
        "printf 'prefix%*f' 4294967296 1",
        "printf 'prefix%.*d' 4294967296 1",
        "printf 'prefix%1000001s' x",
        "printf 'prefix%.1001d' 1",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, "prefix", "{script}");
        assert_eq!(
            result.stderr, "printf: format width or precision is too large\n",
            "{script}"
        );
        assert_eq!(result.exit_code, 1, "{script}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("printf '%.d' 0").unwrap().stdout, "");
    assert_eq!(shell.exec("printf '%.*f' -1 2").unwrap().stdout, "2.000000");
}
