use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::{MemoryVfs, MemoryVfsLimits};

const READ: FuseOpenOptions = FuseOpenOptions {
    access: FuseAccess::Read,
    special: None,
    write_operation: None,
    synchronization: None,
};

fn limited(units: usize) -> MemoryVfs {
    MemoryVfs::with_limits(MemoryVfsLimits {
        max_metadata_units: units,
        ..Default::default()
    })
    .unwrap()
}

#[test]
fn root_requires_one_metadata_unit() {
    assert!(
        MemoryVfs::with_limits(MemoryVfsLimits {
            max_metadata_units: 0,
            ..Default::default()
        })
        .is_err()
    );
    let storage = limited(1);
    assert!(
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/a",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    assert!(!stat_fuse_path(&storage.fuse(), b"/a", &Default::default()).is_ok());
}

#[test]
fn names_and_retained_inodes_have_separate_metadata_lifetimes() {
    for kind in ["file", "directory", "symlink"] {
        let storage = limited(3);
        match kind {
            "file" => storage.replace_entries(&[safe_bash_rust::VfsFileEntry {
                path: "/a".into(),
                kind: safe_bash_rust::VfsEntryKind::File,
                data: b"".as_slice().into(),
                link_group: None,
                symlink_target: None,
                mode: 0o100644,
            }]),
            "directory" => run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/a",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            _ => run_fuse_future(symlink_fuse_path(
                &storage.fuse(),
                b"x",
                b"/a",
                &Default::default(),
            )),
        }
        .unwrap();
        let fs = storage.fuse();
        let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
        assert!(
            run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/b",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        if kind == "directory" {
            fuse_async::block_on(fs.rmdir(fs.root(), b"a", &Default::default())).unwrap();
        } else {
            fuse_async::block_on(fs.unlink(fs.root(), b"a", &Default::default())).unwrap();
        }
        assert!(
            run_fuse_future(mkdir_fuse_path(
                &storage.fuse(),
                b"/b",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        fs.forget(entry.ino, 1).unwrap();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/b",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
    }
}

#[test]
fn hardlinks_charge_only_a_name_and_rename_does_not_allocate_an_inode() {
    let storage = limited(4);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"hello".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/a",
        b"/b",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert!(
        run_fuse_future(link_fuse_path(
            &storage.fuse(),
            b"/a",
            b"/c",
            false,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/b",
        b"/c",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/c")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"hello"
    );
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/a",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/c",
        b"/b",
        false,
        &Default::default(),
    ))
    .unwrap();
}

#[test]
fn handle_quota_is_shared_across_sessions_and_refuses_truncation_before_effects() {
    let storage = limited(4);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"keep".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
    let fs = storage.fuse();
    let other = storage.fuse();
    let a = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    let b = other
        .lookup(other.root(), b"a", &Default::default())
        .unwrap();
    let handle = fuse_async::block_on(fs.open(a.ino, &READ, &Default::default())).unwrap();
    assert!(
        fuse_async::block_on(other.open(b.ino, &READ, &Default::default()))
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert!(
        fs.opendir(fs.root(), &Default::default())
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    let result = fuse_async::block_on(other.create(
        other.root(),
        b"a",
        &FuseCreateOptions {
            flag: FuseCreateFlag::Write,
            ..Default::default()
        },
    ));
    assert!(result.err().unwrap().starts_with("ENOSPC:"));
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/a")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"keep"
    );
    fs.release(a.ino, handle, &Default::default()).unwrap();
    let dir = other.opendir(other.root(), &Default::default()).unwrap();
    assert!(run_fuse_future(read_fuse_file_stream(&fs, b"/a", &Default::default())).is_err());
    other.releasedir(other.root(), dir).unwrap();
    let stream = run_fuse_future(read_fuse_file_stream(&fs, b"/a", &Default::default())).unwrap();
    assert!(fuse_async::block_on(fs.open(a.ino, &READ, &Default::default())).is_err());
    drop(stream);
    let handle = fuse_async::block_on(fs.open(a.ino, &READ, &Default::default())).unwrap();
    fs.release(a.ino, handle, &Default::default()).unwrap();
    fs.forget(a.ino, 1).unwrap();
    other.forget(b.ino, 1).unwrap();
}

#[test]
fn failed_creation_refunds_its_handle_reservation() {
    let storage = limited(3);
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(fs.create(fs.root(), b"a", &Default::default()))
            .err()
            .unwrap()
            .starts_with("ENOSPC:")
    );
    assert!(!stat_fuse_path(&storage.fuse(), b"/a", &Default::default()).is_ok());
    let file =
        fuse_async::block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
    assert!(fs.opendir(fs.root(), &Default::default()).is_err());
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    let dir = fs.opendir(fs.root(), &Default::default()).unwrap();
    fs.releasedir(fs.root(), dir).unwrap();
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"ok".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
}

#[path = "support/fuse_async.rs"]
mod fuse_async;
struct Source {
    chunk: Option<Vec<u8>>,
    pending: bool,
}
impl FuseByteSource for Source {
    fn poll_next(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
        if self.pending {
            std::task::Poll::Pending
        } else {
            std::task::Poll::Ready(self.chunk.take().map(Ok))
        }
    }
    fn poll_close(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), String>> {
        std::task::Poll::Ready(Ok(()))
    }
}

#[test]
fn publication_admits_metadata_before_replacement_and_refunds_abandoned_streams() {
    let storage = limited(4);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"old".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
    let fs = storage.fuse();
    let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    let options = FusePublicationOptions {
        expected: entry.stat.revision,
        ..Default::default()
    };
    let result = fuse_async::block_on(fs.publish(
        fs.root(),
        b"a",
        Box::new(Source {
            chunk: Some(b"new".to_vec()),
            pending: false,
        }),
        &options,
    ));
    assert!(result.err().unwrap().starts_with("ENOSPC:"));
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/a")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"old"
    );
    let options = FusePublicationOptions {
        preserve_identity: true,
        ..options
    };
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"a",
        Box::new(Source {
            chunk: Some(b"new".to_vec()),
            pending: false,
        }),
        &options,
    ))
    .unwrap();
    assert_eq!(published.entry.ino, entry.ino);
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/a")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"new"
    );
    let options = FusePublicationOptions {
        expected: published.entry.stat.revision,
        ..options
    };
    let mut future = fs.publish(
        fs.root(),
        b"a",
        Box::new(Source {
            chunk: None,
            pending: true,
        }),
        &options,
    );
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(future.as_mut().poll(&mut cx).is_pending());
    assert!(fuse_async::block_on(fs.open(entry.ino, &READ, &Default::default())).is_err());
    drop(future);
    let handle = fuse_async::block_on(fs.open(entry.ino, &READ, &Default::default())).unwrap();
    fs.release(entry.ino, handle, &Default::default()).unwrap();
    fs.forget(entry.ino, 2).unwrap();
}

