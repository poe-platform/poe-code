use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn env_preserves_assignment_order_and_parent_environment() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/env-order.json")).unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("KEEP".into(), "parent".into())].into(),
            ..Default::default()
        },
    );
    let parent = shell.exec("env").unwrap().stdout;
    for case in fixture["cases"].as_array().unwrap() {
        let command = case["command"].as_str().unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(
            result.stdout.as_bytes(),
            case["stdout"].as_str().unwrap().as_bytes(),
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(shell.exec("env").unwrap().stdout, parent, "{command}");
        assert!(!shell.env().contains_key("\0env_order"), "{command}");
    }
}

#[test]
fn env_assignment_metadata_remains_bounded_and_cancellable() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (limits, command, expected_limit) in [
        (
            ShellLimits {
                max_expansion_fields: 4,
                ..Default::default()
            },
            "env -i A=one B=two C=three",
            "maxExpansionFields",
        ),
        (
            ShellLimits {
                max_expansion_bytes: 16,
                ..Default::default()
            },
            "env -i ABCDEFGHIJKLMNOPQRST=value",
            "maxExpansionBytes",
        ),
        (
            ShellLimits {
                max_commands: 1,
                ..Default::default()
            },
            "env -i A=one env B=two env",
            "maxCommands",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            "env -i A=one B=two",
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains(expected_limit), "{command}: {error}");
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable("env -i A=one B=two", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    let result = shell.exec("env -i A=one").unwrap();
    assert_eq!(result.stdout, "A=one\n");
    assert!(!result.used_typescript_bridge);
}
