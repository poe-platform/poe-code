use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use fuse_async::block_on;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;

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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/file";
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
    let dh = fs
        .opendir(directory.entry.ino, &Default::default())
        .unwrap();
    cancel.cancel();
    let restore = directory.mode_restore.unwrap();
    fuse_async::block_on(restore.restore()).unwrap();
    fuse_async::block_on(restore.restore()).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o500
    );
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
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            mode: Some(0o777),
            ..Default::default()
        },
    ))
    .unwrap();
    fuse_async::block_on(directory.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(
        fs.getattr(directory.entry.ino, None, &Default::default())
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o500
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o777
    );
    fs.releasedir(directory.entry.ino, dh).unwrap();
}

#[test]
fn restoration_revalidates_ancestor_bindings_and_preserves_foreign_mode_changes() {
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
    let restore = directory.mode_restore.unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/moved/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o700
    );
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
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/changed",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let restore = directory.mode_restore.unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/changed",
        &FuseAttributes {
            mode: Some(0o700),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    assert!(
        fuse_async::block_on(restore.restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    block_on(fs.destroy()).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/changed", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o700
    );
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
    assert!(
        stat_fuse_path(
            &storage.fuse(),
            b"/invalid",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            }
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/owned/file";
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
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
    fuse_async::block_on(kept.mode_restore.unwrap().restore()).unwrap();
    fuse_async::block_on(owned.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/kept", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o500
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/owned", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o500
    );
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
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/changed",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    assert!(block_on(fs.destroy()).unwrap_err().starts_with("EAGAIN:"));
    assert!(
        fuse_async::block_on(changed.mode_restore.unwrap().restore())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fuse_async::block_on(kept.mode_restore.unwrap().restore()).unwrap();
    fuse_async::block_on(owned.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/changed", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o600
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/kept", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o400
    );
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
}

#[test]
fn protected_device_namespace_refuses_directory_restoration_before_effects() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let mut parent = resolve_fuse_path(&fs, b"/dev", &Default::default()).unwrap();
    let entries = read_fuse_directory(&fs, b"/dev", &Default::default()).unwrap();
    assert!(
        block_on(fs.mkdir(
            parent.entry.ino,
            b"sub",
            Some(0o700),
            &FuseMkdirOptions {
                mutation: FuseMutationOptions {
                    ancestors: &parent.ancestors,
                    ..Default::default()
                },
                restore_mode: Some(0o500),
                own_cleanup: true,
                ..Default::default()
            },
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        run_fuse_future(mkdir_fuse_path(
            &fs,
            b"/dev/sub/new",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap_err()
        .starts_with("ENOTSUP:")
    );
    assert!(
        fs.lookup(parent.entry.ino, b"sub", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    parent.forget().unwrap();
    block_on(fs.destroy()).unwrap();
    let fs = storage.fuse();
    assert_eq!(
        stat_fuse_path(&fs, b"/dev", &Default::default())
            .unwrap()
            .metadata,
        parent.entry.stat.metadata
    );
    assert_eq!(
        read_fuse_directory(&fs, b"/dev", &Default::default()).unwrap(),
        entries
    );
    block_on(fs.destroy()).unwrap();
}

#[test]
fn restoration_retains_mutable_ancestors_after_lookup_release() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    let mut parent = resolve_fuse_path(&fs, b"/parent/sub", &Default::default()).unwrap();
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
    assert_eq!(created.entry.stat.metadata.mode & 0o7777, 0o700);
    parent.forget().unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    fuse_async::block_on(created.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/parent/sub/new", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o500
    );
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/still-usable",
        b"ok",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/still-usable",
            &Default::default()
        ))
        .unwrap(),
        b"ok"
    );
    block_on(fs.destroy()).unwrap();
}
