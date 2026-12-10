use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;

#[test]
fn shared_symlink_publication_fixtures_compare_before_replacement() {
    for row in include_str!("fixtures/fuse-publish-symlink.tsv").lines() {
        let columns: Vec<_> = row.split('\t').collect();
        let [kind, expectation, outcome] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        match *kind {
            "file" => run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/entry",
                b"original",
                &Default::default(),
            ))
            .unwrap(),
            "symlink" => run_fuse_future(symlink_fuse_path(
                &storage.fuse(),
                b"original",
                b"/entry",
                &Default::default(),
            ))
            .unwrap(),
            "directory" => run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/entry",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .map(|_| ())
            .unwrap(),
            "absent" => (),
            _ => unreachable!(),
        }
        let fs = storage.fuse();
        let original = fs.lookup(fs.root(), b"entry", &Default::default()).ok();
        let expected = if *expectation == "absent" {
            None
        } else {
            original.as_ref().unwrap().stat.revision.clone()
        };
        if *expectation == "stale" {
            run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/entry",
                b"foreign",
                &Default::default(),
            ))
            .unwrap();
        }
        let before = storage.export_entries().unwrap();
        let result = fuse_async::block_on(fs.publish_symlink(
            fs.root(),
            b"entry",
            b"target",
            &FusePublicationOptions {
                expected,
                ..Default::default()
            },
        ));
        if *outcome == "OK" {
            let published = result.unwrap();
            assert_eq!(
                fs.readlink(published.ino, &Default::default()).unwrap(),
                b"target"
            );
            if let Some(original) = original {
                assert_ne!(original.ino, published.ino);
                assert_eq!(
                    fs.getattr(original.ino, None, &Default::default())
                        .unwrap()
                        .metadata
                        .nlink,
                    Some(0)
                );
            }
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{outcome}:")),
                "{row}"
            );
            assert_eq!(
                format!("{before:?}"),
                format!("{:?}", storage.export_entries().unwrap()),
                "{row}"
            );
        }
    }
}

#[test]
fn symlink_publication_preserves_old_handles_aliases_and_retained_parent_authority() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/parent/file";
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
            b"original",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/parent/file",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
    let fh = fuse_async::block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::ReadWrite,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/parent",
        b"/moved",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let published = fuse_async::block_on(fs.publish_symlink(
        parent.ino,
        b"file",
        b"missing",
        &FusePublicationOptions {
            expected: file.stat.revision,
            mode: Some(0o700),
            atime_ns: Some(-123_000_000),
            mtime_ns: Some(456_000_000),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        {
            let fixture_fs = storage.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/moved/file",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "missing"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/parent/file",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        fs.read(file.ino, fh, 0, 20, &Default::default()).unwrap(),
        b"original"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/alias",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
    assert_eq!(
        fs.getattr(file.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    assert_eq!(
        (
            published.stat.metadata.mode,
            published.stat.metadata.atime_ms,
            published.stat.metadata.mtime_ms
        ),
        (0o120700, -123.0, 456.0)
    );
}

#[test]
fn symlink_publication_validation_and_unsupported_options_have_no_effects() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/entry",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
    for options in [
        FusePublicationOptions {
            mode: Some(0o10000),
            ..Default::default()
        },
        FusePublicationOptions {
            atime_ns: Some(1_796_770_000_000_000_001),
            ..Default::default()
        },
        FusePublicationOptions {
            max_bytes: Some(2),
            ..Default::default()
        },
        FusePublicationOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ] {
        let options = FusePublicationOptions {
            expected: entry.stat.revision.clone(),
            ..options
        };
        assert!(
            fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &options))
                .is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/entry",
                &Default::default()
            ))
            .unwrap(),
            b"original"
        );
    }
    for target in [b"".as_slice(), b"invalid\0target", &[0xff]] {
        assert!(
            fuse_async::block_on(fs.publish_symlink(
                fs.root(),
                b"entry",
                target,
                &FusePublicationOptions {
                    expected: entry.stat.revision.clone(),
                    ..Default::default()
                }
            ))
            .is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/entry",
                &Default::default()
            ))
            .unwrap(),
            b"original"
        );
    }
}

#[test]
fn symlink_publication_guards_cancellation_and_quota_fail_before_replacement() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/entry",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
    let options = FusePublicationOptions {
        expected: entry.stat.revision.clone(),
        ..Default::default()
    };
    let cancelled = safe_bash_rust::CancellationToken::new();
    cancelled.cancel();
    let guarded = FusePublicationOptions {
        mutation: FuseMutationOptions {
            operation: FuseOptions {
                cancel: Some(&cancelled),
                ..Default::default()
            },
            ..Default::default()
        },
        expected: entry.stat.revision.clone(),
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &guarded))
            .unwrap_err()
            .starts_with("ECANCELED:")
    );
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"entry".to_vec(),
        expected: None,
    };
    let guarded = FusePublicationOptions {
        mutation: FuseMutationOptions {
            entries: &[absent],
            ..Default::default()
        },
        expected: entry.stat.revision.clone(),
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &guarded))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    storage.set_max_entries(1);
    assert!(
        fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &options))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/entry",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
    storage.set_max_entries(2);
    fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &options)).unwrap();
    assert_eq!(
        {
            let fixture_fs = storage.fuse();
            resolve_fuse_path(
                &fixture_fs,
                b"/entry",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .and_then(|path| fixture_fs.readlink(path.entry.ino, &Default::default()))
        }
        .and_then(|bytes| String::from_utf8(bytes).map_err(|error| error.to_string()))
        .unwrap(),
        "target"
    );
}
