use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf x > tree/a; printf xxxxxxxxxxxxxx > tree/z; \
         chmod 644 tree/a tree/z; touch -d @1704164646 tree/a tree/z",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn long_sizes_match_recorded_reference_for_operands_and_directory_rows() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    // GNU coreutils 9.10 captured file rows, with MemoryVfs numeric identities.
    // Directory allocation totals are provider-dependent and are not projected.
    for (command, expected) in [
        (
            "ls -n tree/a tree/z",
            "-rw-r--r-- 1 0 0  1 Jan  2  2024 tree/a\n-rw-r--r-- 1 0 0 14 Jan  2  2024 tree/z\n",
        ),
        (
            "ls -nr tree/a tree/z",
            "-rw-r--r-- 1 0 0 14 Jan  2  2024 tree/z\n-rw-r--r-- 1 0 0  1 Jan  2  2024 tree/a\n",
        ),
        (
            "ls -n tree",
            "-rw-r--r-- 1 0 0  1 Jan  2  2024 a\n-rw-r--r-- 1 0 0 14 Jan  2  2024 z\n",
        ),
        ("ls -n tree/a", "-rw-r--r-- 1 0 0 1 Jan  2  2024 tree/a\n"),
        (
            "ls -n --block-size=2 tree/a tree/z",
            "-rw-r--r-- 1 0 0 1 Jan  2  2024 tree/a\n-rw-r--r-- 1 0 0 7 Jan  2  2024 tree/z\n",
        ),
        (
            "ls -ng tree/a tree/z",
            "-rw-r--r-- 1 0  1 Jan  2  2024 tree/a\n-rw-r--r-- 1 0 14 Jan  2  2024 tree/z\n",
        ),
        ("ls tree/a tree/z", "tree/a\ntree/z\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn size_widths_use_formatted_sizes_and_reset_between_listing_groups() {
    let (fs, mut shell) = fixture();
    let setup = shell.exec("mkdir small; printf x > small/b; truncate -s 1234 large; chmod 644 small/b large; touch -d @1704164646 small/b large").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        (
            "ls -nh tree/a large",
            "-rw-r--r-- 1 0 0 1.3K Jan  2  2024 large\n-rw-r--r-- 1 0 0    1 Jan  2  2024 tree/a\n",
        ),
        (
            "ls -n large small tree",
            "-rw-r--r-- 1 0 0 1234 Jan  2  2024 large\n\nsmall:\n-rw-r--r-- 1 0 0 1 Jan  2  2024 b\n\ntree:\n-rw-r--r-- 1 0 0  1 Jan  2  2024 a\n-rw-r--r-- 1 0 0 14 Jan  2  2024 z\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn long_sizes_preserve_links_permissions_and_resource_limits() {
    let (fs, mut shell) = fixture();
    let setup = shell.exec("ln tree/a hard; ln -s tree/a link; mkdir private; printf secret > private/hidden; chmod 000 private").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let topology = shell
        .exec("stat -c '%i %h' tree/a hard link; readlink link")
        .unwrap();
    let result = shell.exec("ls -n tree/a hard tree/z").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "-rw-r--r-- 2 0 0  1 Jan  2  2024 hard\n-rw-r--r-- 2 0 0  1 Jan  2  2024 tree/a\n-rw-r--r-- 1 0 0 14 Jan  2  2024 tree/z\n"
    );
    assert!(!result.used_typescript_bridge);
    let result = shell.exec("ls -n --time-style=+fixed link tree/z").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "lrwxrwxrwx 1 0 0  6 fixed link -> tree/a\n-rw-r--r-- 1 0 0 14 fixed tree/z\n"
    );
    assert!(!result.used_typescript_bridge);
    let after = shell
        .exec("stat -c '%i %h' tree/a hard link; readlink link")
        .unwrap();
    assert_eq!(after.stdout, topology.stdout);
    assert_eq!(fs.export_entries().unwrap(), before);
    let denied = shell.exec("ls -n private/hidden").unwrap();
    assert_eq!((denied.exit_code, denied.stdout.as_str()), (2, ""));
    assert!(denied.stderr.contains("EACCES"));
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 4,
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
        assert!(shell.exec("ls -nR tree").unwrap_err().contains(diagnostic));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
