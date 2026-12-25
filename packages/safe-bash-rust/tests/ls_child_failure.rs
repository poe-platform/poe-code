use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (MemoryVfs, Shell) {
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
            "export LC_ALL=C TZ=UTC; mkdir tree; printf x > tree/good; \
         chmod 644 tree/good; chmod 755 tree; ln -s absent tree/broken; \
         touch -d @1704164646 tree/good",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn dangling_child_keeps_readable_long_rows_and_file_state() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    let identity = shell.exec("stat -c '%u %g' tree/good").unwrap();
    assert_eq!((identity.exit_code, identity.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.10 projection: status 1 and the readable row
    // survive a failed dereference. Allocation totals, unknown metadata columns,
    // account names and alignment are outside this provider-independent check.
    for flags in ["-lL", "-nL", "-nLS", "-nLt", "-nLr"] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(
            result.stderr,
            "ls: ENOENT: no such file or directory, stat '/tree/broken'\n"
        );
        let good = result.stdout.lines().find(|line| line.ends_with(" good"));
        assert_eq!(
            good,
            Some(
                format!(
                    "-rw-r--r-- 1 {} 1 Jan  2  2024 good",
                    identity.stdout.trim()
                )
                .as_str()
            ),
            "{flags}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for (command, expected) in [
        ("ls -L tree", "broken\ngood\n"),
        ("ls tree", "broken\ngood\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("ls -l tree").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(result.stdout.contains("broken -> absent\n"));
    let result = shell.exec("ls -nL tree/broken tree/good").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stdout.ends_with(" tree/good\n"));
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn recursive_child_errors_keep_later_siblings_and_limits() {
    let (fs, mut shell) = fixture();
    let setup = shell.exec("mkdir tree/adir tree/zdir; printf a > tree/adir/a; printf z > tree/zdir/z; ln -s absent tree/adir/broken").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let result = shell.exec("ls -LR tree").unwrap();
    assert_eq!(result.exit_code, 1);
    // Extend the recorded broken-link case with nested and later siblings:
    // failed metadata must not hide names or stop recursive listing.
    assert_eq!(
        result.stdout,
        "tree:\nadir\nbroken\ngood\nzdir\n\ntree/adir:\na\nbroken\n\ntree/zdir:\nz\n"
    );
    assert_eq!(
        result.stderr,
        "ls: ENOENT: no such file or directory, stat '/tree/broken'\nls: ENOENT: no such file or directory, stat '/tree/adir/broken'\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 5,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("ls -nLR tree").unwrap_err();
        assert!(error.contains(expected), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn recursive_cycle_does_not_discard_pending_siblings() {
    let (fs, mut shell) = fixture();
    let setup = shell
        .exec("rm tree/broken; ln -s . tree/aloop; mkdir tree/zdir; printf z > tree/zdir/z")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let result = shell.exec("ls -LR tree").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "tree:\naloop\ngood\nzdir\n\ntree/zdir:\nz\n");
    assert_eq!(
        result.stderr,
        "ls: ELOOP: too many symbolic links encountered '/tree/aloop'\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn denied_recursive_directory_keeps_siblings_without_exposing_contents() {
    let (fs, mut shell) = fixture();
    let setup = shell.exec("rm tree/broken; mkdir tree/adenied tree/zdir; printf secret > tree/adenied/hidden; printf z > tree/zdir/z; chmod 100 tree/adenied").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let result = shell.exec("ls -LR tree").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        result.stdout,
        "tree:\nadenied\ngood\nzdir\n\ntree/adenied:\n\ntree/zdir:\nz\n"
    );
    assert_eq!(
        result.stderr,
        "ls: EACCES: permission denied, readdir '/tree/adenied'\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}
