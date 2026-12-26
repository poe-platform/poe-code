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
fn invalid_options_report_the_flag_and_usage_without_mutating_aliases() {
    // Recorded Bash 5.3 diagnostic, with the reference script's prefix removed.
    for script in ["unalias -ax a", "unalias -xa", "unalias -a -x a"] {
        for value in ["old", "$(printf unexpected)"] {
            let mut shell = shell();
            assert_eq!(
                shell
                    .exec(&format!("alias 'a={value}' b=keep"))
                    .unwrap()
                    .exit_code,
                0
            );
            let result = shell.exec(script).unwrap();
            assert_eq!(result.stdout, "", "{script}");
            assert_eq!(
                result.stderr,
                "unalias: -x: invalid option\nunalias: usage: unalias [-a] name [name ...]\n",
                "{script}"
            );
            assert_eq!(result.exit_code, 2, "{script}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell
                    .env()
                    .iter()
                    .filter_map(|(key, value)| key
                        .strip_prefix("\0alias__")
                        .map(|name| (name, value.as_str())))
                    .collect::<Vec<_>>(),
                [("a", value), ("b", "keep")],
                "{script}"
            );
        }
    }
}

#[test]
fn clear_all_and_literal_name_operands_still_remove_aliases() {
    for (script, remaining) in [
        ("unalias -a", &[][..]),
        ("unalias -aa a", &[][..]),
        ("unalias -- -x a", &[("b", "keep")][..]),
    ] {
        let mut shell = shell();
        assert_eq!(
            shell
                .exec("alias -- '-x=$(printf unexpected)' a=old b=keep")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, "", "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            remaining,
            "{script}"
        );
    }
}

#[test]
fn cancellation_and_command_admission_preserve_aliases() {
    for script in ["unalias -ax a", "unalias -xa", "unalias -a", "unalias -- a"] {
        let mut shell = shell();
        assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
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
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            [("a", "old"), ("b", "keep")],
            "{script}"
        );
    }
}
