use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;

#[test]
fn shared_tree_removal_fixtures_refuse_before_removing_any_entry() {
    for row in include_str!("fixtures/fuse-tree.tsv").lines() {
        let columns: Vec<_> = row.split('\t').collect();
        let [mode, content, expected] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/tree",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        if *content != "empty" {
            run_fuse_future(async {
                let fixture_fs = storage.fuse();
                let fixture_path = "/tree/a";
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
                    b"first",
                    &Default::default(),
                )
                .await
            })
            .unwrap();
        }
        if *content == "locked-child" {
            run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/tree/z",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(async {
                let fixture_fs = storage.fuse();
                let fixture_path = "/tree/z/file";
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
                    b"last",
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            run_fuse_future(setattr_fuse_path(
                &storage.fuse(),
                b"/tree/z",
                &FuseAttributes {
                    mode: Some(0o500),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .map(|_| ())
            .unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &storage.fuse(),
            b"/tree",
            &FuseAttributes {
                mode: Some(mode.parse().unwrap()),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
        .unwrap();
        let before = storage.export_entries().unwrap();
        let fs = storage.fuse();
        let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
        let result = fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: Default::default(),
                expected: tree.stat.revision.unwrap(),
            },
        ));
        if *expected == "OK" {
            result.unwrap();
            assert!(
                stat_fuse_path(
                    &storage.fuse(),
                    b"/tree",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .map(|stat| stat.metadata)
                .is_err(),
                "{row}"
            );
            assert_eq!(
                fs.getattr(tree.ino, None, &Default::default())
                    .unwrap()
                    .metadata
                    .nlink,
                Some(0)
            );
        } else {
            assert!(
                result.unwrap_err().starts_with(&format!("{expected}:")),
                "{row}"
            );
            let after = storage.export_entries().unwrap();
            assert_eq!(format!("{before:?}"), format!("{after:?}"), "{row}");
        }
    }
}

#[test]
fn tree_removal_preserves_retained_files_and_outside_hardlinks_without_following_symlinks() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/tree/sub/file";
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
            b"retained",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/tree/sub/file",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/outside",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/outside/file";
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
            b"outside",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/outside",
        b"/tree/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let sub = fs.lookup(tree.ino, b"sub", &Default::default()).unwrap();
    let file = fs.lookup(sub.ino, b"file", &Default::default()).unwrap();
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
    let dh = fs.opendir(tree.ino, &Default::default()).unwrap();
    fuse_async::block_on(fs.remove_tree(
        fs.root(),
        b"tree",
        &FuseTreeRemoveOptions {
            mutation: Default::default(),
            expected: tree.stat.revision.unwrap(),
        },
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/outside/file",
            &Default::default()
        ))
        .unwrap(),
        b"outside"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/alias",
            &Default::default()
        ))
        .unwrap(),
        b"retained"
    );
    assert_eq!(
        fs.getattr(file.ino, Some(fh), &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(1)
    );
    assert_eq!(
        fs.getattr(sub.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert!(
        fs.readdir(tree.ino, dh, 0, 10, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/tree/sub/file";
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
            b"replacement",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    fs.write(file.ino, fh, 0, b"original", &Default::default())
        .unwrap();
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
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/tree/sub/file",
            &Default::default()
        ))
        .unwrap(),
        b"replacement"
    );
}

#[test]
fn tree_removal_checks_revision_guard_type_and_cancellation_before_effects() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/tree",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let tree = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
    let stale = FuseTreeRemoveOptions {
        mutation: Default::default(),
        expected: tree.stat.revision.unwrap(),
    };
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/tree/file";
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
            b"data",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert!(
        fuse_async::block_on(fs.remove_tree(fs.root(), b"tree", &stale))
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    let current = fs.getattr(tree.ino, None, &Default::default()).unwrap();
    let cancellation = safe_bash_rust::CancellationToken::new();
    cancellation.cancel();
    assert!(
        fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: FuseMutationOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancellation),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                expected: current.revision.clone().unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let file = fs.lookup(tree.ino, b"file", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.remove_tree(
            tree.ino,
            b"file",
            &FuseTreeRemoveOptions {
                mutation: Default::default(),
                expected: file.stat.revision.unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/tree/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
    let absent = FuseEntryBinding {
        parent: fs.root(),
        name: b"tree".to_vec(),
        expected: None,
    };
    assert!(
        fuse_async::block_on(fs.remove_tree(
            fs.root(),
            b"tree",
            &FuseTreeRemoveOptions {
                mutation: FuseMutationOptions {
                    entries: &[absent],
                    ..Default::default()
                },
                expected: current.revision.unwrap(),
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/tree/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
}
