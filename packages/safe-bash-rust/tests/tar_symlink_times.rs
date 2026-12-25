use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn extraction_restores_symlink_times_without_following_the_target() {
    // GNU tar 1.35's recorded archive has symlink mtime 1. The compact PAX
    // fixture was encoded with Python TarInfo.tobuf using exact decimal strings.
    let long_target = format!("{}/{}", "d".repeat(80), "n".repeat(40));
    for (archive, name, target, mtime, atime) in [
        (
            include_bytes!("fixtures/tar-gnu-create.tar").as_slice(),
            "symlink",
            long_target.as_str(),
            1_000_000_000,
            None,
        ),
        (
            include_bytes!("fixtures/tar-symlink-times.tar").as_slice(),
            "sym",
            "target",
            1_704_164_645_123_456_789,
            Some(1_704_164_600_987_654_321),
        ),
    ] {
        for touch in [false, true] {
            for target_exists in [false, true] {
                let fs = MemoryVfs::new();
                let fuse = fs.fuse();
                run_fuse_future(write_fuse_file(
                    &fuse,
                    b"/a.tar",
                    archive,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let setup = shell
                    .exec(&format!(
                        "mkdir -p {}; {}",
                        "d".repeat(80),
                        if target_exists {
                            format!(
                                "printf keep > {target}; chmod 640 {target}; touch -d @42 {target}"
                            )
                        } else {
                            "true".into()
                        }
                    ))
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
                let target_path = format!("/{target}");
                let before =
                    stat_fuse_path(&fuse, target_path.as_bytes(), &Default::default()).ok();
                let start = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_millis() as f64;
                let result = shell
                    .exec(&format!(
                        "tar -x{}f a.tar {name}",
                        if touch { "m" } else { "" }
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let path = format!("/{name}");
                let link = stat_fuse_path(
                    &fuse,
                    path.as_bytes(),
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    },
                )
                .unwrap();
                if touch {
                    assert!(link.metadata.mtime_ms >= start);
                    assert_ne!(link.mtime_ns, Some(mtime));
                    assert_ne!(link.atime_ns, atime);
                } else {
                    assert_eq!(
                        link.mtime_ns,
                        Some(mtime),
                        "{name}, target exists: {target_exists}"
                    );
                    if let Some(atime) = atime {
                        assert_eq!(link.atime_ns, Some(atime));
                    }
                }
                let readlink = shell.exec(&format!("readlink {name}")).unwrap();
                assert_eq!(readlink.exit_code, 0, "{}", readlink.stderr);
                assert_eq!(readlink.stdout, format!("{target}\n"));
                assert!(!readlink.used_typescript_bridge);
                let after = stat_fuse_path(&fuse, target_path.as_bytes(), &Default::default()).ok();
                match (before, after) {
                    (Some(before), Some(after)) => {
                        assert_eq!(after.mtime_ns, before.mtime_ns);
                        assert_eq!(after.atime_ns, before.atime_ns);
                        assert_eq!(after.metadata.mode, before.metadata.mode);
                        assert_eq!(after.metadata.identity, before.metadata.identity);
                        assert_eq!(
                            run_fuse_future(read_fuse_file(
                                &fuse,
                                target_path.as_bytes(),
                                &Default::default()
                            ))
                            .unwrap(),
                            b"keep"
                        );
                    }
                    (None, None) => {}
                    _ => panic!("extraction changed whether the symlink target exists"),
                }
            }
        }
    }
}

#[test]
fn symlink_timestamp_restoration_keeps_extraction_safety_checks() {
    for setup in [
        "mkdir real restored; ln -s ../real restored/parent",
        "mkdir -p restored/parent; ln -s ../../outside restored/parent/target",
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.tar",
            include_bytes!("fixtures/tar-symlink-times.tar"),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
        let result = shell
            .exec("tar -xf a.tar -C restored --transform='s|sym|parent/sym|'")
            .unwrap();
        assert_eq!(result.exit_code, 2, "{setup}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(
            stat_fuse_path(
                &fs.fuse(),
                b"/restored/parent/sym",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .is_err()
        );
    }
}
