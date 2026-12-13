use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, MemoryVfsLimits};

#[test]
fn anonymous_files_never_get_names_and_own_independent_lookup_and_handle_lifetimes() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 3,
        max_entries: 2,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let before = fs
        .readdir(fs.root(), dh, 0, 20, &Default::default())
        .unwrap();
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    assert_eq!(file.entry.stat.metadata.nlink, Some(0));
    assert_eq!(file.creation, FuseCreation::Created);
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
    assert_eq!(
        fs.readdir(fs.root(), dh, 0, 20, &Default::default())
            .unwrap(),
        before
    );
    assert!(
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    assert!(
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    fs.forget(file.entry.ino, 1).unwrap();
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    assert!(
        fs.getattr(file.entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/replacement",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
}

#[test]
fn anonymous_linking_publishes_once_and_cannot_resurrect_after_unlink() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_entries: 2,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"private", &Default::default())
        .unwrap();
    storage.replace_entries(&[]).unwrap();
    let linked =
        fuse_async::block_on(fs.link(file.entry.ino, fs.root(), b"published", &Default::default()))
            .unwrap();
    assert_eq!(linked.ino, file.entry.ino);
    assert_eq!(linked.stat.metadata.nlink, Some(1));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/published",
            &Default::default()
        ))
        .unwrap(),
        b"private"
    );
    fuse_async::block_on(fs.unlink(fs.root(), b"published", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.link(file.entry.ino, fs.root(), b"resurrect", &Default::default()))
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert_eq!(
        fs.read(file.entry.ino, file.fh, 0, 20, &Default::default())
            .unwrap(),
        b"private"
    );
    fs.forget(file.entry.ino, 2).unwrap();
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
}

