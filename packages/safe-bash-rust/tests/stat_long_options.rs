use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn stat_accepts_unambiguous_long_option_prefixes() {
    let mut shell = shell();
    for (args, expected) in [
        ("--form=%s a", "3\n"),
        ("--form %s a", "3\n"),
        ("--fo=%s a", "3\n"),
        ("--format=%s a", "3\n"),
        ("a --forma=%s", "3\n"),
        ("--form= a", "\n"),
        ("--pr=%s a", "3"),
        ("--p %s a", "3"),
        ("--d --t --c=default --form=%s a", "3\n"),
        ("--file-s --form=%n a", "a\n"),
        ("-f --form=%n a", "a\n"),
        ("-f --pr=%n a", "a"),
        ("-f %z a", "3\n"),
    ] {
        let result = shell.exec(&format!("stat {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn stat_rejects_ambiguous_long_options_before_inspecting_files() {
    let mut shell = shell();
    for arg in ["--f", "--f=%s"] {
        let result = shell.exec(&format!("stat /missing {arg}")).unwrap();
        assert_eq!(result.exit_code, 1, "{arg}: {result:?}");
        assert_eq!(result.stdout, "", "{arg}");
        assert_eq!(
            result.stderr,
            format!(
                "stat: option '{arg}' is ambiguous; possibilities: '--file-system' '--format'\n"
            )
        );
        assert!(!result.used_typescript_bridge, "{arg}");
    }
}

#[test]
fn stat_long_options_preserve_missing_value_and_unknown_option_errors() {
    let mut shell = shell();
    for (arg, reason) in [
        ("--format", "missing format for '--format'"),
        ("--form", "missing format for '--form'"),
        ("--printf", "missing format for '--printf'"),
        ("--pr", "missing format for '--pr'"),
        ("--formats=%s", "unrecognized option '--formats=%s'"),
        ("--unknown", "unrecognized option '--unknown'"),
        ("--cached=no", "unrecognized option '--cached=no'"),
        ("--terse=yes", "unrecognized option '--terse=yes'"),
        ("--t=yes", "unrecognized option '--t=yes'"),
    ] {
        let result = shell.exec(&format!("stat /missing {arg}")).unwrap();
        assert_eq!(result.exit_code, 1, "{arg}: {result:?}");
        assert_eq!(result.stdout, "", "{arg}");
        assert_eq!(result.stderr, format!("stat: {reason}\n"), "{arg}");
        assert!(!result.used_typescript_bridge, "{arg}");
    }
    let result = shell.exec("stat -c %n -- --form=%s").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "stat: ENOENT: no such file or directory, lstat '/--form=%s'\n"
    );
    assert!(!result.used_typescript_bridge);
}
