use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, symlink_fuse_path};
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn pathchk_rejects_symlink_loops_and_keeps_checking_operands() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    let setup = shell.exec("ln -s loop loop; touch file").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for flags in ["", "-P"] {
        // GNU coreutils 9.7 and 9.10 return 1 for both recorded loop cases.
        // Retain the native command's existing quoted-path diagnostic style.
        let result = shell
            .exec(&format!("pathchk {flags} -- loop/child"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "pathchk: 'loop/child': Too many levels of symbolic links\n"
        );
        assert!(!result.used_typescript_bridge);
        let result = shell
            .exec(&format!(
                "pathchk {flags} -- loop/child missing/child file/child"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "pathchk: 'loop/child': Too many levels of symbolic links\npathchk: 'file/child': Not a directory\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn pathchk_accepts_missing_paths_and_portable_checks_skip_lookup() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    let setup = shell
        .exec("ln -s loop loop; ln -s missing dangling; touch file; mkdir dir")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for command in [
        "pathchk -- missing missing/child/deep dangling/child dir/child file",
        "pathchk -P -- missing/child dangling/child dir/child",
        "pathchk -p -- loop/child file/child missing/child",
        "pathchk --portability -- loop/child file/child missing/child",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn pathchk_reports_permission_errors_at_mount_boundaries() {
    let mounted = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(symlink_fuse_path(
        mounted.as_ref(),
        b"../outside",
        b"/escape",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(MemoryVfs::new().fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/mnt".into(),
            core: mounted,
            read_only: false,
        },
    ])
    .unwrap();
    let mut shell = shell(Arc::new(fs));
    for flags in ["", "-P", "-p", "--portability"] {
        let result = shell
            .exec(&format!("pathchk {flags} -- /mnt/escape/child"))
            .unwrap();
        let portable = matches!(flags, "-p" | "--portability");
        assert_eq!(
            result.exit_code,
            i32::from(!portable),
            "{flags}: {result:?}"
        );
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            if portable {
                ""
            } else {
                "pathchk: '/mnt/escape/child': Permission denied\n"
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}
