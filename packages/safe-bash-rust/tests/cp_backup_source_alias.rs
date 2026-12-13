use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{
    read_fuse_file, run_fuse_future, stat_fuse_path, write_fuse_file,
};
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

fn check(fs: &dyn FuseFileSystem, path: &[u8], bytes: &[u8], nlink: usize) {
    assert_eq!(
        run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap(),
        bytes
    );
    let stat = stat_fuse_path(fs, path, &Default::default()).unwrap();
    assert_eq!(stat.metadata.nlink, Some(nlink));
    assert_eq!(stat.metadata.mode & 0o170000, 0o100000);
}

#[test]
fn cp_backup_replaces_a_distinct_source_hardlink() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = shell(fs.clone());
        for flags in ["--backup=simple", "--backup=existing"] {
            for payload in [b"PAYLOAD".as_slice(), b"A\0B\n", b""] {
                for _ in 0..3 {
                    run_fuse_future(write_fuse_file(
                        fs.as_ref(),
                        b"/a",
                        payload,
                        &Default::default(),
                    ))
                    .unwrap();
                    let setup = shell.exec("printf OLD > b; ln a b~").unwrap();
                    assert_eq!(setup.exit_code, 0, "{setup:?}");
                    let result = shell.exec(&format!("cp {flags} a b")).unwrap();
                    assert_eq!(result.exit_code, 0, "{profile} {flags}: {result:?}");
                    assert!(!result.used_typescript_bridge);
                    assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
                    check(fs.as_ref(), b"/a", payload, 1);
                    check(fs.as_ref(), b"/b", payload, 1);
                    check(fs.as_ref(), b"/b~", b"OLD", 1);
                    assert_eq!(shell.exec("rm a b b~").unwrap().exit_code, 0);
                    assert!(stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).is_err());
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn cp_backup_keeps_source_binding_and_destination_alias_guards() {
    for profile in ["memory", "mount", "overlay"] {
        let fs = filesystem(profile);
        let mut shell = shell(fs.clone());
        for (setup, command, error, links) in [
            (
                "ln a b~",
                "cp -b b~ b",
                "backup would destroy source",
                [2, 1, 2],
            ),
            (
                "ln a b~; ln -s / alias",
                "cp -b alias/b~ b",
                "backup would destroy source",
                [2, 1, 2],
            ),
            (
                "ln b b~",
                "cp -b a b",
                "backup aliases the destination",
                [1, 2, 2],
            ),
            ("ln a b~", "cp a b~", "same file", [2, 1, 2]),
            (
                "ln a b~; ln -s b~ alias",
                "cp -b alias b",
                "backup would destroy source",
                [2, 1, 2],
            ),
        ] {
            assert_eq!(
                shell
                    .exec(&format!("printf PAYLOAD > a; printf OLD > b; {setup}"))
                    .unwrap()
                    .exit_code,
                0
            );
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 1, "{profile}: {result:?}");
            assert!(result.stderr.contains(error), "{result:?}");
            check(fs.as_ref(), b"/a", b"PAYLOAD", links[0]);
            check(fs.as_ref(), b"/b", b"OLD", links[1]);
            check(
                fs.as_ref(),
                b"/b~",
                if links[0] == 2 { b"PAYLOAD" } else { b"OLD" },
                links[2],
            );
            assert_eq!(shell.exec("rm -f a b b~ alias").unwrap().exit_code, 0);
        }
        assert_eq!(
            shell
                .exec("printf PAYLOAD > a; printf OLD > b; ln a b~; cp --backup=numbered a b")
                .unwrap()
                .exit_code,
            0
        );
        check(fs.as_ref(), b"/a", b"PAYLOAD", 2);
        check(fs.as_ref(), b"/b", b"PAYLOAD", 1);
        check(fs.as_ref(), b"/b~", b"PAYLOAD", 2);
        check(fs.as_ref(), b"/b.~1~", b"OLD", 1);
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn cp_backup_quota_failure_leaves_source_hardlink_and_destination_intact() {
    let memory = MemoryVfs::new();
    let fs = Arc::new(memory.fuse());
    let mut shell = shell(fs.clone());
    assert_eq!(
        shell
            .exec("printf PAYLOAD > a; printf OLD > b; ln a b~")
            .unwrap()
            .exit_code,
        0
    );
    memory.set_max_file_bytes(3);
    let result = shell.exec("cp -b a b").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("EFBIG"), "{result:?}");
    check(fs.as_ref(), b"/a", b"PAYLOAD", 2);
    check(fs.as_ref(), b"/b", b"OLD", 1);
    check(fs.as_ref(), b"/b~", b"PAYLOAD", 2);
    memory.set_max_file_bytes(100);
    assert_eq!(shell.exec("cp -b a b").unwrap().exit_code, 0);
    check(fs.as_ref(), b"/a", b"PAYLOAD", 1);
    check(fs.as_ref(), b"/b", b"PAYLOAD", 1);
    check(fs.as_ref(), b"/b~", b"OLD", 1);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
