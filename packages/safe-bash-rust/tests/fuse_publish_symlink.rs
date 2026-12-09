#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, SafeBashFs};

#[test]
fn shared_symlink_publication_fixtures_compare_before_replacement() {
    for row in include_str!("fixtures/fuse-publish-symlink.tsv").lines() {
        let columns: Vec<_> = row.split('\t').collect();
        let [kind, expectation, outcome] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        match *kind {
            "file" => storage.write_file("/entry", b"original").unwrap(),
            "symlink" => storage.symlink("original", "/entry").unwrap(),
            "directory" => storage.mkdir_all("/entry").unwrap(),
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
            storage.write_file("/entry", b"foreign").unwrap();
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
    storage.mkdir_all("/parent").unwrap();
    storage.write_file("/parent/file", b"original").unwrap();
    storage.hard_link("/parent/file", "/alias").unwrap();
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
    storage.rename("/parent", "/moved", false).unwrap();
    storage.mkdir_all("/parent").unwrap();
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
    assert_eq!(storage.readlink("/moved/file").unwrap(), "missing");
    assert!(storage.lstat("/parent/file").is_err());
    assert_eq!(
        fs.read(file.ino, fh, 0, 20, &Default::default()).unwrap(),
        b"original"
    );
    assert_eq!(storage.read_file("/alias").unwrap(), b"original");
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
    storage.write_file("/entry", b"original").unwrap();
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
        assert_eq!(storage.read_file("/entry").unwrap(), b"original");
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
        assert_eq!(storage.read_file("/entry").unwrap(), b"original");
    }
}

#[test]
fn symlink_publication_guards_cancellation_and_quota_fail_before_replacement() {
    let storage = MemoryVfs::new();
    storage.write_file("/entry", b"original").unwrap();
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
    assert_eq!(storage.read_file("/entry").unwrap(), b"original");
    storage.set_max_entries(2);
    fuse_async::block_on(fs.publish_symlink(fs.root(), b"entry", b"target", &options)).unwrap();
    assert_eq!(storage.readlink("/entry").unwrap(), "target");
}
