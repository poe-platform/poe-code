use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_location_uses_the_original_source_line() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded native jq expectations; tests never launch a reference process.
    for (filter, expected) in [
        ("$__loc__", "{\"file\":\"<top-level>\",\"line\":1}\n"),
        (
            "\n# $__loc__ in a comment\n$__loc__",
            "{\"file\":\"<top-level>\",\"line\":3}\n",
        ),
        ("[$__loc__.line,\n$__loc__.line]", "[1,2]\n"),
        (
            "def location:\n  $__loc__;\nlocation,\n$__loc__",
            "{\"file\":\"<top-level>\",\"line\":2}\n{\"file\":\"<top-level>\",\"line\":4}\n",
        ),
        ("\"literal $__loc__\"", "\"literal $__loc__\"\n"),
        ("\n\"line \\($__loc__.line)\"", "\"line 2\"\n"),
        (
            "(def inner: $__loc__.line;\ninner),\n$__loc__.line",
            "1\n3\n",
        ),
        (
            "\n{$__loc__}",
            "{\"__loc__\":{\"file\":\"<top-level>\",\"line\":2}}\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some("null".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
    let result = shell
        .exec("jq -L /unused -nc '\n# comment\n$__loc__'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "{\"file\":\"<top-level>\",\"line\":3}\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn jq_location_preserves_cancellation_and_output_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable("jq -nc '$__loc__'", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert_eq!(
        shell.exec("jq -nc '$__loc__'").unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (16)"
    );
}

#[test]
fn jq_location_does_not_allow_undefined_variables() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (filter, error) in [
        ("$missing", "jq: undefined variable $missing at offset 8\n"),
        (
            "$__loc__extra",
            "jq: undefined variable $__loc__extra at offset 13\n",
        ),
    ] {
        let result = shell.exec(&format!("jq -n '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 3, "{filter}");
        assert_eq!(result.stdout, "", "{filter}");
        assert_eq!(result.stderr, error, "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn jq_location_is_reserved_syntax() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for filter in ["42 as $__loc__ | $__loc__", "{$__loc__: 2}"] {
        let result = shell.exec(&format!("jq -n '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 3, "{filter}: {result:?}");
        assert_eq!(result.stdout, "", "{filter}");
        assert!(!result.stderr.is_empty(), "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
