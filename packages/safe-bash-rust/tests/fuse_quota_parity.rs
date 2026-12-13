use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::{MemoryVfs, MemoryVfsLimits};
use std::task::{Context, Poll};
#[path = "support/fuse_async.rs"]
mod fuse_async;
struct Bytes(Option<Vec<u8>>);
impl FuseByteSource for Bytes {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        Poll::Ready(self.0.take().map(Ok))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(Ok(()))
    }
}
#[test]
fn logical_file_byte_limit_excludes_symlink_targets() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 0,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let created =
        fuse_async::block_on(fs.symlink(fs.root(), b"link", b"target", &Default::default()))
            .unwrap();
    let published = fuse_async::block_on(fs.publish_symlink(
        fs.root(),
        b"link",
        b"replacement",
        &FusePublicationOptions {
            expected: created.stat.revision,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        fs.readlink(published.ino, &Default::default()).unwrap(),
        b"replacement"
    );
    fs.forget(created.ino, 1).unwrap();
    fs.forget(published.ino, 1).unwrap();
}
#[test]
fn preserve_identity_updates_live_handle_at_full_logical_file_byte_capacity() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
    let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = fuse_async::block_on(fs.open(
        original.ino,
        &FuseOpenOptions {
            synchronization: None,
            access: FuseAccess::Read,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let chunk = fs.read(original.ino, fh, 0, 1, &Default::default()).unwrap();
    let result = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &FusePublicationOptions {
            expected: original.stat.revision,
            preserve_identity: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(result.entry.ino, original.ino);
    assert_eq!(chunk, b"o");
    assert_eq!(
        fs.read(original.ino, fh, 1, 2, &Default::default()).unwrap(),
        b"ew"
    );
    assert_eq!(
        fs.read(original.ino, fh, 0, 3, &Default::default())
            .unwrap(),
        b"new"
    );
    fs.release(original.ino, fh, &Default::default()).unwrap();
    fs.forget(original.ino, 2).unwrap();
    fuse_async::block_on(remove_fuse_path(&fs, b"/file", &Default::default())).unwrap();
    fuse_async::block_on(write_fuse_file(&fs, b"/reuse", b"all", &Default::default())).unwrap();
}

#[test]
fn preserve_identity_at_full_namespace_capacity() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_entries: 2, // root plus the named file; private input has no inode
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
    let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let result = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &FusePublicationOptions {
            expected: original.stat.revision,
            preserve_identity: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(result.entry.ino, original.ino);
    fs.forget(original.ino, 2).unwrap();
}

#[test]
fn retained_replaced_file_stays_charged_until_release() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
    let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FusePublicationOptions {
        expected: original.stat.revision,
        ..Default::default()
    };
    let error = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &options,
    ))
    .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"old"
    );
    fs.forget(original.ino, 1).unwrap();
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &options,
    ))
    .unwrap();
    assert_ne!(published.entry.ino, original.ino);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"new"
    );
    fs.forget(published.entry.ino, 1).unwrap();
}

#[test]
fn oversized_preserved_publication_is_atomic_and_releases_private_bytes() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
    let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FusePublicationOptions {
        expected: original.stat.revision,
        preserve_identity: true,
        ..Default::default()
    };
    let error = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"long".to_vec()))),
        &options,
    ))
    .unwrap_err();
    assert!(error.starts_with("ENOSPC:"), "{error}");
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"old"
    );
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new".to_vec()))),
        &options,
    ))
    .unwrap();
    assert_eq!(published.entry.ino, original.ino);
    fs.forget(original.ino, 2).unwrap();
}

#[test]
fn replacement_backup_keeps_retained_versions_charged() {
    for cap in [12, 13] {
        let storage = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: cap,
            ..Default::default()
        })
        .unwrap();
        let fs = storage.fuse();
        fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old", &Default::default())).unwrap();
        fuse_async::block_on(write_fuse_file(
            &fs,
            b"/backup",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let backup = fs
            .lookup(fs.root(), b"backup", &Default::default())
            .unwrap();
        let result = fuse_async::block_on(fs.publish(
            fs.root(),
            b"file",
            Box::new(Bytes(Some(b"new".to_vec()))),
            &FusePublicationOptions {
                expected: original.stat.revision,
                backup: Some(FusePublicationBackup { rename: false,
                    parent: fs.root(),
                    name: b"backup".to_vec(),
                    expected: backup.stat.revision,
                    mutation: Default::default(),
                }),
                ..Default::default()
            },
        ));
        if cap == 12 {
            assert!(result.unwrap_err().starts_with("ENOSPC:"));
            assert_eq!(
                fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
                b"old"
            );
            assert_eq!(
                fuse_async::block_on(read_fuse_file(&fs, b"/backup", &Default::default())).unwrap(),
                b"keep"
            );
        } else {
            fs.forget(result.unwrap().entry.ino, 1).unwrap();
            assert_eq!(
                fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
                b"new"
            );
            assert_eq!(
                fuse_async::block_on(read_fuse_file(&fs, b"/backup", &Default::default())).unwrap(),
                b"old"
            );
        }
        fs.forget(original.ino, 1).unwrap();
        fs.forget(backup.ino, 1).unwrap();
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn preserve_identity_keeps_open_snapshot_streams_unchanged() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 4,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(write_fuse_file(&fs, b"/file", b"old!", &Default::default())).unwrap();
    let mut stream = run_fuse_future(read_fuse_file_stream(
        &fs,
        b"/file",
        &FuseReadOptions {
            chunk_size: Some(2),
            ..Default::default()
        },
    ))
    .unwrap();
    let mut unread =
        run_fuse_future(read_fuse_file_stream(&fs, b"/file", &Default::default())).unwrap();
    let chunk = stream.next().unwrap().unwrap();
    let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        Box::new(Bytes(Some(b"new!".to_vec()))),
        &FusePublicationOptions {
            expected: original.stat.revision,
            preserve_identity: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(published.entry.ino, original.ino);
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"new!"
    );
    assert_eq!(chunk, b"ol");
    assert_eq!(stream.next().unwrap().unwrap(), b"d!");
    assert_eq!(unread.next().unwrap().unwrap(), b"old!");
    drop(unread);
    drop(stream);
    fs.forget(original.ino, 2).unwrap();
    fuse_async::block_on(remove_fuse_path(&fs, b"/file", &Default::default())).unwrap();
    fuse_async::block_on(write_fuse_file(
        &fs,
        b"/reuse",
        b"four",
        &Default::default(),
    ))
    .unwrap();
}
