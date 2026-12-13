use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn formatted_seq_preserves_only_the_initial_negative_zero() {
    // Recorded GNU seq output; the test does not invoke a host reference tool.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for (args, expected) in [
        ("-f '%.1f' -0 0", "-0.0\n"),
        ("-f '%+.1f' -0 0", "-0.0\n"),
        ("-f '%.1e' -0 0", "-0.0e+00\n"),
        ("-f '%g' -0 0", "-0\n"),
        ("-f '%+08.1f' -0 1 1", "-00000.0\n+00001.0\n"),
        ("-f '% 6.1f' -0 1 1", "  -0.0\n   1.0\n"),
        ("-f '<%-6.1f>' -0 1 1", "<-0.0  >\n<1.0   >\n"),
        ("-f '%+010.1E' -0 1 1", "-000.0E+00\n+001.0E+00\n"),
        ("-f '%+#6.2G' -0 1 1", "  -0.0\n  +1.0\n"),
        ("-f '%.1f' -0 1 1", "-0.0\n1.0\n"),
        ("-f '%+.1f' -0 -1 -1", "-0.0\n-1.0\n"),
        ("-f '%+.1f' -1 1 1", "-1.0\n+0.0\n+1.0\n"),
        ("-f '%+.1f' 0 -0", "+0.0\n"),
        ("-f '%+.1f' -0.00 0", "-0.0\n"),
        ("-f '%+.1f' -0e2 0", "-0.0\n"),
        ("-f '%+.1f' 0 0", "+0.0\n"),
        ("-f '%.1e' 0 0", "0.0e+00\n"),
        ("-f '%g' 0 0", "0\n"),
        ("-0 0", "-0\n"),
        ("-w -0 0", "-0\n"),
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
fn negative_zero_seq_preserves_file_identity_modes_and_retained_readers() {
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
            let setup = shell
                .exec(&format!(
                    "mkdir /work && cd /work && umask {mask:03o} && printf old > value && ln value alias"
                ))
                .unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let original =
                stat_fuse_path(fs.as_ref(), b"/work/value", &Default::default()).unwrap();
            let mut reader = run_fuse_future(open_fuse_file(
                fs.as_ref(),
                b"/work/value",
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            let expected = b"-0.0\n+1.0\n";
            let result = shell
                .exec("seq -f '%+.1f' -0 1 1 > value && cp value stage && mv stage résultat")
                .unwrap();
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
            for path in [
                b"/work/value".as_slice(),
                b"/work/alias",
                "/work/résultat".as_bytes(),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    expected
                );
                let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                assert_eq!(stat.metadata.mode & 0o777, 0o666 & !mask);
                assert_eq!(
                    stat.metadata.nlink,
                    Some(if path == "/work/résultat".as_bytes() {
                        1
                    } else {
                        2
                    })
                );
                assert_eq!(
                    stat.metadata.identity == original.metadata.identity,
                    path != "/work/résultat".as_bytes()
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
            let cleanup = shell
                .exec("rm value alias résultat && cd / && rmdir /work")
                .unwrap();
            assert_eq!(
                (
                    cleanup.exit_code,
                    cleanup.stdout.as_str(),
                    cleanup.stderr.as_str()
                ),
                (0, "", "")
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
