use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn jq_bindings_preserve_assignment_paths() {
    // Recorded native jq expectations; execute only Rust with in-memory input.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/jq-binding-assignment.json")).unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for case in cases.as_array().unwrap() {
        let filter = case["filter"].as_str().unwrap();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(case["input"].as_str().unwrap().into()),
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
            (0, case["stdout"].as_str().unwrap(), ""),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_assignment_bindings_preserve_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..Default::default()
    });
    let command = "jq -nc '(until(false; .) as $x | .b) = 1'";
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (5, "", "jq: maxLoopIterations limit exceeded\n")
    );
    assert!(!result.used_typescript_bridge);

    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}
