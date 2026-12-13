use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn envsubst_stops_at_the_format_when_posixly_correct_is_present() {
    for value in ["", "1"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for args in [
            "'$A' -v",
            "'$A' --variables",
            "'$A' --help",
            "'$A' --version",
            "'$A' --invalid",
            "'' -v",
            "-v '$A' --",
        ] {
            let script = format!("POSIXLY_CORRECT='{value}' envsubst {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 1, "{script}: {result:?}");
            assert_eq!(result.stdout, "", "{script}");
            assert_eq!(result.stderr, "envsubst: too many arguments\n", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn envsubst_preserves_leading_options_terminators_and_unset_permutation() {
    for environment in [
        "unset POSIXLY_CORRECT;",
        "POSIXLY_CORRECT=''",
        "POSIXLY_CORRECT=1",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (args, stdout) in [
            ("-v '$A ${B} $A'", "A\nB\nA\n"),
            ("-v -- '-$A'", "A\n"),
            ("-- '-v $A'", "alpha $B"),
            ("'$A'", "alpha $B"),
            ("", "alpha beta"),
        ] {
            let script = format!("{environment} A=alpha B=beta envsubst {args}");
            let result = shell
                .exec_with_options(
                    &script,
                    ExecOptions {
                        stdin: Some("$A $B".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
        let script = format!("{environment} envsubst -- '$A' -v");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 1, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert_eq!(result.stderr, "envsubst: too many arguments\n", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in ["'$A' -v", "'$A' --variables", "-v '$A' --"] {
        let script = format!("unset POSIXLY_CORRECT; envsubst {args}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout, "A\n", "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
