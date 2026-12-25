use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn bc_wraps_long_numbers_at_the_configured_width() {
    // Recorded GNU bc output; reference binaries are not needed by these tests.
    for (environment, expected) in [
        (
            "",
            "20370359763344860862684456884093781610514683936659362506361404493543\\\n81299763336706183397376\n",
        ),
        (
            "BC_LINE_LENGTH=20 ",
            "203703597633448608\\\n626844568840937816\\\n105146839366593625\\\n063614044935438129\\\n976333670618339737\\\n6\n",
        ),
        (
            "BC_LINE_LENGTH=0 ",
            "2037035976334486086268445688409378161051468393665936250636140449354381299763336706183397376\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '2^300\\n' | {environment}bc"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{environment}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{environment}");
        assert_eq!(result.stdout, expected, "{environment}");
    }
}

#[test]
fn bc_wraps_numeric_prints_using_the_current_output_column() {
    for (program, expected) in [
        (
            r#"print "abc",123456789; print "\n"; 1234567890"#,
            "abc12345\\\n6789\n12345678\\\n90\n",
        ),
        (
            "12345678;123456789;1234567890",
            "12345678\n12345678\\\n9\n12345678\\\n90\n",
        ),
        (r#""abc";123456789"#, "abc12345\\\n6789\n"),
        ("-123456789.123", "-1234567\\\n89.123\n"),
        ("obase=16;2^40", "10000000\\\n000\n"),
        (
            r#"define f() { print 123456; return (789); }
f()"#,
            "12345678\\\n9\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf %s '{program}\n' | BC_LINE_LENGTH=10 bc"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}

#[test]
fn bc_defaults_invalid_widths_and_supports_the_minimum_width() {
    for width in ["1", "2", "-1", "invalid", "1.5", "999999999999999999999999"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("BC_LINE_LENGTH={width} bc -e '2^300'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{width}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{width}");
        assert_eq!(
            result.stdout,
            "20370359763344860862684456884093781610514683936659362506361404493543\\\n81299763336706183397376\n",
            "{width}"
        );
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("BC_LINE_LENGTH=3 bc -e 123").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "1\\\n2\\\n3\n");
}

#[test]
fn bc_charges_continuation_bytes_to_the_output_limit() {
    for max_output_bytes in [11, 12] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_output_bytes,
            ..ShellLimits::default()
        });
        let result = shell.exec("BC_LINE_LENGTH=10 bc -e 123456789");
        if max_output_bytes == 12 {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, "12345678\\\n9\n");
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
}
