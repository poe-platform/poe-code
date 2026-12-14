use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MemoryVfsLimits, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn tar_overwrite_preserves_existing_hard_links_and_metadata() {
    for profile in ["memory", "mount", "overlay"] {
        for flags in ["", "--overwrite", "--skip-old-files", "--keep-old-files"] {
            for payload in [b"NEW".as_slice(), b"\0\xffA\n", b""] {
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
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/a",
                    payload,
                    &Default::default(),
                ))
                .unwrap();
                let setup = shell.exec("chmod 644 a; touch -d @1700000000 a; tar --format=ustar -cf bundle.tar a; printf OLD > KEEP; chmod 600 KEEP; mkdir restored; ln KEEP restored/a").unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let original = stat_fuse_path(fs.as_ref(), b"/KEEP", &Default::default()).unwrap();
                let archive = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/bundle.tar",
                    &Default::default(),
                ))
                .unwrap();
                let result = shell
                    .exec(&format!("tar {flags} -xf bundle.tar -C restored"))
                    .unwrap();
                assert_eq!(
                    result.exit_code,
                    if flags == "--keep-old-files" { 2 } else { 0 },
                    "{profile} {flags}: {result:?}"
                );
                assert!(!result.used_typescript_bridge);
                for path in [b"/KEEP".as_slice(), b"/restored/a"] {
                    let updated =
                        flags == "--overwrite" || (flags.is_empty() && path == b"/restored/a");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        if updated { payload } else { b"OLD" },
                        "{profile} {flags} {path:?}"
                    );
                    let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                    assert_eq!(
                        stat.metadata.mode & 0o777,
                        if updated { 0o644 } else { 0o600 }
                    );
                    assert_eq!(
                        stat.metadata.nlink,
                        Some(if flags.is_empty() { 1 } else { 2 })
                    );
                    if flags.is_empty() && path == b"/restored/a" {
                        assert_ne!(stat.metadata.identity, original.metadata.identity);
                    } else {
                        assert_eq!(stat.metadata.identity, original.metadata.identity);
                    }
                    if updated {
                        assert_eq!(stat.metadata.mtime_ms, 1_700_000_000_000.);
                    }
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/bundle.tar",
                        &Default::default()
                    ))
                    .unwrap(),
                    archive
                );
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
                if profile != "memory" {
                    run_fuse_future(upper.destroy()).unwrap();
                }
                run_fuse_future(lower.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn tar_overwrite_refuses_input_archive_aliases_and_quota_failure_without_effects() {
    for refusal in ["archive", "quota"] {
        let fs = Arc::new(
            MemoryVfs::with_limits(MemoryVfsLimits {
                max_total_bytes: 30_000,
                ..Default::default()
            })
            .unwrap()
            .fuse(),
        );
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let payload = vec![b'X'; 4096];
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/a",
            &payload,
            &Default::default(),
        ))
        .unwrap();
        let setup = shell
            .exec("tar --format=ustar -cf bundle.tar a; rm a; mkdir restored")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let archive = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/bundle.tar",
            &Default::default(),
        ))
        .unwrap();
        let setup = shell
            .exec(if refusal == "archive" {
                "ln bundle.tar KEEP; ln KEEP restored/a"
            } else {
                "printf OLD > KEEP; chmod 600 KEEP; ln KEEP restored/a"
            })
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        if refusal == "quota" {
            let filler = vec![0; 30_000 - archive.len() - 3];
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/filler",
                &filler,
                &Default::default(),
            ))
            .unwrap();
        }
        let before = stat_fuse_path(fs.as_ref(), b"/KEEP", &Default::default()).unwrap();
        let result = shell
            .exec("tar --overwrite -xf bundle.tar -C restored")
            .unwrap();
        assert_eq!(result.exit_code, 2, "{refusal}: {result:?}");
        assert!(
            result.stderr.contains(if refusal == "archive" {
                "input archive"
            } else {
                "ENOSPC"
            }),
            "{result:?}"
        );
        for path in [b"/KEEP".as_slice(), b"/restored/a"] {
            assert_eq!(
                stat_fuse_path(fs.as_ref(), path, &Default::default())
                    .unwrap()
                    .revision,
                before.revision
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
                if refusal == "archive" {
                    archive.as_slice()
                } else {
                    b"OLD"
                }
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/bundle.tar",
                &Default::default()
            ))
            .unwrap(),
            archive
        );
        if refusal == "quota" {
            assert_eq!(
                shell
                    .exec("rm filler; tar --overwrite -xf bundle.tar -C restored")
                    .unwrap()
                    .exit_code,
                0
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/KEEP", &Default::default()))
                    .unwrap(),
                payload
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
