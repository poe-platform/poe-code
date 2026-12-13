use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unexpand_nul_preserves_columns_bytes_and_file_identity() {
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
        let minimal = shell
            .exec("printf '\\000        X\\n' | LC_ALL=C unexpand -a")
            .unwrap();
        assert_eq!((minimal.exit_code, minimal.stderr.as_str()), (0, ""));
        assert_eq!(minimal.stdout.as_bytes(), b"\0\tX\n", "{profile}");
        assert!(!minimal.used_typescript_bridge);
        let initial = shell
            .exec("printf '        \\000        X\\n' | LC_ALL=C unexpand --first-only")
            .unwrap();
        assert_eq!((initial.exit_code, initial.stderr.as_str()), (0, ""));
        assert_eq!(initial.stdout.as_bytes(), b"\t\0        X\n", "{profile}");
        assert!(!initial.used_typescript_bridge);
        // Recorded GNU/BSD column widths; NUL is preserved and occupies no column.
        for (flags, stop) in [("-a", 8), ("-t 4", 4), ("-t 4,10,+4", 4)] {
            for (prefix, column) in [
                ("\0", 0),
                ("A\0", 1),
                ("\0\0", 0),
                ("A\0\x08", 0),
                ("\0\x08", 0),
                ("A", 1),
                ("\0\n", 0),
            ] {
                for initial in [false, true] {
                    let mut input = prefix.as_bytes().to_vec();
                    let mut expected = input.clone();
                    input.extend(vec![b' '; stop - column]);
                    input.extend_from_slice(b"X\n");
                    if initial && !prefix.ends_with('\n') {
                        expected.clone_from(&input);
                    } else {
                        expected.extend_from_slice(b"\tX\n");
                    }
                    for source in ["input", "< input"] {
                        let name = format!("{profile}/{flags}/{prefix:?}/{initial}/{source}");
                        run_fuse_future(write_fuse_file(
                            fs.as_ref(),
                            b"/input",
                            &input,
                            &Default::default(),
                        ))
                        .unwrap();
                        let setup = shell.exec("chmod 640 input; ln input input.alias; printf old > report; chmod 660 report; ln report alias").unwrap();
                        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""), "{name}");
                        let before =
                            stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
                        let result = shell.exec(&format!("exec 3< report; LC_ALL=C unexpand {flags} {} {source} > report; cat <&3 > reader; exec 3<&-", if initial { "--first-only" } else { "" })).unwrap();
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stdout.as_str(),
                                result.stderr.as_str()
                            ),
                            (0, "", ""),
                            "{name}"
                        );
                        assert!(!result.used_typescript_bridge, "{name}");
                        for (path, bytes, mode, links) in [
                            ("/input", &input, 0o640, 2),
                            ("/input.alias", &input, 0o640, 2),
                            ("/report", &expected, 0o660, 2),
                            ("/alias", &expected, 0o660, 2),
                            ("/reader", &expected, 0o644, 1),
                        ] {
                            let actual = run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                path.as_bytes(),
                                &Default::default(),
                            ))
                            .unwrap();
                            assert!(
                                actual == *bytes,
                                "{name}/{path}: output differs ({} vs {} bytes)",
                                actual.len(),
                                bytes.len()
                            );
                            let stat =
                                stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default())
                                    .unwrap();
                            assert_eq!(
                                (stat.metadata.mode & 0o777, stat.metadata.nlink),
                                (mode, Some(links)),
                                "{name}/{path}"
                            );
                            if path == "/report" || path == "/alias" {
                                assert_eq!(
                                    stat.metadata.identity, before.metadata.identity,
                                    "{name}/{path}"
                                );
                            }
                        }
                        let cleanup = shell
                            .exec("rm input input.alias report alias reader; find . -type f")
                            .unwrap();
                        assert_eq!(
                            (
                                cleanup.exit_code,
                                cleanup.stdout.as_str(),
                                cleanup.stderr.as_str()
                            ),
                            (0, "", ""),
                            "{name}"
                        );
                    }
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}

#[test]
fn unexpand_nul_preserves_columns_across_read_boundaries() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Put NUL, backspace, and pending blanks on either side of the 64 KiB read boundary.
    for padding in [65530, 65533, 65534, 65535, 65536] {
        for (flags, blanks, converted) in [
            ("-a", 16, b"\t\t".as_slice()),
            ("-t 4", 8, b"\t\t".as_slice()),
            ("-t 4,10,+4", 14, b"\t\t\t".as_slice()),
        ] {
            let mut input = vec![b'X'; padding];
            input.extend_from_slice(b"\nA\0\x08");
            let mut expected = input.clone();
            input.extend(vec![b' '; blanks]);
            expected.extend_from_slice(converted);
            // Flush pending blanks at EOF as well as before another NUL.
            input.extend_from_slice(b"\0        ");
            expected.extend_from_slice(b"\0");
            expected.extend_from_slice(if flags == "-a" { b"\t" } else { b"\t\t" });
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                &input,
                &Default::default(),
            ))
            .unwrap();
            for source in ["input", "< input"] {
                let result = shell
                    .exec(&format!("LC_ALL=C unexpand {flags} {source}"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                assert!(!result.used_typescript_bridge);
                assert!(
                    result.stdout.as_bytes() == expected,
                    "{padding}/{flags}/{source}: incorrect bytes at read boundary"
                );
            }
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
