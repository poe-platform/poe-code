use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

#[test]
fn posix_numeric_tokens_match_recorded_gnu_results() {
    // GNU Awk 5.2.1, LC_ALL=C, TZ=UTC, binary64 (without --bignum).
    for (program, expected) in [
        ("BEGIN{print 010,0x10}", "10 0\n"),
        (
            "BEGIN{x10=7; X10=9; print 010,08,0x10,0X10,1e2,.5,010.5}",
            "10 8 07 09 100 0.5 10.5\n",
        ),
        (
            r#"BEGIN{print "010 0x10",("0x10" ~ /0x10/)}"#,
            "010 0x10 1\n",
        ),
        (
            "function n(){return 010} BEGIN{a[010]=3; print n(),a[10]}",
            "10 3\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC awk --posix '{program}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn posix_option_applies_to_all_program_sources() {
    for source in [
        "awk -P 'BEGIN{print 010,0x10}'",
        "awk -e 'BEGIN{print 010,0x10}' --posix",
        "awk --posix -f /program",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell
            .exec("printf '%s' 'BEGIN{print 010,0x10}' > /program")
            .unwrap();
        let result = shell.exec(source).unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, "10 0\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn posix_profile_preserves_default_extensions_and_sandbox_boundaries() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("awk --posix 'BEGIN{print 010,0x10}'").unwrap();
    let result = shell
        .exec(r#"awk 'BEGIN{print strtonum("010"),strtonum("0x10")}'"#)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "8 16\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let result = shell
        .exec("awk --posix -l unavailable 'BEGIN{print 1}'")
        .unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "awk: unsupported awk extension 'unavailable'\n"
    );
}

#[test]
fn posix_profile_preserves_resource_limits() {
    let program = "awk --posix 'BEGIN{print 010,0x10}'";
    let (mut shell, _) = Shell::with_memory_fs();
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(program, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    for (limits, source, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            program,
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "awk --posix '{print 010,0x10}'",
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
            r#"awk --posix 'BEGIN{RS="[|]+"}{print 010,0x10}'"#,
            "Memory budget exceeded",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let error = shell
            .exec_with_options(
                source,
                ExecOptions {
                    stdin: Some("a\n".repeat(100)),
                    ..Default::default()
                },
            )
            .expect_err(diagnostic);
        assert!(error.contains(diagnostic), "{diagnostic}: {error}");
    }
}
