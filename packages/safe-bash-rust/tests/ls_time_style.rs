use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_ls_time_styles_match_recorded_gnu_output_without_mutating_files() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "export LC_ALL=C TZ=UTC; mkdir tree; printf abc > tree/a; \
         chmod 644 tree/a; ln tree/a tree/hard; ln -s a tree/link; \
         touch -d @1704164647 tree/a",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();

    // Recorded GNU coreutils 9.10 dates, with the fixture provider's numeric
    // owner/group. No host reference command or filesystem is used.
    for (command, date) in [
        ("ls -n", "Jan  2  2024"),
        ("ls -n --full-time", "2024-01-02 03:04:07.000000000 +0000"),
        ("ls --full-time", "2024-01-02 03:04:07.000000000 +0000"),
        ("ls -n --time-style=+%s", "1704164647"),
        ("ls -n --time-style +%s", "1704164647"),
        ("TIME_STYLE=+%s ls -n", "1704164647"),
        ("TIME_STYLE=invalid ls -n --time-style=+%Y", "2024"),
        (
            "TIME_STYLE=+%s ls --full-time",
            "2024-01-02 03:04:07.000000000 +0000",
        ),
        ("ls --full-time --time-style=+%s", "1704164647"),
        (
            "ls --time-style=+%s --full-time",
            "2024-01-02 03:04:07.000000000 +0000",
        ),
        ("ls -n --time-style=long-iso", "2024-01-02 03:04"),
        ("ls -n --time-style=iso", "2024-01-02 "),
        ("ls -n --time-style=locale", "Jan  2  2024"),
        ("ls -n --time-style=posix-long-iso", "Jan  2  2024"),
        (
            "LC_ALL=C.UTF-8 ls -n --time-style=posix-long-iso",
            "2024-01-02 03:04",
        ),
        ("ls -n --time-style='+old\nrecent'", "old"),
        ("ls -n --time-style=+", ""),
        (
            "TZ=GMT-2 ls --full-time",
            "2024-01-02 05:04:07.000000000 +0200",
        ),
    ] {
        let result = shell.exec(&format!("{command} tree/a")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(
            result.stdout,
            format!("-rw-r--r-- 2 0 0 3 {date} tree/a\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }

    for command in [
        "TIME_STYLE=invalid ls",
        "ls --time-style=invalid",
        "ls --time-style=+%s",
    ] {
        let result = shell.exec(&format!("{command} tree/a")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "tree/a\n", "")
        );
        assert!(!result.used_typescript_bridge);
    }
    for command in [
        "ls -n --time-style=invalid tree/a",
        "TIME_STYLE=invalid ls -n tree/a",
        "ls -n --time-style='' tree/a",
        "ls -n --time-style='+a\nb\nc' tree/a",
        "ls --time-style",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (2, ""),
            "{command}"
        );
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }

    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 8,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        assert!(
            shell
                .exec("ls -n --full-time tree/a")
                .unwrap_err()
                .contains(error)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    let oversized = shell
        .exec("ls -n --time-style=+%1000000000Y tree/a")
        .unwrap();
    assert_eq!((oversized.exit_code, oversized.stdout.as_str()), (1, ""));
    assert!(oversized.stderr.contains("format width limit exceeded"));
    assert!(
        shell
            .exec("ls -n --time-style=+%1000Y tree/a")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn native_ls_selects_recent_formats_and_keeps_fractional_timestamps() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (setup, options, expected) in [
        (
            "touch -d @1704164647.125 file",
            "--full-time",
            "2024-01-02 03:04:07.125000000 +0000",
        ),
        (
            "touch -d @-0.5 file",
            "--time-style='+%s %N'",
            "-1 500000000",
        ),
        (
            "touch -d @4102444800 file",
            "--time-style='+old\nrecent'",
            "old",
        ),
        ("touch file", "--time-style='+old\nrecent'", "recent"),
    ] {
        let result = shell
            .exec(&format!(
                "export TZ=UTC LC_ALL=C; {setup}; chmod 644 file; ls -n {options} file"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            format!("-rw-r--r-- 1 0 0 0 {expected} file\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}
