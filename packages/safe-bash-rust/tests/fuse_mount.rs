use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use std::sync::Arc;
#[path = "support/fuse_async.rs"]
mod fuse_async;

fn mount(path: &str, core: Arc<dyn FuseFileSystem>, read_only: bool) -> FuseMount {
    FuseMount {
        path: path.into(),
        core,
        read_only,
    }
}
fn read_options() -> FuseOpenOptions {
    FuseOpenOptions {
        synchronization: None,
        access: FuseAccess::Read,
        write_operation: None,
        special: None,
    }
}

#[test]
fn fsyncdir_uses_the_retained_mount_handle_and_refuses_volatile_overlay_directories() {
    let options = Default::default();
    let root = MemoryVfs::new().fuse();
    let nested = MemoryVfs::new().fuse();
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(root), false),
        mount("/synthetic/nested", Arc::new(nested), false),
    ]).unwrap();
    let synthetic = fs.lookup(fs.root(), b"synthetic", &options).unwrap().ino;
    let nested = fs.lookup(synthetic, b"nested", &options).unwrap().ino;
    let dh = fs.opendir(nested, &options).unwrap();
    fs.fsyncdir(nested, dh, false, &options).unwrap();
    assert!(fs.fsyncdir(synthetic, dh, true, &options).unwrap_err().starts_with("EBADF:"));
    fs.releasedir(nested, dh).unwrap();
    assert!(fs.fsyncdir(nested, dh, false, &options).unwrap_err().starts_with("EBADF:"));
    let dh = fs.opendir(synthetic, &options).unwrap();
    assert!(fs.fsyncdir(synthetic, dh, false, &options).unwrap_err().starts_with("ENOTSUP:"));
    fs.releasedir(synthetic, dh).unwrap();
    fs.forget(nested, 1).unwrap();
    fs.forget(synthetic, 1).unwrap();

    let overlay = safe_bash_rust::vfs::overlay::OverlayFuse::new(
        Arc::new(MemoryVfs::new().fuse()), Arc::new(MemoryVfs::new().fuse()),
    ).unwrap();
    let dh = overlay.opendir(overlay.root(), &options).unwrap();
    assert!(overlay.fsyncdir(overlay.root(), dh, false, &options).unwrap_err().starts_with("ENOTSUP:"));
    overlay.releasedir(overlay.root(), dh).unwrap();
    assert!(overlay.fsyncdir(overlay.root(), dh, false, &options).unwrap_err().starts_with("EBADF:"));
}

