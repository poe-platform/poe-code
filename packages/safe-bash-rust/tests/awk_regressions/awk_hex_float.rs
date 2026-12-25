use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

#[test]
fn hexadecimal_float_formats_use_binary64_numeric_conversion() {
    // Recorded GNU Awk 5.2.1 results under LC_ALL=C, without --bignum.
    for (program, expected) in [
        (r#"BEGIN{printf "%a|%A",1.5,0.125}"#, "0x1.8p+0|0X1P-3"),
        (
            r#"BEGIN{printf "%a|%A|%+.1f\n",1.5,0.125,-0.0}"#,
            "0x1.8p+0|0X1P-3|-0.0\n",
        ),
        (
            r#"BEGIN { printf "%a|%A|%.0a|%.1a|%#.0a|%+015a\n", 1.5, -2.5, 1.5, 1.53125, 1, 1.5; print sprintf("%a|%a|%a", 0, -0.0, 0.1) }"#,
            "0x1.8p+0|-0X1.4P+1|0x2p+0|0x1.8p+0|0x1.p+0|+0x0000001.8p+0\n0x0p+0|-0x0p+0|0x1.999999999999ap-4\n",
        ),
        (
            r#"BEGIN { printf "%a|%a|%a|%.0a|%a\n", 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, 5e-324, 2^(-1023) }"#,
            "0x0.0000000000001p-1022|0x1p-1022|0x1.fffffffffffffp+1023|0x0p-1022|0x0.8p-1022\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn hexadecimal_float_formats_preserve_cancellation_and_output_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    let token = CancellationToken::new();
    token.cancel();
    let program = r#"awk 'BEGIN{printf "%a",1.5}'"#;
    assert_eq!(
        shell
            .exec_cancellable(program, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert_eq!(
        shell.exec(program).unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (4)"
    );
}
