use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{
    BackendMode, CancellationToken, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell,
    ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn recursive_verbose_reports_only_created_directories_before_children() {
    for profile in ["memory", "mount", "overlay"] {
        for flags in ["-rv", "-rvb", "-r", "-rb"] {
            let memory = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: memory,
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => {
                    Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), memory).unwrap())
                }
                _ => memory,
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for (setup, expected, child, overwritten) in [
                ("mkdir -p src dst/src", "", None, false),
                ("mkdir -p src/sub dst/src/sub", "", None, false),
                (
                    "mkdir -p src/sub dst/src/sub; printf NEW > src/sub/a",
                    "'src/sub/a' -> 'dst/src/sub/a'\n",
                    Some("sub/a"),
                    false,
                ),
                (
                    "mkdir -p src dst/src; printf NEW > src/a; printf OLD > dst/src/a",
                    "'src/a' -> 'dst/src/a'\n",
                    Some("a"),
                    true,
                ),
                ("mkdir src dst", "'src' -> 'dst/src'\n", None, false),
                (
                    "mkdir -p src/sub dst; printf NEW > src/sub/a",
                    "'src' -> 'dst/src'\n'src/sub' -> 'dst/src/sub'\n'src/sub/a' -> 'dst/src/sub/a'\n",
                    Some("sub/a"),
                    false,
                ),
                (
                    "mkdir -p src/sub dst/src; printf NEW > src/sub/a",
                    "'src/sub' -> 'dst/src/sub'\n'src/sub/a' -> 'dst/src/sub/a'\n",
                    Some("sub/a"),
                    false,
                ),
            ] {
                assert_eq!(shell.exec(setup).unwrap().exit_code, 0, "{setup}");
                let result = shell.exec(&format!("cp {flags} src dst")).unwrap();
                assert_eq!(result.exit_code, 0, "{profile} {flags} {setup}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                let expected = if !flags.contains('v') {
                    ""
                } else if overwritten && flags.contains('b') {
                    "'src/a' -> 'dst/src/a' (backup: 'dst/src/a~')\n"
                } else {
                    expected
                };
                assert_eq!(result.stdout, expected, "{profile} {flags} {setup}");
                assert!(stat_fuse_path(fs.as_ref(), b"/dst/src", &Default::default()).is_ok());
                if let Some(child) = child {
                    for path in [format!("/src/{child}"), format!("/dst/src/{child}")] {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                path.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            b"NEW"
                        );
                    }
                    let backup = format!("/dst/src/{child}~");
                    if overwritten && flags.contains('b') {
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                backup.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            b"OLD"
                        );
                    } else {
                        assert!(
                            stat_fuse_path(fs.as_ref(), backup.as_bytes(), &Default::default())
                                .is_err()
                        );
                    }
                }
                assert_eq!(shell.exec("rm -r src dst").unwrap().exit_code, 0);
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn directory_reports_respect_output_budget_and_cancellation() {
    let expected = "'src' -> 'dst/src'\n'src/a' -> 'dst/src/a'\n";
    for limit in [expected.len() - 1, expected.len()] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("mkdir src dst; printf NEW > src/a")
                .unwrap()
                .exit_code,
            0
        );
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(
            shell
                .exec_cancellable("cp -rv src dst", Default::default(), cancel)
                .unwrap_err()
                .contains("cancelled")
        );
        assert!(stat_fuse_path(fs.as_ref(), b"/dst/src", &Default::default()).is_err());
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("cp -rv src dst");
        if limit < expected.len() {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
