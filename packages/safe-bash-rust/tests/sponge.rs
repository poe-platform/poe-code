use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sponge_uses_first_destination_and_ignores_later_operands() {
    for (args, expected) in [("a b", "NEW"), ("-a a b", "OLDNEW"), ("-- a b", "NEW")] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf OLD >a; printf KEEP >b").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

        let result = shell.exec(&format!("printf NEW | sponge {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
        for (path, bytes) in [(b"/a", expected.as_bytes()), (b"/b", b"KEEP".as_slice())] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, path, &Default::default())).unwrap(),
                bytes,
                "{args}/{path:?}"
            );
        }
    }
}

#[test]
fn sponge_treats_dash_operands_as_filenames() {
    for (args, expected) in [
        ("-", b"NEW".as_slice()),
        ("-a -", b"OLDNEW"),
        ("-- -", b"NEW"),
        ("-a -- -", b"OLDNEW"),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        run_fuse_future(write_fuse_file(&*fs, b"/-", b"OLD", &Default::default())).unwrap();
        let result = shell.exec(&format!("printf NEW | sponge {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "sponge {args}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/-", &Default::default())).unwrap(),
            expected,
            "sponge {args}"
        );
    }
}

#[test]
fn sponge_without_a_file_operand_writes_stdout() {
    for args in ["", "-a", "--", "-a --"] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        run_fuse_future(write_fuse_file(&*fs, b"/-", b"OLD", &Default::default())).unwrap();
        let result = shell.exec(&format!("printf NEW | sponge {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "NEW", ""),
            "sponge {args}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/-", &Default::default())).unwrap(),
            b"OLD",
            "sponge {args}"
        );
    }
}

#[test]
fn sponge_replaces_regular_files_and_preserves_symlink_writes() {
    for profile in ["memory", "mount", "overlay"] {
        for (operand, append) in [("/report", false), ("/report", true), ("/link", false)] {
            let storage = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: storage,
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => {
                    Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), storage).unwrap())
                }
                _ => storage,
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let setup = shell.exec("printf OLD > /report; chmod 640 /report; ln /report /alias; ln -s /report /link").unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let mut held = run_fuse_future(open_fuse_file(
                &*fs,
                b"/report",
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!(
                    "printf NEW | sponge {} {operand}",
                    if append { "-a" } else { "" }
                ))
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{profile}/{operand}/{append}"
            );
            assert!(!result.used_typescript_bridge);
            let payload = if append {
                b"OLDNEW".as_slice()
            } else {
                b"NEW".as_slice()
            };
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/report", &Default::default())).unwrap(),
                payload
            );
            let retained = if operand == "/link" { payload } else { b"OLD" };
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/alias", &Default::default())).unwrap(),
                retained,
                "{profile}/{operand}/{append}"
            );
            assert_eq!(
                fs.read(held.path.entry.ino, held.fh, 0, 100, &Default::default())
                    .unwrap(),
                retained
            );
            let stat = stat_fuse_path(&*fs, b"/report", &Default::default()).unwrap();
            assert_eq!(stat.metadata.mode & 0o7777, 0o640);
            assert_eq!(
                stat.metadata.nlink,
                Some(if operand == "/link" { 2 } else { 1 })
            );
            held.release(&Default::default()).unwrap();
            let listing = shell.exec("ls -A /").unwrap();
            assert_eq!(listing.stdout, "alias\ndev\nlink\nreport\n");
        }
    }
}
