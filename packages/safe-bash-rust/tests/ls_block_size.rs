use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn block_sizes_round_long_sizes_without_changing_files_or_links() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell.exec("mkdir -p tree/private; printf secret > tree/private/hidden; chmod 000 tree/private; printf abc > tree/a; touch tree/empty; truncate -s 1234 tree/large; chmod 644 tree/a tree/empty tree/large; ln tree/a tree/hard; ln -s a tree/link; touch -d @1704164647 tree/a tree/empty tree/large").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let identity = shell.exec("stat -c '%u %g' tree/a").unwrap();
    assert_eq!((identity.exit_code, identity.stderr.as_str()), (0, ""));

    // Recorded GNU coreutils 9.10 regression: three bytes become two blocks.
    // Keep the provider's owner/group values; do not assume host identity parity.
    let result = shell.exec("ls -n --block-size=2 tree/a").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        format!(
            "-rw-r--r-- 2 {} 2 Jan  2  2024 tree/a\n",
            identity.stdout.trim()
        )
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);

    // Adjacent size/suffix and option-order controls recorded with GNU 9.4.
    for (flags, operand, size) in [
        ("", "a", "3"),
        ("--block-size 2", "a", "2"),
        ("--block-s=2", "a", "2"),
        ("--block-s 2", "a", "2"),
        ("--block-size=3", "a", "1"),
        ("--block-size=2", "empty", "0"),
        ("--block-size=2", "hard", "2"),
        ("--block-size=2", "link", "1"),
        ("--block-size=2 -L", "link", "2"),
        ("--block-size=1K", "large", "2"),
        ("--block-size=K", "large", "2K"),
        ("--block-size=KiB", "large", "2KiB"),
        ("--block-size=KB", "large", "2kB"),
        ("--block-size=2 --block-size=1", "a", "3"),
        ("-h --block-size=1", "large", "1234"),
        ("--block-size=1 -h", "large", "1.3K"),
        ("--block-size=1 --human-readable", "large", "1.3K"),
        ("--block-size=human-readable", "large", "1.3K"),
        ("--block-size=si", "large", "1.3k"),
    ] {
        let result = shell
            .exec(&format!("ls -n {flags} tree/{operand}"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(
            result.stdout.split_whitespace().nth(4),
            Some(size),
            "{flags}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    let result = shell.exec("ls --block-size=2 tree/a").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "tree/a\n", "")
    );
    assert!(!result.used_typescript_bridge);

    let denied = shell
        .exec("ls -n --block-size=2 tree/private/hidden")
        .unwrap();
    assert_eq!((denied.exit_code, denied.stdout.as_str()), (2, ""));
    assert!(denied.stderr.contains("EACCES"), "{denied:?}");
    assert!(!denied.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);

    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 1,
                ..ShellLimits::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..ShellLimits::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("ls -nR --block-size=2 tree").unwrap_err();
        assert!(error.contains(expected), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn invalid_block_sizes_fail_before_filesystem_access() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..ShellLimits::default()
    });
    for flags in [
        "--block-size",
        "--block-size=",
        "--block-size=0",
        "--block-size=-1",
        "--block-size=2bad",
        "--block-size=9999999999999999999999999999999999",
    ] {
        let result = shell.exec(&format!("ls -n {flags}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (2, ""),
            "{flags}"
        );
        let diagnostic = if flags == "--block-size" {
            "ls: option '--block-size' requires an argument"
        } else {
            "ls: invalid --block-size argument"
        };
        assert!(result.stderr.starts_with(diagnostic), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
