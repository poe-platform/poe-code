use safe_bash_rust::vfs::fuse::{FuseAttributes, FuseFileSystem};
use safe_bash_rust::vfs::fuse_runtime::{
    read_fuse_file, run_fuse_future, setattr_fuse_path, stat_fuse_path,
};
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn touch_preserves_millisecond_timestamps_across_fuse_providers() {
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let lower = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory.clone(),
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => Arc::new(OverlayFuse::new(lower.clone(), memory.clone()).unwrap()),
            _ => memory.clone(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("printf OLD > output; chmod 640 output; ln output alias; touch reference")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
        let before = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
        for (date, expected) in [
            ("@1797138000.001", 1_797_138_000_001_000_000),
            ("@1797138000.002", 1_797_138_000_002_000_000),
            ("@1797138000.003", 1_797_138_000_003_000_000),
            ("@1797138000.000", 1_797_138_000_000_000_000),
            ("@1797138000.004", 1_797_138_000_004_000_000),
            ("@0.001", 1_000_000),
            ("@1797138000.0025", 1_797_138_000_002_500_000),
            ("@-0.0015", -1_500_000),
        ] {
            // The same provider accepts the exact value without going through touch.
            run_fuse_future(setattr_fuse_path(
                fs.as_ref(),
                b"/reference",
                &FuseAttributes {
                    atime_ns: Some(expected),
                    mtime_ns: Some(expected),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .unwrap();
            for flag in ["", "-a", "-m"] {
                run_fuse_future(setattr_fuse_path(
                    fs.as_ref(),
                    b"/output",
                    &FuseAttributes {
                        atime_ns: Some(123_000_000),
                        mtime_ns: Some(456_000_000),
                        ..Default::default()
                    },
                    &Default::default(),
                ))
                .unwrap();
                let command = format!("touch {flag} -d {date} output newfile");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{profile}: {command}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                for path in [b"/output".as_slice(), b"/alias", b"/newfile"] {
                    let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                    if flag != "-m" {
                        assert_eq!(stat.atime_ns, Some(expected));
                    }
                    if flag != "-a" {
                        assert_eq!(stat.mtime_ns, Some(expected));
                    }
                    if path != b"/newfile" {
                        if flag == "-m" {
                            assert_eq!(stat.atime_ns, Some(123_000_000));
                        }
                        if flag == "-a" {
                            assert_eq!(stat.mtime_ns, Some(456_000_000));
                        }
                        assert_eq!(stat.metadata.identity, before.metadata.identity);
                        assert_eq!(stat.metadata.nlink, Some(2));
                        assert_eq!(stat.metadata.mode, before.metadata.mode);
                    }
                }
                for path in [b"/output".as_slice(), b"/alias", b"/newfile"] {
                    let bytes =
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap();
                    assert_eq!(
                        bytes,
                        if path == b"/newfile" {
                            b"".as_slice()
                        } else {
                            b"OLD"
                        }
                    );
                }
                assert_eq!(shell.exec("rm newfile").unwrap().exit_code, 0);
            }
            let result = shell.exec("touch -r reference output").unwrap();
            assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
            let stat = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, Some(expected));
            assert_eq!(stat.mtime_ns, Some(expected));
            assert_eq!(
                shell
                    .exec(&format!("touch -c -d {date} absent"))
                    .unwrap()
                    .exit_code,
                0
            );
            assert!(stat_fuse_path(fs.as_ref(), b"/absent", &Default::default()).is_err());
        }
        for options in [
            "-t 197001010000.01",
            "-t197001010000.01",
            "-d 197001010000.01",
            "--date=1970-01-01T00:00:01",
        ] {
            let result = shell.exec(&format!("touch {options} output")).unwrap();
            assert_eq!(result.exit_code, 0, "{profile}: {options}: {result:?}");
            let stat = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, Some(1_000_000_000));
            assert_eq!(stat.mtime_ns, Some(1_000_000_000));
        }
        for _ in 0..32 {
            let start = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as i128
                * 1_000_000;
            let result = shell.exec("touch output").unwrap();
            let end = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as i128
                * 1_000_000;
            assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
            let stat = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, stat.mtime_ns);
            let timestamp = stat.mtime_ns.unwrap();
            assert!((start..=end).contains(&timestamp));
            assert_eq!(timestamp % 1_000_000, 0);
        }
        let before = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
        let result = shell.exec("touch -d @1797138000.001000001 output").unwrap();
        assert_eq!(result.exit_code, 1, "{profile}: {result:?}");
        assert!(
            result
                .stderr
                .contains("ENOTSUP: timestamp precision unavailable")
        );
        let error = run_fuse_future(setattr_fuse_path(
            fs.as_ref(),
            b"/output",
            &FuseAttributes {
                atime_ns: Some(1_797_138_000_001_000_001),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap_err();
        assert!(error.starts_with("ENOTSUP:"), "{profile}: {error}");
        let after = stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
        assert_eq!(after.atime_ns, before.atime_ns);
        assert_eq!(after.mtime_ns, before.mtime_ns);
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        run_fuse_future(memory.destroy()).unwrap();
        run_fuse_future(lower.destroy()).unwrap();
    }
}
