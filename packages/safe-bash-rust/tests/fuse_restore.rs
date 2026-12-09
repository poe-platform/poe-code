#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::{MemoryVfs, SafeBashFs};

#[test]
fn mode_restoration_survives_creation_cancellation_and_preserves_directory_cookies() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let cancel = safe_bash_rust::CancellationToken::new();
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"dir",
        Some(0o700),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    storage.write_file("/dir/file", b"data").unwrap();
    let dh = fs
        .opendir(directory.entry.ino, &Default::default())
        .unwrap();
    cancel.cancel();
    let restore = directory.mode_restore.unwrap();
    fuse_async::block_on(restore.restore()).unwrap();
    fuse_async::block_on(restore.restore()).unwrap();
    assert_eq!(storage.stat("/dir").unwrap().mode & 0o7777, 0o500);
    assert_eq!(
        fs.readdir(directory.entry.ino, dh, 0, 10, &Default::default())
            .unwrap()
            .entries
            .len(),
        1
    );
}

#[test]
fn restoration_follows_its_inode_after_detachment_without_mutating_replacements() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"dir",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let dh = fs
        .opendir(directory.entry.ino, &Default::default())
        .unwrap();
    fs.forget(directory.entry.ino, 1).unwrap();
    fuse_async::block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    storage.mkdir_one("/dir", 0o777).unwrap();
    fuse_async::block_on(directory.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(
        fs.getattr(directory.entry.ino, None, &Default::default())
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o500
    );
    assert_eq!(storage.stat("/dir").unwrap().mode & 0o7777, 0o777);
    fs.releasedir(directory.entry.ino, dh).unwrap();
}

#[test]
fn restoration_revalidates_ancestor_bindings_and_preserves_foreign_mode_changes() {
    let storage = MemoryVfs::new();
    storage.mkdir_all("/parent").unwrap();
    let fs = storage.fuse();
    let parent = fs
        .lookup(fs.root(), b"parent", &Default::default())
        .unwrap();
    let ancestor = FuseAncestorBinding {
        parent: fs.root(),
        name: b"parent".to_vec(),
        ino: parent.ino,
    };
    let directory = fuse_async::block_on(fs.mkdir(
        parent.ino,
        b"dir",
        Some(0o700),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                ancestors: &[ancestor],
                ..Default::default()
            },
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    storage.rename("/parent", "/moved", false).unwrap();
    storage.mkdir_all("/parent").unwrap();
    let restore = directory.mode_restore.unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert_eq!(storage.stat("/moved/dir").unwrap().mode & 0o7777, 0o700);
    let directory = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"changed",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    storage.chmod("/changed", 0o600).unwrap();
    let restore = directory.mode_restore.unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    storage.chmod("/changed", 0o700).unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    block_on(fs.destroy()).unwrap();
    assert_eq!(storage.stat("/changed").unwrap().mode & 0o7777, 0o700);
}

#[test]
fn destruction_restores_outstanding_modes_before_cleanup_and_refuses_invalid_modes_atomically() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(fs.mkdir(
            fs.root(),
            b"invalid",
            Some(0o700),
            &FuseMkdirOptions {
                restore_mode: Some(0o10000),
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EINVAL:")
    );
    assert!(storage.lstat("/invalid").is_err());
    let kept = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"kept",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let owned = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"owned",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    storage.write_file("/owned/file", b"data").unwrap();
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
    fuse_async::block_on(kept.mode_restore.unwrap().restore()).unwrap();
    fuse_async::block_on(owned.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(storage.stat("/kept").unwrap().mode & 0o7777, 0o500);
    assert_eq!(storage.stat("/owned").unwrap().mode & 0o7777, 0o500);
    assert!(
        fuse_async::block_on(owned.cleanup.unwrap().remove(&Default::default()))
            .unwrap_err()
            .starts_with("EACCES:")
    );
}

#[test]
fn destruction_keeps_restoring_and_cleaning_after_a_foreign_mode_failure() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let changed = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"changed",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    let kept = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"kept",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o400),
            ..Default::default()
        },
    ))
    .unwrap();
    let owned = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"owned",
        Some(0o700),
        &FuseMkdirOptions {
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    storage.chmod("/changed", 0o600).unwrap();
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EAGAIN:"));
    assert!(
        fuse_async::block_on(changed.mode_restore.unwrap().restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fuse_async::block_on(kept.mode_restore.unwrap().restore()).unwrap();
    fuse_async::block_on(owned.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert_eq!(storage.stat("/changed").unwrap().mode & 0o7777, 0o600);
    assert_eq!(storage.stat("/kept").unwrap().mode & 0o7777, 0o400);
    assert!(storage.lstat("/owned").is_err());
}

#[test]
fn restoration_retains_virtual_device_ancestors_without_panicking() {
    use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_path;
    let storage = MemoryVfs::new();
    storage.mkdir_all("/dev/sub").unwrap();
    let fs = storage.fuse();
    let mut parent = resolve_fuse_path(&fs, b"/dev/sub", &Default::default()).unwrap();
    let created = fuse_async::block_on(fs.mkdir(
        parent.entry.ino,
        b"new",
        Some(0o700),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                ancestors: &parent.ancestors,
                ..Default::default()
            },
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    parent.forget().unwrap();
    fuse_async::block_on(created.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(storage.stat("/dev/sub/new").unwrap().mode & 0o7777, 0o500);
    storage.write_file("/still-usable", b"ok").unwrap();
    assert_eq!(storage.read_file("/still-usable").unwrap(), b"ok");
    block_on(fs.destroy()).unwrap();
}
