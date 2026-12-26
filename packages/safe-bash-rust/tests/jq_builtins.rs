use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn builtins_reports_native_function_signatures() {
    // Compact jq 1.8.2 expectations; no reference process runs in tests.
    for (filter, expected) in [
        (r#"builtins | index("length/0") != null"#, "true\n"),
        (r#"builtins | index("JOIN/2") != null"#, "true\n"),
        (
            r#"builtins | [index("builtins/0"), index("range/1"), index("range/2"), index("range/3"), index("add/0"), index("add/1"), index("recurse/2")] | all(. != null)"#,
            "true\n",
        ),
        (r#"builtins | length == (unique | length)"#, "true\n"),
        (
            r#"def custom: .; builtins | [index("custom/0"), index("length/1"), index("range/0"), index("range/4"), index("builtins/1")]"#,
            "[null,null,null,null,null]\n",
        ),
        ("def builtins: 42; builtins", "42\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf null | jq -c '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn builtins_omits_functions_the_native_compiler_does_not_support() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell
        .exec_with_options(
            r#"jq -nc 'builtins | [index("modulemeta/1"), index("JOIN/1"), index("upcase/0")]'"#,
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "[null,null,null]\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let result = shell
        .exec_with_options("jq -n 'builtins(1)'", ExecOptions::default())
        .unwrap();
    assert_eq!(result.exit_code, 3);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("builtins/1 is not defined"));
    assert!(!result.used_typescript_bridge);
}

#[test]
fn builtin_introspection_preserves_stdin_literals() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for literal in [
        "1000000000000000002",
        "-1000000000000000002",
        "1.2300",
        "-1.2300",
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    r#"printf %s '{literal}' | jq -c '[., (builtins | index("length/0") != null)]'"#
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("[{literal},true]\n"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn builtins_respects_cancellation_and_output_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable("jq -nc builtins", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert_eq!(
        shell
            .exec_with_options("jq -nc builtins", ExecOptions::default())
            .unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (32)"
    );
}
