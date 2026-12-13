use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

fn seed(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8], mode: u32) {
    run_fuse_future(write_fuse_file(
        fs,
        path.as_bytes(),
        bytes,
        &OpenFuseOutputOptions {
            mode: Some(mode),
            ..Default::default()
        },
    ))
    .unwrap();
}

fn fixture(
    profile: &str,
    original: &[u8],
    mode: u32,
    backup: Option<&str>,
) -> Arc<dyn FuseFileSystem> {
    let memory = Arc::new(MemoryVfs::new().fuse());
    seed(memory.as_ref(), "/target", original, mode);
    if let Some(path) = backup {
        seed(memory.as_ref(), path, b"previous backup\n", 0o666);
    }
    match profile {
        "memory" => memory,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: memory,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap()),
        _ => unreachable!(),
    }
}

fn assert_file(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8], mode: u32) {
    assert_eq!(
        run_fuse_future(read_fuse_file(fs, path.as_bytes(), &Default::default())).unwrap(),
        bytes,
        "{path} contents"
    );
    let stat = stat_fuse_path(fs, path.as_bytes(), &Default::default()).unwrap();
    assert_eq!(stat.metadata.mode & 0o7777, mode, "{path} mode");
    assert_eq!(stat.metadata.nlink, Some(1), "{path} links");
}

#[test]
fn backups_preserve_source_modes_and_bytes_across_naming_policies() {
    for profile in ["memory", "mount", "overlay"] {
        for mode in [0o600, 0o640, 0o644, 0o755] {
            for (flags, backup) in [
                ("-b", "/target.orig"),
                ("-b -z .saved", "/target.saved"),
                ("-b -B saved-", "/saved-target.orig"),
                ("-b -Y saved-", "/saved-target.orig"),
                ("-b -V numbered", "/target.~1~"),
                ("-b -V existing", "/target.orig"),
            ] {
                for atomic in ["", "--atomic"] {
                    for (original, replacement, newline_marker) in [
                        ("old\n", "new\n", ""),
                        ("żółw 🦀\n", "海\n", ""),
                        ("old", "new", "\\ No newline at end of file\n"),
                    ] {
                        let fs = fixture(profile, original.as_bytes(), mode, None);
                        let mut shell = Shell::new(
                            fs.clone(),
                            ShellOptions {
                                mode: BackendMode::NativeOnly,
                                ..Default::default()
                            },
                        );
                        let result = shell.exec(&format!(
                            "patch -s {flags} {atomic} target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-{}\n{newline_marker}+{}\n{newline_marker}PATCH",
                            original.trim_end_matches('\n'), replacement.trim_end_matches('\n')
                        )).unwrap();
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stdout.as_str(),
                                result.stderr.as_str()
                            ),
                            (0, "", ""),
                            "{profile} {mode:o} {flags} {atomic}"
                        );
                        assert_file(fs.as_ref(), "/target", replacement.as_bytes(), mode);
                        assert_file(fs.as_ref(), backup, original.as_bytes(), mode);
                        drop(shell);
                        run_fuse_future(fs.destroy()).unwrap();
                    }
                }
            }
        }
    }
}

#[test]
fn replacement_backups_take_source_mode_and_numbered_backups_leave_older_versions() {
    for profile in ["memory", "mount", "overlay"] {
        for mode in [0o600, 0o640, 0o644, 0o755] {
            for atomic in ["", "--atomic"] {
                for (flags, previous, backup) in [
                    ("-b", "/target.orig", "/target.orig"),
                    ("-b -V existing", "/target.~1~", "/target.~2~"),
                ] {
                    let fs = fixture(profile, b"old\n", mode, Some(previous));
                    let mut shell = Shell::new(
                        fs.clone(),
                        ShellOptions {
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    let result = shell.exec(&format!(
                        "patch -s {flags} {atomic} target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\nPATCH"
                    )).unwrap();
                    assert_eq!(result.exit_code, 0, "{}", result.stderr);
                    assert_file(fs.as_ref(), "/target", b"new\n", mode);
                    assert_file(fs.as_ref(), backup, b"old\n", mode);
                    if backup != previous {
                        assert_file(fs.as_ref(), previous, b"previous backup\n", 0o666);
                    }
                    drop(shell);
                    run_fuse_future(fs.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn disabled_backups_and_failed_atomic_hunks_leave_previous_backups_unchanged() {
    for profile in ["memory", "mount", "overlay"] {
        for (flags, removed, expected, status) in [
            ("--no-backup-if-mismatch", "old", b"new\n".as_slice(), 0),
            ("--atomic --no-backup-if-mismatch", "old", b"new\n", 0),
            ("--atomic -b", "different", b"old\n", 1),
        ] {
            let fs = fixture(profile, b"old\n", 0o640, Some("/target.orig"));
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&format!(
                "patch -s -f {flags} target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-{removed}\n+new\nPATCH"
            )).unwrap();
            assert_eq!(result.exit_code, status, "{}", result.stderr);
            assert_file(fs.as_ref(), "/target", expected, 0o640);
            assert_file(fs.as_ref(), "/target.orig", b"previous backup\n", 0o666);
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn refused_backup_publication_preserves_existing_bytes_and_modes() {
    for existing in [false, true] {
        let memory = MemoryVfs::new();
        let fs = Arc::new(memory.fuse());
        seed(fs.as_ref(), "/target", b"old\n", 0o640);
        if existing {
            seed(fs.as_ref(), "/target.orig", b"previous backup\n", 0o666);
        }
        memory.set_max_file_bytes(3);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(
            "patch -s --atomic -b target <<'PATCH'\n--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\nPATCH"
        ).unwrap();
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert_file(fs.as_ref(), "/target", b"old\n", 0o640);
        if existing {
            assert_file(fs.as_ref(), "/target.orig", b"previous backup\n", 0o666);
        } else {
            assert!(
                stat_fuse_path(fs.as_ref(), b"/target.orig", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
