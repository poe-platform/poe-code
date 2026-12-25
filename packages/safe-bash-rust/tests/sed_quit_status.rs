use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn quit_statuses_match_recorded_gnu_49_low_bytes() {
    // GNU sed 4.9, LC_ALL=C: recorded statuses and exact stdout for stdin a\nb\n.
    // No reference executable runs in the suite.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (argument, status) in [
        ("", 0),
        ("0", 0),
        ("255", 255),
        ("256", 0),
        ("257", 1),
        ("511", 255),
        ("999", 231),
        ("4294967294", 254),
        ("4294967295", 0),
        ("4294967296", 0),
        ("9007199254740993", 1),
    ] {
        for (command, stdout) in [('q', "a\n"), ('Q', "")] {
            let result = shell
                .exec_with_options(
                    &format!("sed '{command} {argument}'"),
                    ExecOptions {
                        stdin: Some("a\nb\n".into()),
                        env: [("LC_ALL".into(), "C".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, status, "{command} {argument}: {result:?}");
            assert_eq!(result.stdout, stdout, "{command} {argument}");
            assert_eq!(result.stderr, "", "{command} {argument}");
            assert!(!result.used_typescript_bridge, "{command} {argument}");
        }
    }
}

#[test]
fn debug_retains_recorded_gnu_49_quit_status_before_truncation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (argument, display, status) in [("257", "q 257", 1), ("4294967295", "q", 0)] {
        let result = shell
            .exec_with_options(
                &format!("sed --debug 'q {argument}'"),
                ExecOptions {
                    stdin: Some("a\n".into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{argument}: {result:?}");
        assert_eq!(
            result.stdout,
            format!(
                "SED PROGRAM:\n  {display}\nINPUT:   'STDIN' line 1\nPATTERN: a\nCOMMAND: {display}\na\n"
            ),
            "{argument}"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
