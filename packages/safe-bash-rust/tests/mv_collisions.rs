use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::{FuseAttributes, FuseFileSystem};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/teamA/report";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"alpha\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/teamB/report";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"beta\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/dest",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    (shell, fs)
}

#[test]
fn mv_rejects_colliding_operands_and_preserves_both_reports() {
    for options in ["", "-f", "-b", "-t dest"] {
        for existing in [false, true] {
            let (mut shell, fs) = fixture();
            if existing {
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = "/dest/report";
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        b"old\n",
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
            }
            let destination = if options == "-t dest" { "" } else { "dest" };
            let result = shell
                .exec(&format!(
                    "mv {options} teamA/report teamB/report {destination}"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code, 1,
                "{options}, existing={existing}: {result:?}"
            );
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                "mv: will not overwrite just-created 'dest/report' with 'teamB/report'\n"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/dest/report",
                    &Default::default()
                ))
                .unwrap(),
                b"alpha\n"
            );
            assert!(!stat_fuse_path(&fs.fuse(), b"/teamA/report", &Default::default()).is_ok());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/teamB/report",
                    &Default::default()
                ))
                .unwrap(),
                b"beta\n"
            );
            if existing && options == "-b" {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/dest/report~",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"old\n"
                );
            }
        }
    }
}

#[test]
fn mv_collision_continues_other_operands_and_resets_on_next_invocation() {
    let (mut shell, fs) = fixture();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/teamB/other";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"other\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell
        .exec("mv -v teamA/report teamB/report teamB/other dest")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stdout,
        "renamed 'teamA/report' -> 'dest/report'\nrenamed 'teamB/other' -> 'dest/other'\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/other",
            &Default::default()
        ))
        .unwrap(),
        b"other\n"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamB/other", &Default::default()).is_ok());
    let later = shell.exec("mv teamB/report dest").unwrap();
    assert_eq!(later.exit_code, 0, "{later:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/report",
            &Default::default()
        ))
        .unwrap(),
        b"beta\n"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamB/report", &Default::default()).is_ok());
}

#[test]
fn mv_numbered_backups_preserve_colliding_sources() {
    let (mut shell, fs) = fixture();
    let result = shell
        .exec("mv --backup=numbered teamA/report teamB/report dest")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/report",
            &Default::default()
        ))
        .unwrap(),
        b"beta\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/report.~1~",
            &Default::default()
        ))
        .unwrap(),
        b"alpha\n"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamA/report", &Default::default()).is_ok());
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamB/report", &Default::default()).is_ok());
}

#[test]
fn mv_failed_or_declined_move_does_not_reserve_destination() {
    for setup in ["rm teamA/report", "printf old > dest/report"] {
        let (mut shell, fs) = fixture();
        assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
        let result = shell
            .exec("printf 'n\ny\n' | mv -i teamA/report teamB/report dest")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(!result.stderr.contains("just-created"), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/dest/report",
                &Default::default()
            ))
            .unwrap(),
            b"beta\n"
        );
        assert!(!stat_fuse_path(&fs.fuse(), b"/teamB/report", &Default::default()).is_ok());
    }
}

#[test]
fn mv_interactive_confirmation_cannot_overwrite_a_just_created_file() {
    let (mut shell, fs) = fixture();
    let result = shell
        .exec("printf 'y\n' | mv -i teamA/report teamB/report dest")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stderr,
        "mv: overwrite 'dest/report'? mv: will not overwrite just-created 'dest/report' with 'teamB/report'\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/report",
            &Default::default()
        ))
        .unwrap(),
        b"alpha\n"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamA/report", &Default::default()).is_ok());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/teamB/report",
            &Default::default()
        ))
        .unwrap(),
        b"beta\n"
    );
}

#[test]
fn mv_no_clobber_and_update_keep_the_first_move() {
    for options in ["-n", "-u"] {
        let (mut shell, fs) = fixture();
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            b"/teamA/report",
            &FuseAttributes {
                mtime_ns: Some((2000) as i128 * 1_000_000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            b"/teamB/report",
            &FuseAttributes {
                mtime_ns: Some((1000) as i128 * 1_000_000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
        .unwrap();
        let result = shell
            .exec(&format!("mv {options} teamA/report teamB/report dest"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/dest/report",
                &Default::default()
            ))
            .unwrap(),
            b"alpha\n"
        );
        assert!(!stat_fuse_path(&fs.fuse(), b"/teamA/report", &Default::default()).is_ok());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/teamB/report",
                &Default::default()
            ))
            .unwrap(),
            b"beta\n"
        );
    }
}

#[test]
fn mv_still_replaces_empty_directories() {
    let (mut shell, fs) = fixture();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/teamA/folder",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/teamB/folder/file";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"kept",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("mv teamA/folder teamB/folder dest").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/folder/file",
            &Default::default()
        ))
        .unwrap(),
        b"kept"
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamA/folder", &Default::default()).is_ok());
    assert!(!stat_fuse_path(&fs.fuse(), b"/teamB/folder", &Default::default()).is_ok());
}

#[test]
fn mv_rejects_colliding_symlinks_without_following_them() {
    let (mut shell, fs) = fixture();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"report",
        b"/teamA/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"other",
        b"/teamB/link",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("mv teamA/link teamB/link dest").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stderr,
        "mv: will not overwrite just-created 'dest/link' with 'teamB/link'\n"
    );
    assert_eq!(
        {
            let fixture_fs = fs.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/dest/link",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "report"
    );
    assert!(
        stat_fuse_path(
            &fs.fuse(),
            b"/teamA/link",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        {
            let fixture_fs = fs.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/teamB/link",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "other"
    );
}

#[test]
fn mv_cross_device_collision_preserves_second_source() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let source = Arc::new(MemoryVfs::new());
    let destination = Arc::new(MemoryVfs::new());
    run_fuse_future(async {
        let fixture_fs = source.fuse();
        let fixture_path = "/teamA/report";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"alpha\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = source.fuse();
        let fixture_path = "/teamB/report";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"beta\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(source.fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/dest".into(),
            core: Arc::new(destination.fuse()),
            read_only: false,
        },
    ])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell.exec("mv teamA/report teamB/report dest").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &destination.fuse(),
            b"/report",
            &Default::default()
        ))
        .unwrap(),
        b"alpha\n"
    );
    assert!(!stat_fuse_path(&source.fuse(), b"/teamA/report", &Default::default()).is_ok());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &source.fuse(),
            b"/teamB/report",
            &Default::default()
        ))
        .unwrap(),
        b"beta\n"
    );
}