#[test]
fn mounts_route_nested_and_synthetic_directories_and_borrow_backing_cores() {
    let root = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &root.fuse(),
        b"/root-file",
        b"root",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &root.fuse(),
        b"/mnt",
        b"shadowed",
        &Default::default(),
    ))
    .unwrap();
    let mounted = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &mounted.fuse(),
        b"/file",
        b"mounted",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &mounted.fuse(),
        b"/nested",
        b"shadowed",
        &Default::default(),
    ))
    .unwrap();
    let nested = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &nested.fuse(),
        b"/nested-file",
        b"deep",
        &Default::default(),
    ))
    .unwrap();
    let root_core = Arc::new(root.fuse());
    let mounted_core = Arc::new(mounted.fuse());
    let nested_core = Arc::new(nested.fuse());
    let fs = MountFuse::new(vec![
        mount("/", root_core.clone(), false),
        mount("/mnt", mounted_core.clone(), false),
        mount("/mnt/nested", nested_core.clone(), false),
        mount("/missing/deep", nested_core.clone(), false),
    ])
    .unwrap();
    for (path, expected) in [
        ("/root-file", b"root".as_slice()),
        ("/mnt/file", b"mounted".as_slice()),
        ("/mnt/nested/nested-file", b"deep".as_slice()),
        ("/missing/deep/nested-file", b"deep".as_slice()),
    ] {
        assert_eq!(
            fuse_async::block_on(read_fuse_file(&fs, path.as_bytes(), &Default::default()))
                .unwrap(),
            expected
        );
    }
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let mut offset = 0;
    let mut names = Vec::new();
    loop {
        let page = fs
            .readdir(fs.root(), dh, offset, 1, &Default::default())
            .unwrap();
        assert!(page.entries.len() <= 1);
        for entry in page.entries {
            offset = entry.cookie;
            names.push(entry.name);
        }
        if page.eof {
            break;
        }
    }
    names.sort();
    assert_eq!(
        names,
        [
            b"dev".to_vec(),
            b"missing".to_vec(),
            b"mnt".to_vec(),
            b"root-file".to_vec()
        ]
    );
    assert!(
        fs.readdir(fs.root(), dh, offset + 1, 1, &Default::default())
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    assert_eq!(
        fs.readdir(fs.root(), dh, 0, 0, &Default::default())
            .unwrap(),
        FuseDirectoryPage {
            entries: vec![],
            eof: false
        }
    );
    fs.releasedir(fs.root(), dh).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.getattr(fs.root(), None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert_eq!(
        fuse_async::block_on(read_fuse_file(
            root_core.as_ref(),
            b"/root-file",
            &Default::default()
        ))
        .unwrap(),
        b"root"
    );
    assert_eq!(
        fuse_async::block_on(read_fuse_file(
            mounted_core.as_ref(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"mounted"
    );
}

#[test]
fn mount_aliases_share_identity_but_separate_mounts_reject_foreign_handles() {
    let root = Arc::new(MemoryVfs::new().fuse());
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"value",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(link_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/alias",
        false,
        &Default::default(),
    ))
    .unwrap();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![
        mount("/", root, false),
        mount("/a", core.clone(), false),
        mount("/b", core, false),
    ])
    .unwrap();
    let mut a = resolve_fuse_path(&fs, b"/a/file", &Default::default()).unwrap();
    let mut alias = resolve_fuse_path(&fs, b"/a/alias", &Default::default()).unwrap();
    let mut b = resolve_fuse_path(&fs, b"/b/file", &Default::default()).unwrap();
    assert_eq!(a.entry.ino, alias.entry.ino);
    assert_ne!(a.entry.ino, b.entry.ino);
    let fh =
        fuse_async::block_on(fs.open(a.entry.ino, &read_options(), &Default::default())).unwrap();
    assert!(
        fs.read(b.entry.ino, fh, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(
        fs.release(b.entry.ino, fh, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    a.forget().unwrap();
    alias.forget().unwrap();
    b.forget().unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/alias",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        fs.read(a.entry.ino, fh, 0, 20, &Default::default())
            .unwrap(),
        b"value"
    );
    fs.release(a.entry.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.getattr(a.entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mounted_directory_retains_routing_after_ancestor_replacement() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/old";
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
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(MemoryVfs::new().fuse()), false),
        mount("/mnt", Arc::new(storage.fuse()), false),
    ])
    .unwrap();
    let mut entry = resolve_fuse_path(&fs, b"/mnt/dir", &Default::default()).unwrap();
    let ino = entry.entry.ino;
    let dh = fs.opendir(ino, &Default::default()).unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/dir/new";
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
            b"wrong",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    entry.forget().unwrap();
    let page = fs.readdir(ino, dh, 0, 2, &Default::default()).unwrap();
    assert_eq!(
        page.entries
            .iter()
            .map(|e| e.name.as_slice())
            .collect::<Vec<_>>(),
        [b"old".as_slice()]
    );
    let child = fs.lookup(ino, b"old", &Default::default()).unwrap();
    let fh =
        fuse_async::block_on(fs.open(child.ino, &read_options(), &Default::default())).unwrap();
    assert_eq!(
        fs.read(child.ino, fh, 0, 20, &Default::default()).unwrap(),
        b"retained"
    );
    fs.release(child.ino, fh, &Default::default()).unwrap();
    fs.forget(child.ino, 1).unwrap();
    fs.releasedir(ino, dh).unwrap();
    assert!(
        fs.getattr(ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mounted_symlinks_stay_in_their_domain_and_read_only_mounts_refuse_writes() {
    let root = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &root.fuse(),
        b"/file",
        b"outside",
        &Default::default(),
    ))
    .unwrap();
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"inside",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/file",
        b"/absolute",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"../file",
        b"/escape",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(root.fuse()), false),
        mount("/mnt", Arc::new(storage.fuse()), true),
    ])
    .unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/mnt/absolute", &Default::default())).unwrap(),
        b"inside"
    );
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/mnt/escape", &Default::default()))
            .unwrap_err()
            .starts_with("EACCES:")
    );
    let entry = resolve_fuse_path(&fs, b"/mnt/file", &Default::default()).unwrap();
    let write = FuseOpenOptions {
        synchronization: None,
        access: FuseAccess::Write,
        write_operation: Some(FuseWriteOperation::Write),
        special: None,
    };
    assert!(
        fuse_async::block_on(fs.open(entry.entry.ino, &write, &Default::default()))
            .unwrap_err()
            .starts_with("EROFS:")
    );
    let parent = resolve_fuse_path(&fs, b"/mnt", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.create(parent.entry.ino, b"new", &Default::default()))
            .unwrap_err()
            .starts_with("EROFS:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"inside"
    );
    drop(entry);
    drop(parent);
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mount_mutations_use_retained_parents_and_preserve_conditional_guards() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(MemoryVfs::new().fuse()), false),
        mount("/mnt", core.clone(), false),
    ])
    .unwrap();
    let parent = resolve_fuse_path(&fs, b"/mnt/dir", &Default::default()).unwrap();
    run_fuse_future(rename_fuse_path(
        &storage.fuse(),
        b"/dir",
        b"/moved",
        false,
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
    let file = fuse_async::block_on(fs.create(
        parent.entry.ino,
        b"file",
        &FuseCreateOptions {
            access: FuseAccess::ReadWrite,
            flag: FuseCreateFlag::WriteExclusive,
            write_operation: Some(FuseWriteOperation::Write),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        fs.write(file.entry.ino, file.fh, 0, b"old", &Default::default())
            .unwrap(),
        3
    );
    assert_eq!(
        fs.append(file.entry.ino, file.fh, b"!", &Default::default())
            .unwrap()
            .position,
        Some(4)
    );
    let before = fs
        .getattr(file.entry.ino, Some(file.fh), &Default::default())
        .unwrap();
    let alias = fuse_async::block_on(fs.link(
        file.entry.ino,
        parent.entry.ino,
        b"alias",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(alias.ino, file.entry.ino);
    fuse_async::block_on(fs.rename(
        parent.entry.ino,
        b"file",
        parent.entry.ino,
        b"renamed",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fuse_async::block_on(fs.unlink(
            parent.entry.ino,
            b"renamed",
            &FuseRemoveOptions {
                expected: before.revision,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    fuse_async::block_on(fs.unlink(parent.entry.ino, b"renamed", &Default::default())).unwrap();
    fuse_async::block_on(fs.unlink(parent.entry.ino, b"alias", &Default::default())).unwrap();
    assert_eq!(
        fs.read(file.entry.ino, file.fh, 0, 10, &Default::default())
            .unwrap(),
        b"old!"
    );
    assert!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/dir/file",
            &Default::default()
        ))
        .is_err()
    );
    fs.release(file.entry.ino, file.fh, &Default::default())
        .unwrap();
    fs.forget(file.entry.ino, 2).unwrap();
    drop(parent);
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
}

struct Source<'a> {
    fs: &'a MountFuse,
    parent: FuseInode,
    chunk: Option<Vec<u8>>,
    pending: bool,
    closed: Arc<std::sync::atomic::AtomicUsize>,
}
impl FuseByteSource for Source<'_> {
    fn poll_next(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
        self.fs
            .getattr(self.parent, None, &Default::default())
            .unwrap();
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
        self.closed
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        std::task::Poll::Ready(Ok(()))
    }
}

#[test]
fn mount_publication_preserves_identity_and_does_not_lock_out_producers() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::new(vec![mount("/", Arc::new(storage.fuse()), false)]).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let handle =
        fuse_async::block_on(fs.open(file.ino, &read_options(), &Default::default())).unwrap();
    let closed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let source = Box::new(Source {
        fs: &fs,
        parent: fs.root(),
        chunk: Some(b"new".to_vec()),
        pending: false,
        closed: closed.clone(),
    });
    let published = fuse_async::block_on(fs.publish(
        fs.root(),
        b"file",
        source,
        &FusePublicationOptions {
            expected: file.stat.revision,
            preserve_identity: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(published.entry.ino, file.ino);
    assert_eq!(
        fs.read(file.ino, handle, 0, 10, &Default::default())
            .unwrap(),
        b"new"
    );
    assert_eq!(closed.load(std::sync::atomic::Ordering::Relaxed), 1);
    fs.release(file.ino, handle, &Default::default()).unwrap();
    fs.forget(file.ino, 2).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mount_destruction_cancels_pending_publication_and_drains_its_owner() {
    use std::task::{Context, Poll, Waker};
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![mount("/", core.clone(), false)]).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let closed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let source = Box::new(Source {
        fs: &fs,
        parent: fs.root(),
        chunk: None,
        pending: true,
        closed: closed.clone(),
    });
    let options = FusePublicationOptions {
        expected: file.stat.revision,
        ..Default::default()
    };
    let mut publish = fs.publish(fs.root(), b"file", source, &options);
    let mut cx = Context::from_waker(Waker::noop());
    assert!(publish.as_mut().poll(&mut cx).is_pending());
    let mut destroy = fs.destroy();
    assert!(destroy.as_mut().poll(&mut cx).is_pending());
    assert!(
        matches!(publish.as_mut().poll(&mut cx), Poll::Ready(Err(reason)) if reason.starts_with("EBADF:"))
    );
    assert_eq!(closed.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert!(matches!(
        destroy.as_mut().poll(&mut cx),
        Poll::Ready(Ok(()))
    ));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"old"
    );
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
}

#[test]
fn nested_mount_boundaries_survive_parent_forget_and_clamp_absolute_links() {
    let data = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &data.fuse(),
        b"/file",
        b"inside",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &data.fuse(),
        b"/file",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let inner_root = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &inner_root.fuse(),
        b"/file",
        b"wrong",
        &Default::default(),
    ))
    .unwrap();
    let inner = Arc::new(
        MountFuse::new(vec![
            mount("/", Arc::new(inner_root.fuse()), false),
            mount("/nested", Arc::new(data.fuse()), false),
        ])
        .unwrap(),
    );
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(MemoryVfs::new().fuse()), false),
        mount("/outer", inner.clone(), false),
    ])
    .unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(
            &fs,
            b"/outer/nested/link",
            &Default::default()
        ))
        .unwrap(),
        b"inside"
    );
    let mut parent = resolve_fuse_path(&fs, b"/outer/nested", &Default::default()).unwrap();
    let file = fs
        .lookup(parent.entry.ino, b"file", &Default::default())
        .unwrap();
    let boundary = file.boundary.unwrap();
    assert_eq!(boundary, parent.entry.ino);
    parent.forget().unwrap();
    assert!(fs.getattr(boundary, None, &Default::default()).is_ok());
    fs.forget(file.ino, 1).unwrap();
    assert!(
        fs.getattr(boundary, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        inner
            .getattr(inner.root(), None, &Default::default())
            .is_ok()
    );
    fuse_async::block_on(inner.destroy()).unwrap();
}

#[test]
fn mount_destruction_restores_pending_directory_mode_without_destroying_core() {
    let storage = MemoryVfs::new();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![mount("/", core.clone(), false)]).unwrap();
    let created = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"dir",
        Some(0o700),
        &FuseMkdirOptions {
            restore_mode: Some(0o500),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o700
    );
    let restore = created.mode_restore.unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/dir", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o500
    );
    fuse_async::block_on(restore.restore()).unwrap();
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
}

