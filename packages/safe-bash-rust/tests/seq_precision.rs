use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn formatted_seq_matches_maintained_long_double_precision() {
    // GNU coreutils 9.4, x86_64 Linux/glibc, LC_ALL=C, also recorded by
    // safe-bash-command-seq/src/format-precision.test.ts. No host oracle needed.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for (args, expected) in [
        (
            "-f '%.0f' 9007199254740993 9007199254740994",
            "9007199254740993\n9007199254740994\n",
        ),
        (
            "-f '%.0f' 9007199254740991 9007199254740992",
            "9007199254740991\n9007199254740992\n",
        ),
        (
            "-f '%.0f' 9007199254740993 9007199254740993",
            "9007199254740993\n",
        ),
        (
            "-f '%.0f' 9007199254740994 -1 9007199254740991",
            "9007199254740994\n9007199254740993\n9007199254740992\n9007199254740991\n",
        ),
        (
            "-f '%.0f' -9007199254740994 -9007199254740991",
            "-9007199254740994\n-9007199254740993\n-9007199254740992\n-9007199254740991\n",
        ),
        (
            "--format=%.16g 9007199254740993 9007199254740994",
            "9007199254740993\n9007199254740994\n",
        ),
        (
            "-f '%.18e' 9007199254740993 9007199254740994",
            "9.007199254740993000e+15\n9.007199254740994000e+15\n",
        ),
        ("-f '%.18f' 0.1 0.1", "0.100000000000000000\n"),
        (
            "-f '%.21f' 0.1 0.1 0.4",
            "0.100000000000000000001\n0.200000000000000000003\n0.300000000000000000011\n0.400000000000000000005\n",
        ),
        (
            "-f '%.21f' 0.1 0.1 0.7",
            "0.100000000000000000001\n0.200000000000000000003\n0.300000000000000000011\n0.400000000000000000005\n0.500000000000000000000\n0.600000000000000000022\n",
        ),
        (
            "-f '%.18f' 0 0.1 0.3",
            "0.000000000000000000\n0.100000000000000000\n0.200000000000000000\n0.300000000000000000\n",
        ),
        (
            "-f '<%+.2f>' -0.15 0.1 0.15",
            "<-0.15>\n<-0.05>\n<+0.05>\n<+0.15>\n",
        ),
        ("-f '%.0f' 0.5 1 3.5", "0\n2\n2\n4\n"),
        ("-f '%.0f' 9007199254740994 9007199254740993", ""),
        (
            "9007199254740993 9007199254740994",
            "9007199254740993\n9007199254740994\n",
        ),
    ] {
        let result = shell.exec(&format!("seq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
            failures.push(format!("{args}: {result:?}; expected {expected:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn formatted_seq_preserves_file_identity_modes_and_retained_readers() {
    use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
    use safe_bash_rust::vfs::fuse_runtime::{
        open_fuse_file, read_fuse_file, run_fuse_future, stat_fuse_path,
    };
    use safe_bash_rust::{FuseMount, MountFuse, OverlayFuse};

    for profile in ["memory", "mount", "overlay"] {
        for mask in [0o022, 0o077] {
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
            let baseline = shell.exec("ls -A /").unwrap().stdout;
            let setup = shell
                .exec(&format!(
                    "umask {mask:03o}; printf old > value; ln value alias"
                ))
                .unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let original = stat_fuse_path(fs.as_ref(), b"/value", &Default::default()).unwrap();
            let mut reader = run_fuse_future(open_fuse_file(
                fs.as_ref(),
                b"/value",
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            let expected = b"9007199254740993\n9007199254740994\n";
            let result = shell.exec("seq -f '%.0f' 9007199254740993 9007199254740994 > value; cp value stage; mv stage published").unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{profile}"
            );
            assert!(!result.used_typescript_bridge);
            for path in [b"/value".as_slice(), b"/alias", b"/published"] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    expected
                );
                let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                assert_eq!(stat.metadata.mode & 0o777, 0o666 & !mask);
                assert_eq!(
                    stat.metadata.nlink,
                    Some(if path == b"/published" { 1 } else { 2 })
                );
                assert_eq!(
                    stat.metadata.identity == original.metadata.identity,
                    path != b"/published"
                );
            }
            assert_eq!(
                fs.read(
                    reader.path.entry.ino,
                    reader.fh,
                    0,
                    1024,
                    &Default::default()
                )
                .unwrap(),
                expected
            );
            let cleanup = shell.exec("rm value alias published; ls -A /").unwrap();
            assert_eq!(
                (
                    cleanup.exit_code,
                    cleanup.stdout.as_str(),
                    cleanup.stderr.as_str()
                ),
                (0, baseline.as_str(), "")
            );
            assert_eq!(
                fs.read(
                    reader.path.entry.ino,
                    reader.fh,
                    0,
                    1024,
                    &Default::default()
                )
                .unwrap(),
                expected
            );
            reader.release(&Default::default()).unwrap();
            drop(reader);
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn shared_formatter_preserves_seq_precision_and_padding() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (format, expected) in [
        ("%.101f", format!("1.{}\n", "0".repeat(101))),
        ("%+06.1f", "+001.0\n".into()),
        ("<%-6.1f>", "<1.0   >\n".into()),
        ("%#.0f", "1.\n".into()),
    ] {
        let result = shell.exec(&format!("seq -f '{format}' 1 1")).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, expected, String::new())
        );
    }
}
