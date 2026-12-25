use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn signed_du_depths_match_recorded_gnu_and_keep_budgets() {
    let memory = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(memory.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir -p tree/sub; printf a > tree/sub/a; chmod 755 tree tree/sub; chmod 644 tree/sub/a; ln -s sub tree/zlink").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = memory.export_entries().unwrap();
    // GNU coreutils 9.7/9.10 recorded output; no native reference execution.
    for (depth, expected) in [
        ("0", "4\ttree\n"),
        ("1", "2\ttree/sub\n4\ttree\n"),
        ("+1", "2\ttree/sub\n4\ttree\n"),
        ("-1", "4\ttree\n"),
        ("-2", "4\ttree\n"),
    ] {
        for flags in [
            format!("--max-depth={depth}"),
            format!("--max-depth {depth}"),
            format!("-d{depth}"),
            format!("-d {depth}"),
        ] {
            let result = shell.exec(&format!("du --inodes {flags} tree")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{flags}"
            );
            assert_eq!(result.stdout, expected, "{flags}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(memory.export_entries().unwrap(), before);
        }
    }
    for depth in ["+1", "-1", "-2"] {
        for (limits, expected) in [
            (
                ShellLimits {
                    max_filesystem_operations: 2,
                    ..Default::default()
                },
                "maxFileSystemOperations",
            ),
            (
                ShellLimits {
                    max_output_bytes: 2,
                    ..Default::default()
                },
                "maxOutputBytes",
            ),
        ] {
            shell.set_limits(limits);
            let error = shell
                .exec(&format!("du --inodes --max-depth={depth} tree"))
                .unwrap_err();
            assert!(error.contains(expected), "{error}");
            assert_eq!(memory.export_entries().unwrap(), before);
        }
    }
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for value in [
        "",
        "+",
        "-",
        "++1",
        "--1",
        "+-1",
        "1.5",
        "1e2",
        "9007199254740992",
        "-9007199254740992",
    ] {
        let result = shell
            .exec(&format!("du --inodes --max-depth={value} tree"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{value}");
        assert!(result.stdout.is_empty());
        assert!(
            result.stderr.contains("invalid maximum depth"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
