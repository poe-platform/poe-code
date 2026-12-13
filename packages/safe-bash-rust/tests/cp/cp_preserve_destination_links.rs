use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

fn filesystem(profile: &str) -> Arc<dyn FuseFileSystem> {
    let memory = Arc::new(MemoryVfs::new().fuse());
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
        "overlay" => Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), memory).unwrap()),
        _ => unreachable!(),
    }
}

fn check(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8], nlink: usize, mode: u32) {
    assert_eq!(
        run_fuse_future(read_fuse_file(fs, path.as_bytes(), &Default::default())).unwrap(),
        bytes,
        "{path} contents"
    );
    let stat = stat_fuse_path(fs, path.as_bytes(), &Default::default()).unwrap();
    assert_eq!(stat.metadata.nlink, Some(nlink), "{path} link count");
    assert_eq!(stat.metadata.mode & 0o7777, mode, "{path} mode");
}

#[test]
fn cp_preserve_links_keeps_destination_aliases_and_readers() {
    // GNU cp controls: ordinary copying writes through existing hard links;
    // preserving links replaces a multiply-linked destination, except attributes-only.
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for source_links in [1, 2] {
            for destination_links in [1, 2] {
                for umask in [0o022, 0o077] {
                    for (flags, preserve_links, attributes_only, remove, mode) in [
                        ("-d", true, false, false, false),
                        ("--preserve=links", true, false, false, false),
                        ("", false, false, false, false),
                        (
                            "--attributes-only --preserve=links",
                            true,
                            true,
                            false,
                            false,
                        ),
                        ("--remove-destination", false, false, true, false),
                        ("--preserve=links,mode", true, false, false, true),
                    ] {
                        let setup = shell
                            .exec(&format!(
                                "umask {umask:03o}; printf PAYLOAD > source; chmod 664 source; \
                             printf OLD > target; chmod 640 target"
                            ))
                            .unwrap();
                        assert_eq!(setup.exit_code, 0, "{setup:?}");
                        if source_links == 2 {
                            assert_eq!(shell.exec("ln source source.alias").unwrap().exit_code, 0);
                        }
                        if destination_links == 2 {
                            assert_eq!(shell.exec("ln target target.alias").unwrap().exit_code, 0);
                        }
                        let old = fs
                            .lookup(fs.root(), b"target", &Default::default())
                            .unwrap();
                        let reader = run_fuse_future(fs.open(
                            old.ino,
                            &FuseOpenOptions {
                                access: FuseAccess::Read,
                                synchronization: None,
                                write_operation: None,
                                special: None,
                            },
                            &Default::default(),
                        ))
                        .unwrap();
                        let result = shell.exec(&format!("cp {flags} source target")).unwrap();
                        assert_eq!(result.exit_code, 0, "{profile} {flags}: {result:?}");
                        assert!(!result.used_typescript_bridge);
                        assert!(
                            result.stdout.is_empty() && result.stderr.is_empty(),
                            "{result:?}"
                        );
                        let replaced =
                            remove || (preserve_links && destination_links > 1 && !attributes_only);
                        let retained_bytes = if replaced || attributes_only {
                            b"OLD".as_slice()
                        } else {
                            b"PAYLOAD"
                        };
                        assert_eq!(
                            fs.read(old.ino, reader, 0, 20, &Default::default())
                                .unwrap(),
                            retained_bytes,
                            "{profile}, {flags}, source links={source_links}, destination links={destination_links}, umask={umask:03o}"
                        );
                        fs.release(old.ino, reader, &Default::default()).unwrap();
                        fs.forget(old.ino, 1).unwrap();
                        let target_mode = if mode {
                            0o664
                        } else if replaced {
                            0o664 & !umask
                        } else {
                            0o640
                        };
                        check(
                            fs.as_ref(),
                            "/target",
                            if attributes_only { b"OLD" } else { b"PAYLOAD" },
                            if replaced { 1 } else { destination_links },
                            target_mode,
                        );
                        if destination_links == 2 {
                            check(
                                fs.as_ref(),
                                "/target.alias",
                                retained_bytes,
                                if replaced { 1 } else { 2 },
                                if mode && !replaced { 0o664 } else { 0o640 },
                            );
                        }
                        let target =
                            stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
                        assert_eq!(
                            target.metadata.identity == old.stat.metadata.identity,
                            !replaced
                        );
                        check(fs.as_ref(), "/source", b"PAYLOAD", source_links, 0o664);
                        if source_links == 2 {
                            check(fs.as_ref(), "/source.alias", b"PAYLOAD", 2, 0o664);
                        }
                        assert_eq!(
                            shell
                                .exec("rm -f source source.alias target target.alias")
                                .unwrap()
                                .exit_code,
                            0
                        );
                    }
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn cp_preserve_links_keeps_outside_alias_in_either_operand_order() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for flags in ["-d", "--preserve=links"] {
            for operands in ["src/a src/b", "src/b src/a"] {
                let setup = shell.exec("mkdir src dst; printf PAYLOAD > src/a; chmod 644 src/a; ln src/a src/b; printf OLD > dst/a; chmod 600 dst/a; ln dst/a outside").unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let result = shell.exec(&format!("cp {flags} {operands} dst")).unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{profile} {flags} {operands}: {result:?}"
                );
                assert!(result.stdout.is_empty() && result.stderr.is_empty());
                assert!(!result.used_typescript_bridge);
                check(fs.as_ref(), "/outside", b"OLD", 1, 0o600);
                for path in ["/src/a", "/src/b", "/dst/a", "/dst/b"] {
                    check(fs.as_ref(), path, b"PAYLOAD", 2, 0o644);
                }
                let a = stat_fuse_path(fs.as_ref(), b"/dst/a", &Default::default()).unwrap();
                let b = stat_fuse_path(fs.as_ref(), b"/dst/b", &Default::default()).unwrap();
                assert_eq!(a.metadata.identity, b.metadata.identity);
                assert_eq!(shell.exec("rm -r src dst outside").unwrap().exit_code, 0);
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn cp_preserve_links_failed_publication_keeps_destination_links() {
    let memory = MemoryVfs::new();
    let fs = Arc::new(memory.fuse());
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
            .exec("printf PAYLOAD > source; printf OLD > target; ln target target.alias")
            .unwrap()
            .exit_code,
        0
    );
    let before = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
    memory.set_max_file_bytes(3);
    for flags in ["-d", "--preserve=links"] {
        let result = shell.exec(&format!("cp {flags} source target")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("EFBIG"), "{result:?}");
        for path in ["/target", "/target.alias"] {
            check(fs.as_ref(), path, b"OLD", 2, 0o644);
            let after = stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
            assert_eq!(after.metadata.identity, before.metadata.identity);
            assert_eq!(after.revision, before.revision);
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
