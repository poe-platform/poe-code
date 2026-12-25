use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn explicit_zero_context_groups_matches() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep 3.11 output with literal and regex patterns.
    for pattern in ["hit", "h[it]*"] {
        for (flags, stdout) in [
            ("-A0", "hit\n--\nhit\n"),
            ("-B0", "hit\n--\nhit\n"),
            ("-C0", "hit\n--\nhit\n"),
            ("-0", "hit\n--\nhit\n"),
            ("--after-context=0", "hit\n--\nhit\n"),
            ("--before-context 0", "hit\n--\nhit\n"),
            ("--context=0", "hit\n--\nhit\n"),
            ("-C1 -C0", "hit\n--\nhit\n"),
            ("-C0 --group-separator=SEP", "hit\nSEP\nhit\n"),
            ("-C0 -n", "1:hit\n--\n3:hit\n"),
            ("-C0 -o", "hit\n--\nhit\n"),
            ("-C0 -no", "1:hit\n--\n3:hit\n"),
            ("", "hit\nhit\n"),
            ("--group-separator=SEP", "hit\nhit\n"),
            ("-C0 --no-group-separator", "hit\nhit\n"),
            ("-C0 -c", "2\n"),
        ] {
            let script = format!("grep {flags} '{pattern}'");
            let result = shell
                .exec_with_options(
                    &script,
                    ExecOptions {
                        stdin: Some("hit\nx\nhit\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn zero_context_aliases_keep_adjacent_matches_together() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["egrep", "fgrep", "rgrep"] {
        let result = shell
            .exec_with_options(
                &format!("{command} -C0 -no hit -"),
                ExecOptions {
                    stdin: Some("hit\nhit\nx\nhit\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "1:hit\n2:hit\n--\n4:hit\n", "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
