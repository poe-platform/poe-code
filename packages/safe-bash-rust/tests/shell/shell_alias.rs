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
fn leading_equals_is_a_literal_lookup_and_later_operands_still_run() {
    // Recorded Bash 5.3 output, with the reference script's diagnostic prefix removed.
    for (script, stdout, state) in [
        (
            "alias '' =value a=v a",
            "alias a='v'\n",
            "alias a='v'\nalias b='keep'\n",
        ),
        (
            "alias '' =value empty= empty",
            "alias empty=''\n",
            "alias a='old'\nalias b='keep'\nalias empty=''\n",
        ),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, stdout);
        assert_eq!(
            result.stderr,
            "alias: : not found\nalias: =value: not found\n"
        );
        assert_eq!(result.exit_code, 1);
        assert!(!result.used_typescript_bridge);

        let result = shell.exec("alias").unwrap();
        assert_eq!(result.stdout, state);
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn lookup_and_assignment_preserve_literal_payloads() {
    let mut shell = shell();
    let result = shell
        .exec("alias '=value=$(printf unexpected)' 'a=$(printf unexpected)' a")
        .unwrap();
    assert_eq!(result.stdout, "alias a='$(printf unexpected)'\n");
    assert_eq!(
        result.stderr,
        "alias: =value=$(printf unexpected): not found\n"
    );
    assert_eq!(result.exit_code, 1);
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("alias").unwrap().stdout, result.stdout);
}

#[test]
fn alias_operands_preserve_cancellation_and_command_admission() {
    let mut shell = shell();
    let script = "alias '' =value a=v a";
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(script, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert_eq!(
        shell.exec(script).unwrap_err(),
        ShellLimits::limit_error("maxCommands", 0)
    );
    shell.set_limits(ShellLimits::default());
    let result = shell.exec("alias").unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
}
