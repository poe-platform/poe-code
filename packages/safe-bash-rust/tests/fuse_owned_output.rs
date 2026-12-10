use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, MemoryVfsLimits};

#[test]
fn owned_output_tracks_each_write_append_and_metadata_revision() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let file = fuse_async::block_on(fs.create(
        fs.root(),
        b"owned",
        &FuseCreateOptions {
            own_cleanup: true,
            access: FuseAccess::ReadWrite,
            ..Default::default()
        },
    ))
    .unwrap();
    let cleanup = file.cleanup.unwrap();
    fs.check_tree_cleanup(&cleanup, file.entry.ino, &Default::default())
        .unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
    fs.append(file.entry.ino, file.fh, b"d", &Default::default())
        .unwrap();
    fuse_async::block_on(fs.setattr(
        file.entry.ino,
        &FuseAttributes {
            size: Some(3),
            mode: Some(0o400),
            ..Default::default()
        },
        Some(file.fh),
        &Default::default(),
    ))
    .unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"z", &Default::default())
        .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/owned",
            &Default::default()
        ))
        .unwrap(),
        b"zbc"
    );
    fuse_async::block_on(cleanup.remove(&Default::default())).unwrap();
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/owned",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        fs.read(file.entry.ino, file.fh, 0, 10, &Default::default())
            .unwrap(),
        b"zbc"
    );
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
}

#[test]
fn owned_output_refuses_external_writes_and_replaced_bindings_without_effects() {
    for replacement in [false, true] {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let file = fuse_async::block_on(fs.create(
            fs.root(),
            b"owned",
            &FuseCreateOptions {
                own_cleanup: true,
                access: FuseAccess::ReadWrite,
                ..Default::default()
            },
        ))
        .unwrap();
        fs.write(file.entry.ino, file.fh, 0, b"original", &Default::default())
            .unwrap();
        if replacement {
            run_fuse_future(rename_fuse_path(
                &storage.fuse(),
                b"/owned",
                b"/moved",
                false,
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/owned",
            b"foreign",
            &Default::default(),
        ))
        .unwrap();
        assert!(
            fs.write(file.entry.ino, file.fh, 0, b"bad", &Default::default())
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert!(
            fs.append(file.entry.ino, file.fh, b"bad", &Default::default())
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert!(
            fs.write(file.entry.ino, file.fh, 0, b"", &Default::default())
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert!(
            fuse_async::block_on(fs.setattr(
                file.entry.ino,
                &Default::default(),
                Some(file.fh),
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("EAGAIN:")
        );
        assert!(
            fuse_async::block_on(fs.setattr(
                file.entry.ino,
                &FuseAttributes {
                    size: Some(1),
                    ..Default::default()
                },
                Some(file.fh),
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("EAGAIN:")
        );
        assert!(
            fuse_async::block_on(file.cleanup.unwrap().remove(&Default::default()))
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &storage.fuse(),
                b"/owned",
                &Default::default()
            ))
            .unwrap(),
            b"foreign"
        );
        if replacement {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &storage.fuse(),
                    b"/moved",
                    &Default::default()
                ))
                .unwrap(),
                b"original"
            );
        }
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn cleanup_pin_keeps_unlinked_output_bytes_charged_until_retirement() {
    let storage = MemoryVfs::with_limits(MemoryVfsLimits {
        max_total_bytes: 3,
        ..Default::default()
    })
    .unwrap();
    let fs = storage.fuse();
    let file = fuse_async::block_on(fs.create(
        fs.root(),
        b"owned",
        &FuseCreateOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"abc", &Default::default())
        .unwrap();
    fuse_async::block_on(fs.unlink(fs.root(), b"owned", &Default::default())).unwrap();
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
    assert!(
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/new",
            b"abc",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC")
    );
    fuse_async::block_on(file.cleanup.unwrap().close()).unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/new",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
}

#[test]
fn owned_output_close_keeps_content_and_destroy_removes_active_outputs() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let options = FuseCreateOptions {
        own_cleanup: true,
        ..Default::default()
    };
    let keep = fuse_async::block_on(fs.create(fs.root(), b"keep", &options)).unwrap();
    let remove = fuse_async::block_on(fs.create(fs.root(), b"remove", &options)).unwrap();
    fs.write(keep.entry.ino, keep.fh, 0, b"kept", &Default::default())
        .unwrap();
    fs.write(
        remove.entry.ino,
        remove.fh,
        0,
        b"temporary",
        &Default::default(),
    )
    .unwrap();
    fuse_async::block_on(keep.cleanup.unwrap().close()).unwrap();
    block_on(fs.destroy()).unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/keep",
            &Default::default()
        ))
        .unwrap(),
        b"kept"
    );
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/remove",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    fuse_async::block_on(remove.cleanup.unwrap().remove(&Default::default())).unwrap();
}
