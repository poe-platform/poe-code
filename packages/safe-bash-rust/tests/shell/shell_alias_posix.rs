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

fn alias_state(shell: &Shell) -> Vec<(String, String)> {
    shell
        .env()
        .iter()
        .filter(|(key, _)| key.starts_with("\0alias__") || key.as_str() == "\0set_posix")
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

#[test]
fn listing_and_query_follow_current_posix_state() {
    // Recorded Bash 5.3 output, including reusable -p output in POSIX mode.
    let mut shell = shell();
    let result = shell.exec("alias -- a=value -x=dash").unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    assert_eq!(shell.env().get("\0alias__a").unwrap(), "value");
    assert_eq!(shell.env().get("\0alias__-x").unwrap(), "dash");

    for posix in [false, true, false] {
        let result = shell
            .exec(if posix {
                "set -o posix"
            } else {
                "set +o posix"
            })
            .unwrap();
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert_eq!(
            shell.env().get("\0set_posix").unwrap(),
            if posix { "1" } else { "0" }
        );
        let before = alias_state(&shell);

        for script in ["alias", "alias -- -x a", "alias -p"] {
            let result = shell.exec(script).unwrap();
            let expected = if posix && script != "alias -p" {
                "-x='dash'\na='value'\n"
            } else {
                "alias -- -x='dash'\nalias a='value'\n"
            };
            assert_eq!(result.stdout, expected, "posix={posix}: {script}");
            assert_eq!(result.stderr, "", "posix={posix}: {script}");
            assert_eq!(result.exit_code, 0, "posix={posix}: {script}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(alias_state(&shell), before, "posix={posix}: {script}");
        }
    }
}

#[test]
fn posix_alias_display_preserves_literal_payloads() {
    let mut shell = shell();
    let result = shell
        .exec(r#"set -o posix; alias -- '-x=it'\''s $(printf unexpected)'"#)
        .unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    assert_eq!(shell.env().get("\0set_posix").unwrap(), "1");
    assert_eq!(
        shell.env().get("\0alias__-x").unwrap(),
        "it's $(printf unexpected)"
    );
    let before = alias_state(&shell);
    for (script, expected) in [
        ("alias", "-x='it'\\''s $(printf unexpected)'\n"),
        ("alias -- -x", "-x='it'\\''s $(printf unexpected)'\n"),
        ("alias -p", "alias -- -x='it'\\''s $(printf unexpected)'\n"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(alias_state(&shell), before, "{script}");
    }
}

#[test]
fn posix_alias_display_preserves_cancellation_and_command_admission() {
    for script in ["alias", "alias -- -x a", "alias -p"] {
        let mut shell = shell();
        assert_eq!(
            shell
                .exec("set -o posix; alias -- a=value -x=dash")
                .unwrap()
                .exit_code,
            0
        );
        let before = alias_state(&shell);
        let token = CancellationToken::new();
        token.cancel();
        assert_eq!(
            shell
                .exec_cancellable(script, ExecOptions::default(), token)
                .unwrap_err(),
            "Execution aborted: cancelled"
        );
        assert_eq!(alias_state(&shell), before);
        shell.set_limits(ShellLimits {
            max_commands: 0,
            ..Default::default()
        });
        assert_eq!(
            shell.exec(script).unwrap_err(),
            ShellLimits::limit_error("maxCommands", 0)
        );
        assert_eq!(alias_state(&shell), before);
    }
}