#[test]
fn snapshot_replacement_admits_the_metadata_peak_without_discarding_current_entries() {
    let storage = limited(5);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"old".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
    let mut entries = storage.export_entries().unwrap();
    entries
        .iter_mut()
        .find(|entry| entry.path == "/a")
        .unwrap()
        .data = b"new".as_slice().into();
    let fs = storage.fuse();
    let held = run_fuse_future(read_fuse_file_stream(&fs, b"/a", &Default::default())).unwrap();
    assert!(
        storage
            .replace_entries(&entries)
            .unwrap_err()
            .starts_with("ENOSPC:")
    );
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/a")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"old"
    );
    drop(held);
    storage.replace_entries(&entries).unwrap();
    storage.replace_entries(&entries).unwrap();
    assert_eq!(
        storage
            .export_entries()
            .map(|entries| entries
                .into_iter()
                .find(|entry| entry.path == "/a")
                .unwrap()
                .data
                .to_vec())
            .unwrap(),
        b"new"
    );
}

#[test]
fn session_destruction_refunds_active_handles_in_the_shared_ledger() {
    let storage = limited(2);
    let fs = storage.fuse();
    let other = storage.fuse();
    let _handle = fs.opendir(fs.root(), &Default::default()).unwrap();
    assert!(other.opendir(other.root(), &Default::default()).is_err());
    fuse_async::block_on(fs.destroy()).unwrap();
    let handle = other.opendir(other.root(), &Default::default()).unwrap();
    other.releasedir(other.root(), handle).unwrap();
}

#[test]
fn stream_permissions_precede_quota() {
    let storage = limited(3);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"secret".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/a",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let fs = storage.fuse();
    let error = run_fuse_future(read_fuse_file_stream(&fs, b"/a", &Default::default()))
        .err()
        .unwrap();
    assert!(error.starts_with("EACCES:"), "{error}");
}

#[test]
fn device_streams_consume_units_and_refund_at_eof_or_drop() {
    assert!(
        run_fuse_future(read_fuse_file_stream(
            &limited(1).fuse(),
            b"/dev/zero",
            &Default::default()
        ))
        .is_err()
    );
    let storage = limited(3);
    let fs = storage.fuse();
    let zero = run_fuse_future(read_fuse_file_stream(
        &fs,
        b"/dev/zero",
        &Default::default(),
    ))
    .unwrap();
    let mut null = run_fuse_future(read_fuse_file_stream(
        &fs,
        b"/dev/null",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        run_fuse_future(read_fuse_file_stream(
            &fs,
            b"/dev/random",
            &Default::default()
        ))
        .is_err()
    );
    assert!(null.next().is_none());
    let random = run_fuse_future(read_fuse_file_stream(
        &fs,
        b"/dev/random",
        &Default::default(),
    ))
    .unwrap();
    drop(zero);
    drop(random);
    storage
        .replace_entries(&[safe_bash_rust::VfsFileEntry {
            path: "/a".into(),
            kind: safe_bash_rust::VfsEntryKind::File,
            data: b"ok".as_slice().into(),
            link_group: None,
            symlink_target: None,
            mode: 0o100644,
        }])
        .unwrap();
}