#[test]
fn anonymous_storage_charges_cross_sessions_and_destroy_reclaims_it() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_entries: 2,
        max_total_bytes: 4,
        ..Default::default()
    })
    .unwrap();
    let a = storage.fuse();
    let b = storage.fuse();
    let private =
        fuse_async::block_on(a.create_anonymous(a.root(), 0o600, &Default::default())).unwrap();
    a.write(
        private.entry.ino,
        private.fh,
        0,
        b"data",
        &Default::default(),
    )
    .unwrap();
    assert!(
        fuse_async::block_on(b.create_anonymous(b.root(), 0o600, &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        fuse_async::block_on(b.link(private.entry.ino, b.root(), b"foreign", &Default::default()))
            .unwrap_err()
            .starts_with("EBADF:")
    );
    block_on(a.destroy()).unwrap();
    let private =
        fuse_async::block_on(b.create_anonymous(b.root(), 0o600, &Default::default())).unwrap();
    b.write(
        private.entry.ino,
        private.fh,
        0,
        b"data",
        &Default::default(),
    )
    .unwrap();
}

#[test]
fn metadata_validation_is_atomic_and_resizing_uses_captured_access() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let writable = fuse_async::block_on(fs.open(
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
    let read_only = fuse_async::block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    for changes in [
        FuseAttributes {
            size: Some(1),
            mode: Some(0o10000),
            ..Default::default()
        },
        FuseAttributes {
            size: Some(1),
            uid: Some(0),
            ..Default::default()
        },
    ] {
        assert!(
            fuse_async::block_on(fs.setattr(
                file.ino,
                &changes,
                Some(writable),
                &Default::default()
            ))
            .is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/file",
                &Default::default()
            ))
            .unwrap(),
            b"abc"
        );
    }
    assert!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &FuseAttributes {
                size: Some(1),
                ..Default::default()
            },
            Some(read_only),
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.setattr(
        file.ino,
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &FuseAttributes {
                size: Some(1),
                ..Default::default()
            },
            None,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EACCES:")
    );
    fuse_async::block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
    let stat = fuse_async::block_on(fs.setattr(
        file.ino,
        &FuseAttributes {
            size: Some(2),
            atime_ns: Some(123_456_789),
            mtime_ns: Some(456_000_000),
            ..Default::default()
        },
        Some(writable),
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(stat.metadata.nlink, Some(0));
    assert_eq!(stat.metadata.size, 2);
    assert_eq!(stat.metadata.atime_ms, 123.456789);
    assert_eq!(stat.metadata.mtime_ms, 456.0);
    assert_eq!(stat.mtime_ns, Some(456_000_000));
    assert_eq!(
        fs.read(file.ino, writable, 0, 10, &Default::default())
            .unwrap(),
        b"ab"
    );
}

#[test]
fn metadata_on_symlink_aliases_and_detached_directories_uses_retained_inode() {
    let storage = MemoryVfs::new();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"target",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let link = fs.lookup(fs.root(), b"link", &Default::default()).unwrap();
    let alias =
        fuse_async::block_on(fs.link(link.ino, fs.root(), b"alias", &Default::default())).unwrap();
    let attrs = FuseAttributes {
        mode: Some(0o700),
        atime_ns: Some(123_000_000),
        mtime_ns: Some(456_000_000),
        ..Default::default()
    };
    fuse_async::block_on(fs.setattr(link.ino, &attrs, None, &Default::default())).unwrap();
    assert_eq!(
        stat_fuse_path(
            &storage.fuse(),
            b"/alias",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .unwrap()
        .atime_ms,
        123.0
    );
    fuse_async::block_on(fs.unlink(fs.root(), b"link", &Default::default())).unwrap();
    fuse_async::block_on(fs.unlink(fs.root(), b"alias", &Default::default())).unwrap();
    let stat = fs.getattr(alias.ino, None, &Default::default()).unwrap();
    assert_eq!(
        (
            stat.metadata.mode,
            stat.metadata.atime_ms,
            stat.metadata.mtime_ms
        ),
        (0o120700, 123.0, 456.0)
    );
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
    fuse_async::block_on(fs.setattr(dir.ino, &attrs, None, &Default::default())).unwrap();
    assert!(
        fs.readdir(dir.ino, dh, 0, 10, &Default::default())
            .unwrap()
            .eof
    );
    fuse_async::block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    let stat = fuse_async::block_on(fs.setattr(
        dir.ino,
        &FuseAttributes {
            mode: Some(0o500),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        (stat.metadata.mode, stat.metadata.nlink),
        (0o40500, Some(0))
    );
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o777,
        0o777
    );
}

#[test]
fn metadata_guards_and_flush_observe_retained_handles_without_reacquisition() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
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
    assert_eq!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &Default::default(),
            Some(fh),
            &Default::default()
        ))
        .unwrap(),
        file.stat
    );
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"foreign",
        &Default::default(),
    ))
    .unwrap();
    let options = FuseSetattrOptions {
        expected: file.stat.revision,
        ..Default::default()
    };
    assert!(
        fuse_async::block_on(fs.setattr(
            file.ino,
            &FuseAttributes {
                size: Some(1),
                ..Default::default()
            },
            Some(fh),
            &options
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    fuse_async::block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
    fs.forget(file.ino, 1).unwrap();
    fs.flush(file.ino, fh, &Default::default()).unwrap();
    fs.fsync(file.ino, fh, true, &Default::default()).unwrap();
    let cancel = safe_bash_rust::CancellationToken::new();
    cancel.cancel();
    assert!(
        fs.flush(
            file.ino,
            fh,
            &FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            }
        )
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    fs.release(file.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.fsync(file.ino, fh, false, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
}

#[test]
fn shared_metadata_fixtures_validate_before_mutation() {
    for row in include_str!("fixtures/fuse-metadata.tsv").lines().chain([
        "file\tatimeNs\t1796770000000000001\tOK",
        "file\tmtimeNs\t1700000000123456789\tOK",
        "directory\tatimeNs\t1700000000123456789\tOK",
        "directory\tmtimeNs\t-1700000000000000001\tOK",
        "symlink\tatimeNs\t-1700000000000000001\tOK",
        "symlink\tmtimeNs\t1700000000123456789\tOK",
    ]) {
        let columns: Vec<_> = row.split('\t').collect();
        let [kind, field, value, expected] = columns.as_slice() else {
            panic!("{row}")
        };
        let storage = MemoryVfs::new();
        match *kind {
            "file" => run_fuse_future(write_fuse_file(
                &storage.fuse(),
                b"/entry",
                b"abc",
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
            "symlink" => run_fuse_future(symlink_fuse_path(
                &storage.fuse(),
                b"target",
                b"/entry",
                &Default::default(),
            ))
            .unwrap(),
            _ => unreachable!(),
        }
        let fs = storage.fuse();
        let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
        let mut changes = FuseAttributes::default();
        match *field {
            "size" => changes.size = Some(value.parse().unwrap()),
            "mode" => changes.mode = Some(value.parse().unwrap()),
            "uid" => changes.uid = Some(value.parse().unwrap()),
            "atimeNs" => changes.atime_ns = Some(value.parse().unwrap()),
            "mtimeNs" => changes.mtime_ns = Some(value.parse().unwrap()),
            _ => unreachable!(),
        }
        if *expected != "OK" && *field != "size" {
            changes.size = Some(1);
        }
        let result =
            fuse_async::block_on(fs.setattr(entry.ino, &changes, None, &Default::default()));
        if *expected != "OK" {
            assert!(
                result.unwrap_err().starts_with(&format!("{expected}:")),
                "{row}"
            );
            assert_eq!(
                fs.getattr(entry.ino, None, &Default::default()).unwrap(),
                entry.stat,
                "{row}"
            );
            if *kind == "file" {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &storage.fuse(),
                        b"/entry",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"abc",
                    "{row}"
                );
            }
        } else {
            let stat = result.unwrap();
            match *field {
                "size" => assert_eq!(stat.metadata.size, value.parse::<u64>().unwrap(), "{row}"),
                "mode" => assert_eq!(
                    stat.metadata.mode & 0o7777,
                    value.parse::<u32>().unwrap(),
                    "{row}"
                ),
                "atimeNs" => assert_eq!(
                    stat.atime_ns.unwrap(),
                    value.parse::<i128>().unwrap(),
                    "{row}"
                ),
                "mtimeNs" => assert_eq!(
                    stat.mtime_ns.unwrap(),
                    value.parse::<i128>().unwrap(),
                    "{row}"
                ),
                _ => unreachable!(),
            }
        }
    }
}

#[test]
fn anonymous_and_existing_scratch_share_quota_through_snapshot_replacement() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_entries: 2,
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let scratch =
        run_fuse_future(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(
        scratch.entry.ino,
        scratch.fh,
        0,
        b"abc",
        &Default::default(),
    )
    .unwrap();
    assert!(
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    storage.replace_entries(&[]).unwrap();
    assert_eq!(
        fs.read(scratch.entry.ino, scratch.fh, 0, 10, &Default::default())
            .unwrap(),
        b"abc"
    );
    assert!(run_fuse_future(fs.create_anonymous(fs.root(), 0o600, &Default::default())).is_err());
    fs.release(scratch.entry.ino, scratch.fh, &Default::default())
        .unwrap();
    fs.forget(scratch.entry.ino, 1).unwrap();
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
}

#[test]
fn anonymous_admission_and_failed_link_leave_namespace_and_eligibility_unchanged() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_entries: 3,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/exists",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o10000, &Default::default()))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    let cancellation = safe_bash_rust::CancellationToken::new();
    cancellation.cancel();
    assert!(
        fuse_async::block_on(fs.create_anonymous(
            fs.root(),
            0o600,
            &FuseOptions {
                cancel: Some(&cancellation),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ECANCELED:")
    );
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"new", &Default::default())
        .unwrap();
    assert!(
        fuse_async::block_on(fs.link(file.entry.ino, fs.root(), b"exists", &Default::default()))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    assert_eq!(
        fs.getattr(file.entry.ino, None, &Default::default())
            .unwrap()
            .metadata
            .nlink,
        Some(0)
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/exists",
            &Default::default()
        ))
        .unwrap(),
        b"old"
    );
    let previous = fs
        .lookup(fs.root(), b"exists", &Default::default())
        .unwrap();
    let linked = fuse_async::block_on(fs.link(
        file.entry.ino,
        fs.root(),
        b"exists",
        &FuseLinkOptions {
            expected: FuseExpected::Revision(previous.stat.revision.unwrap()),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(linked.ino, file.entry.ino);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/exists",
            &Default::default()
        ))
        .unwrap(),
        b"new"
    );
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    fuse_async::block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(fs.create_anonymous(dir.ino, 0o600, &Default::default()))
            .unwrap_err()
            .starts_with("ENOENT:")
    );
}

#[test]
fn staged_symlink_times_survive_shared_status_storage() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let stage =
        run_fuse_future(fs.mkdir(fs.root(), b"stage", Some(0o700), &Default::default())).unwrap();
    let staged = run_fuse_future(fs.publish_symlink(
        stage.entry.ino,
        b"link",
        b"target",
        &FusePublicationOptions {
            mode: Some(0o700),
            atime_ns: Some(-1_700_000_000_000_000_001),
            mtime_ns: Some(1_700_000_000_123_456_789),
            ..Default::default()
        },
    ))
    .unwrap();
    let stat = &staged.stat;
    assert_eq!(
        (stat.metadata.mode, stat.atime_ns, stat.mtime_ns),
        (
            0o120700,
            Some(-1_700_000_000_000_000_001),
            Some(1_700_000_000_123_456_789)
        )
    );
    fs.forget(staged.ino, 1).unwrap();
    fs.forget(stage.entry.ino, 1).unwrap();
    let fs = storage.fuse();
    let dir = fs.lookup(fs.root(), b"stage", &Default::default()).unwrap();
    let link = fs.lookup(dir.ino, b"link", &Default::default()).unwrap();
    assert_eq!(
        (link.stat.atime_ns, link.stat.mtime_ns),
        (
            Some(-1_700_000_000_000_000_001),
            Some(1_700_000_000_123_456_789)
        )
    );
}

#[test]
fn exact_timestamps_survive_snapshots_unlink_and_retained_mutation() {
    for kind in ["file", "directory", "symlink"] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        match kind {
            "file" => run_fuse_future(write_fuse_file(
                &fs,
                b"/entry",
                b"data",
                &Default::default(),
            ))
            .unwrap(),
            "directory" => {
                run_fuse_future(mkdir_fuse_path(&fs, b"/entry", &Default::default())).unwrap();
            }
            _ => run_fuse_future(symlink_fuse_path(
                &fs,
                b"target",
                b"/entry",
                &Default::default(),
            ))
            .unwrap(),
        }
        let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
        let times = FuseAttributes {
            size: (kind == "file").then_some(2),
            atime_ns: Some(-1_700_000_000_000_000_001),
            mtime_ns: Some(1_700_000_000_123_456_789),
            ..Default::default()
        };
        fuse_async::block_on(fs.setattr(entry.ino, &times, None, &Default::default())).unwrap();
        let snapshot = if kind == "file" {
            Some(run_fuse_future(fs.open_snapshot(entry.ino, &Default::default())).unwrap())
        } else {
            None
        };
        let other = storage.fuse();
        let observed = other
            .lookup(other.root(), b"entry", &Default::default())
            .unwrap();
        assert_eq!(
            (observed.stat.atime_ns, observed.stat.mtime_ns),
            (times.atime_ns, times.mtime_ns)
        );
        other.forget(observed.ino, 1).unwrap();
        if kind == "directory" {
            run_fuse_future(fs.rmdir(fs.root(), b"entry", &Default::default())).unwrap();
        } else {
            run_fuse_future(fs.unlink(fs.root(), b"entry", &Default::default())).unwrap();
        }
        let retained = fs.getattr(entry.ino, None, &Default::default()).unwrap();
        assert_eq!(
            (retained.atime_ns, retained.mtime_ns),
            (times.atime_ns, times.mtime_ns)
        );
        let updated = FuseAttributes {
            atime_ns: Some(1),
            mtime_ns: Some(-1),
            ..Default::default()
        };
        fuse_async::block_on(fs.setattr(entry.ino, &updated, None, &Default::default())).unwrap();
        let retained = fs.getattr(entry.ino, None, &Default::default()).unwrap();
        assert_eq!((retained.atime_ns, retained.mtime_ns), (Some(1), Some(-1)));
        if let Some(snapshot) = snapshot {
            let frozen = fs
                .getattr(entry.ino, Some(snapshot), &Default::default())
                .unwrap();
            assert_eq!(
                (frozen.atime_ns, frozen.mtime_ns),
                (times.atime_ns, times.mtime_ns)
            );
            fs.release(entry.ino, snapshot, &Default::default())
                .unwrap();
        }
        fs.forget(entry.ino, 1).unwrap();
    }
}