#[test]
fn dropping_mount_releases_borrowed_references_and_unlinked_file_capacity() {
    let storage = MemoryVfs::new();
    storage.set_max_total_bytes(3);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"old",
        &Default::default(),
    ))
    .unwrap();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![mount("/", core.clone(), false)]).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let _handle =
        fuse_async::block_on(fs.open(file.ino, &read_options(), &Default::default())).unwrap();
    run_fuse_future(remove_fuse_path(
        &storage.fuse(),
        b"/file",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(
        run_fuse_future(write_fuse_file(
            &storage.fuse(),
            b"/replacement",
            b"new",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOSPC:")
    );
    drop(fs);
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/replacement",
        b"new",
        &Default::default(),
    ))
    .unwrap();
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
}

#[test]
fn mount_directory_cookies_replay_after_checkpoint_eviction_and_recheck_generation() {
    let storage = MemoryVfs::new();
    for index in 0..160 {
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = &format!("/f{index:03}");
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
                b"",
                &Default::default(),
            )
            .await
        })
        .unwrap();
    }
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(storage.fuse()), false),
        mount("/synthetic/deep", Arc::new(MemoryVfs::new().fuse()), false),
    ])
    .unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let mut names = Vec::new();
    let mut offset = 0;
    loop {
        let page = fs
            .readdir(fs.root(), dh, offset, 1, &Default::default())
            .unwrap();
        for entry in page.entries {
            offset = entry.cookie;
            names.push(entry.name);
        }
        if page.eof {
            break;
        }
    }
    assert_eq!(names.len(), 162);
    for offset in [1, 37, 100, 0, 159] {
        let page = fs
            .readdir(fs.root(), dh, offset, 1, &Default::default())
            .unwrap();
        assert_eq!(page.entries[0].name, names[offset as usize]);
    }
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/changed",
        b"",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fs.readdir(fs.root(), dh, 0, 0, &Default::default())
            .unwrap_err()
            .starts_with("EAGAIN:")
    );
    fs.releasedir(fs.root(), dh).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mount_routes_and_cross_mount_mutations_refuse_without_effects() {
    let root = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &root.fuse(),
        b"/file",
        b"root",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &root.fuse(),
        b"/mnt/file",
        b"/into-mount",
        &Default::default(),
    ))
    .unwrap();
    let data = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &data.fuse(),
        b"/file",
        b"mounted",
        &Default::default(),
    ))
    .unwrap();
    let fs = MountFuse::new(vec![
        mount("/", Arc::new(root.fuse()), false),
        mount("/mnt", Arc::new(data.fuse()), false),
    ])
    .unwrap();
    assert!(
        fuse_async::block_on(read_fuse_file(&fs, b"/into-mount", &Default::default()))
            .unwrap_err()
            .starts_with("EACCES:")
    );
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let mounted = fs.lookup(fs.root(), b"mnt", &Default::default()).unwrap();
    assert!(
        fuse_async::block_on(fs.unlink(fs.root(), b"mnt", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert!(
        fuse_async::block_on(fs.rename(
            fs.root(),
            b"file",
            mounted.ino,
            b"renamed",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EXDEV:")
    );
    assert!(
        fuse_async::block_on(fs.link(file.ino, mounted.ino, b"linked", &Default::default()))
            .unwrap_err()
            .starts_with("EXDEV:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&root.fuse(), b"/file", &Default::default())).unwrap(),
        b"root"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&data.fuse(), b"/file", &Default::default())).unwrap(),
        b"mounted"
    );
    assert!(
        stat_fuse_path(&data.fuse(), b"/renamed", &Default::default())
            .map(|stat| stat.metadata)
            .is_err()
    );
    assert!(
        stat_fuse_path(&data.fuse(), b"/linked", &Default::default())
            .map(|stat| stat.metadata)
            .is_err()
    );
    fs.forget(file.ino, 1).unwrap();
    fs.forget(mounted.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn mount_cleanup_lease_retains_backing_ownership_after_view_destruction() {
    let storage = MemoryVfs::new();
    let core = Arc::new(storage.fuse());
    let fs = MountFuse::new(vec![mount("/", core.clone(), false)]).unwrap();
    let file = fuse_async::block_on(fs.create(
        fs.root(),
        b"owned",
        &FuseCreateOptions {
            flag: FuseCreateFlag::WriteExclusive,
            own_cleanup: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let lease = file.cleanup.unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/owned", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
    fuse_async::block_on(lease.remove(&Default::default())).unwrap();
    assert!(
        stat_fuse_path(&storage.fuse(), b"/owned", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
    fuse_async::block_on(core.destroy()).unwrap();
}

#[test]
fn mount_destroy_closes_admission_before_polling_and_stays_closed_after_drop() {
    let core = Arc::new(MemoryVfs::new().fuse());
    let fs = MountFuse::new(vec![mount("/", core.clone(), false)]).unwrap();
    let root = fs.root();
    let directory = fs.opendir(root, &Default::default()).unwrap();
    let destruction = fs.destroy();
    assert!(
        fs.getattr(root, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(destruction);
    assert!(
        fs.opendir(root, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    assert!(
        fs.readdir(root, directory, 0, 1, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(core.getattr(core.root(), None, &Default::default()).is_ok());
}


#[test]
fn guarded_getattr_forwards_receipts_and_rejects_synthetic_directory_guards() {
    let backing = Arc::new(MemoryVfs::new().fuse());
    fuse_async::block_on(write_fuse_file(backing.as_ref(), b"/file", b"old", &Default::default())).unwrap();
    let root = Arc::new(MemoryVfs::new().fuse());
    let fs = MountFuse::new(vec![
        mount("/", root.clone(), false),
        mount("/synthetic/real", backing.clone(), false),
    ]).unwrap();
    let mut file = fuse_async::block_on(open_fuse_file(&fs, b"/synthetic/real/file", &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let guard = FuseGetattrOptions {
        expected: fs.getattr(file.path.entry.ino, Some(file.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    assert!(fs.getattr(file.path.entry.ino, Some(file.fh), &guard).is_ok());
    fuse_async::block_on(write_fuse_file(backing.as_ref(), b"/file", b"new", &Default::default())).unwrap();
    assert!(fs.getattr(file.path.entry.ino, Some(file.fh), &guard).unwrap_err().starts_with("EAGAIN:"));
    let synthetic = fs.lookup(fs.root(), b"synthetic", &Default::default()).unwrap();
    assert!(fs.getattr(synthetic.ino, None, &guard).unwrap_err().starts_with("ENOTSUP:"));
    fs.forget(synthetic.ino, 1).unwrap();
    file.release(&Default::default()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(backing.destroy()).unwrap();
    fuse_async::block_on(root.destroy()).unwrap();
}
