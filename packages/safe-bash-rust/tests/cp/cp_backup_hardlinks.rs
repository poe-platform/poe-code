use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions, VfsEntryKind};
use std::sync::Arc;

#[test]
fn cp_backup_copies_distinct_hard_links_and_honors_force_same_file_exception() {
    for profile in ["memory", "mount", "overlay"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: upper.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap()),
            _ => upper.clone(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (flags, backup) in [("-b", "/b~"), ("--backup=numbered", "/b.~1~")] {
            for payload in [b"PAYLOAD".as_slice(), b"a\0b\n", b""] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/a",
                    payload,
                    &Default::default(),
                ))
                .unwrap();
                let setup = shell.exec("chmod 640 a; ln a b").unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let original = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
                let result = shell.exec(&format!("cp {flags} a b")).unwrap();
                assert_eq!(result.exit_code, 0, "{profile} {flags}: {result:?}");
                assert!(result.stdout.is_empty() && result.stderr.is_empty());
                assert!(!result.used_typescript_bridge);
                for path in ["/a", "/b", backup] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            path.as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        payload
                    );
                    let stat =
                        stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                    assert_eq!(stat.metadata.kind, VfsEntryKind::File);
                    assert_eq!(stat.metadata.mode & 0o777, 0o640);
                    assert_eq!(stat.metadata.nlink, Some(if path == "/b" { 1 } else { 2 }));
                    if path == "/b" {
                        assert_ne!(stat.metadata.identity, original.metadata.identity);
                    } else {
                        assert_eq!(stat.metadata.identity, original.metadata.identity);
                    }
                }
                assert_eq!(
                    shell.exec(&format!("rm a b '{backup}'")).unwrap().exit_code,
                    0
                );
            }
        }
        for (setup, command, backup) in [
            ("", "cp -fb a a", "/a~"),
            ("", "cp -fb a ./a", "/a~"),
            ("ln -s . via", "cp -fb a via/a", "/a~"),
            ("", "cp -f --backup=numbered a a", "/a.~1~"),
            (
                "printf OLD > a.~1~",
                "cp -f --backup=existing a a",
                "/a.~2~",
            ),
            ("", "cp -f -S .bak a a", "/a.bak"),
            ("printf OLD > a~; chmod 640 a~", "cp -fb a a", "/a~"),
        ] {
            for payload in [b"PAYLOAD".as_slice(), b"a\0b\n", b""] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/a",
                    payload,
                    &Default::default(),
                ))
                .unwrap();
                let result = shell
                    .exec(&format!("chmod 640 a; ln a peer; {setup}"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{profile} {command}: {result:?}");
                assert!(result.stdout.is_empty() && result.stderr.is_empty());
                assert!(!result.used_typescript_bridge);
                for path in ["/a", "/peer", backup] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            path.as_bytes(),
                            &Default::default(),
                        ))
                        .unwrap(),
                        payload
                    );
                    let after =
                        stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                    assert_eq!(after.metadata.kind, VfsEntryKind::File);
                    assert_eq!(after.metadata.mode & 0o777, 0o640);
                    if path == backup {
                        assert_ne!(after.metadata.identity, before.metadata.identity);
                        assert_eq!(after.metadata.nlink, Some(1));
                    } else {
                        assert_eq!(after.metadata.identity, before.metadata.identity);
                        assert_eq!(after.revision, before.revision);
                        assert_eq!(after.metadata.nlink, Some(2));
                        assert_eq!(after.mtime_ns, before.mtime_ns);
                    }
                }
                assert_eq!(
                    shell
                        .exec("rm -f a peer a~ a.~1~ a.~2~ a.bak via")
                        .unwrap()
                        .exit_code,
                    0
                );
            }
        }
        for (setup, command) in [
            ("", "cp a a"),
            ("", "cp -f a a"),
            ("ln a b", "cp a b"),
            ("", "cp -b a a"),
            ("", "cp --backup=numbered a ./a"),
            ("ln -s . via", "cp -b a via/a"),
            ("ln a b; ln a b~", "cp -b a b"),
            ("ln a b; ln a b~", "cp -b b~ b"),
            ("ln a a~", "cp -fb a a"),
            ("ln -s a a~", "cp -fb a a"),
        ] {
            assert_eq!(shell.exec("printf PAYLOAD > a").unwrap().exit_code, 0);
            assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
            let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 1, "{profile} {command}: {result:?}");
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/a", &Default::default())).unwrap(),
                b"PAYLOAD"
            );
            let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
            assert_eq!(after.revision, before.revision);
            assert_eq!(
                shell.exec("rm -f a b b~ a~ a.~1~ via").unwrap().exit_code,
                0
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}
