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
fn empty_stack_returns_silent_failure_before_argument_validation() {
    let mut shell = shell();
    for args in ["-1", "invalid", "--bad", "", "0", "-- invalid"] {
        let script = format!("caller {args}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 1, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn function_frames_preserve_argument_diagnostics() {
    let mut shell = shell();
    for (args, diagnostic) in [
        ("-1", "-1: invalid option"),
        ("invalid", "invalid: invalid number"),
        ("--bad", "--: invalid option"),
    ] {
        let script = format!("f() {{ caller {args}; }}; f");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 2, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert_eq!(
            result.stderr,
            format!("caller: {diagnostic}\ncaller: usage: caller [expr]\n"),
            "{script}"
        );
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn caller_preserves_valid_frame_lookup_and_stack_cleanup() {
    let mut shell = shell();
    for (script, stdout, status) in [
        ("f() { caller; }; f", "1 NULL\n", 0),
        (
            "inner() { caller 0; }; outer() { inner; }; outer",
            "1 outer shell\n",
            0,
        ),
        ("inner() { caller 2; }; outer() { inner; }; outer", "", 1),
        ("caller invalid", "", 1),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn empty_stack_keeps_cancellation_and_command_limits() {
    let mut shell = shell();
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable("caller invalid", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert_eq!(
        shell.exec("caller invalid").unwrap_err(),
        ShellLimits::limit_error("maxCommands", 0)
    );
}
