use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn debug_matches_recorded_jq_streams() {
    // Recorded jq 1.8.2 expectation; no reference executable or JS fallback.
    let result = shell()
        .exec_with_options(
            "jq -c debug",
            ExecOptions {
                stdin: Some("1".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n", "[\"DEBUG:\",1]\n")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn debug_preserves_values_and_stream_redirection() {
    for (command, stdout, stderr) in [
        (
            "jq -nc '1,2 | debug | .+1'",
            "2\n3\n",
            "[\"DEBUG:\",1]\n[\"DEBUG:\",2]\n",
        ),
        ("jq -nc '1 | debug | empty'", "", "[\"DEBUG:\",1]\n"),
        ("jq -nc '1 | debug' 2>&1", "[\"DEBUG:\",1]\n1\n", ""),
        ("jq -nr 'true | debug'", "true\n", "[\"DEBUG:\",true]\n"),
        ("jq -nc 'def debug: 42; 1 | debug'", "42\n", ""),
    ] {
        let result = shell().exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, stderr),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn debug_shares_the_output_budget_and_cannot_catch_exhaustion() {
    for (command, limit) in [
        ("jq -nc '1 | debug | empty'", 12),
        ("jq -nc '1 | debug'", 14),
        ("jq -nc 'try (1 | debug) catch 42'", 12),
        ("jq -nc 'repeat(1 | debug) | empty'", 64),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        assert_eq!(
            shell.exec(command).unwrap_err(),
            format!("Execution aborted: Shell limit exceeded: maxOutputBytes ({limit})"),
            "{command}"
        );
    }
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 15,
        ..Default::default()
    });
    let result = shell.exec("jq -nc '1 | debug'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n", "[\"DEBUG:\",1]\n")
    );
}

#[test]
fn debug_preserves_cancellation() {
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell()
            .exec_cancellable("jq -nc debug", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}
