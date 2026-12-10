#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
mod fuse;
use crate::vfs::{FileStat, VfsEntryKind};
#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
pub use fuse::RealFuse;
use std::time::{Duration, UNIX_EPOCH};

fn file_stat(meta: std::fs::Metadata) -> Result<FileStat, String> {
    let kind = if meta.is_file() {
        VfsEntryKind::File
    } else if meta.is_dir() {
        VfsEntryKind::Directory
    } else if meta.is_symlink() {
        VfsEntryKind::Symlink
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileTypeExt;
            let kind = meta.file_type();
            if kind.is_char_device() {
                VfsEntryKind::Character
            } else if kind.is_fifo() {
                VfsEntryKind::Fifo
            } else if kind.is_socket() {
                VfsEntryKind::Socket
            } else {
                return Err("ENOTSUP: unsupported file type".into());
            }
        }
        #[cfg(not(unix))]
        return Err("ENOTSUP: unsupported file type".into());
    };
    #[cfg(unix)]
    let mode = std::os::unix::fs::PermissionsExt::mode(&meta.permissions());
    #[cfg(not(unix))]
    let mode = match kind {
        VfsEntryKind::File => 0o100666,
        VfsEntryKind::Directory => 0o040777,
        VfsEntryKind::Symlink => 0o120777,
        VfsEntryKind::Character | VfsEntryKind::Fifo | VfsEntryKind::Socket => {
            return Err("ENOTSUP: unsupported file type".into());
        }
    } & if meta.permissions().readonly() {
        !0o222
    } else {
        !0
    };
    #[cfg(unix)]
    let (identity, allocated_bytes, nlink, uid, gid, io_block_size) = {
        use std::os::unix::fs::MetadataExt;
        (
            Some(crate::vfs::EntryIdentity::Unix(meta.dev(), meta.ino())),
            meta.blocks().checked_mul(512),
            Some(meta.nlink() as usize),
            Some(meta.uid()),
            Some(meta.gid()),
            Some(meta.blksize()),
        )
    };
    #[cfg(not(unix))]
    let (identity, allocated_bytes, nlink, uid, gid, io_block_size) =
        (None, None, None, None, None, None);
    let timestamp = |time: std::time::SystemTime| {
        let millis = |d: Duration| d.as_secs() as f64 * 1000.0 + d.subsec_nanos() as f64 / 1e6;
        time.duration_since(UNIX_EPOCH)
            .map(millis)
            .unwrap_or_else(|e| -millis(e.duration()))
    };
    Ok(FileStat {
        revision: None,
        nlink,
        uid,
        gid,
        io_block_size,
        preferred_io_block_size: io_block_size,
        filesystem_type: None,
        identity,
        allocated_bytes,
        kind,
        mode,
        size: meta.len(),
        #[cfg(unix)]
        ctime_ms: {
            use std::os::unix::fs::MetadataExt;
            Some(meta.ctime() as f64 * 1000.0 + meta.ctime_nsec() as f64 / 1e6)
        },
        #[cfg(not(unix))]
        ctime_ms: None,
        birthtime_ms: meta.created().ok().map(timestamp),
        atime_ms: timestamp(meta.accessed().map_err(|e| e.to_string())?),
        mtime_ms: timestamp(meta.modified().map_err(|e| e.to_string())?),
    })
}

#[cfg(all(
    test,
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
mod tests {
    use super::*;
    use crate::vfs::fuse::*;
    use crate::vfs::fuse_async::block_on;
    use crate::vfs::fuse_runtime::*;
    use std::path::PathBuf;

    struct Tree(PathBuf);

    impl Tree {
        fn new() -> Self {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../out/real-fuse-unit-tests")
                .join(format!(
                    "{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn mounted_stream_retains_files_and_checks_ancestor_and_mount_authority() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        use std::sync::Arc;
        use crate::vfs::{FuseMount, MemoryVfs, MountFuse};

        let tree = Tree::new();
        std::fs::create_dir(tree.0.join("d")).unwrap();
        std::fs::write(tree.0.join("d/data"), vec![b'x'; 65_537]).unwrap();
        symlink("d", tree.0.join("link")).unwrap();
        symlink("data", tree.0.join("d/alias")).unwrap();
        let root = Arc::new(MemoryVfs::new().fuse());
        let disk = Arc::new(RealFuse::open(&tree.0, &Default::default()).unwrap());
        let router = MountFuse::new(vec![
            FuseMount { path: "/".into(), core: root.clone(), read_only: false },
            FuseMount { path: "/repo".into(), core: disk.clone(), read_only: false },
        ]).unwrap();
        let mut reader = run_fuse_future(read_fuse_file_stream(
            &router, b"/repo/d/data", &Default::default(),
        )).unwrap();
        std::fs::rename(tree.0.join("d/data"), tree.0.join("d/original")).unwrap();
        std::fs::write(tree.0.join("d/data"), b"replacement").unwrap();
        assert_eq!(reader.next().unwrap().unwrap(), vec![b'x'; 65_536]);
        assert_eq!(reader.next().unwrap().unwrap(), b"x");
        assert!(reader.next().is_none());
        drop(reader);
        for path in [b"/repo/link/data".as_slice(), b"/repo/d/alias", b"/repo/d/../d/data", b"/repo//d/data"] {
            assert_eq!(run_fuse_future(read_fuse_file(&router, path, &Default::default())).unwrap(), b"replacement");
        }
        for path in [b"/repo/d".as_slice(), b"/repo/d/data/"] {
            assert!(run_fuse_future(read_fuse_file(&router, path, &Default::default())).is_err());
        }
        std::fs::set_permissions(tree.0.join("d"), std::fs::Permissions::from_mode(0o600)).unwrap();
        assert!(run_fuse_future(read_fuse_file(&router, b"/repo/d/data", &Default::default())).unwrap_err().starts_with("EACCES:"));
        std::fs::set_permissions(tree.0.join("d"), std::fs::Permissions::from_mode(0o700)).unwrap();
        run_fuse_future(root.setattr(root.root(), &FuseAttributes { mode: Some(0o600), ..Default::default() }, None, &Default::default())).unwrap();
        assert!(run_fuse_future(read_fuse_file(&router, b"/repo/d/data", &Default::default())).unwrap_err().starts_with("EACCES:"));
        run_fuse_future(root.setattr(root.root(), &FuseAttributes { mode: Some(0o700), ..Default::default() }, None, &Default::default())).unwrap();
        let nested = MountFuse::new(vec![
            FuseMount { path: "/".into(), core: root.clone(), read_only: false },
            FuseMount { path: "/repo".into(), core: disk.clone(), read_only: false },
            FuseMount { path: "/repo/d".into(), core: Arc::new(MemoryVfs::new().fuse()), read_only: false },
        ]).unwrap();
        assert!(run_fuse_future(read_fuse_file(&nested, b"/repo/d/data", &Default::default())).unwrap_err().starts_with("ENOENT:"));
        run_fuse_future(nested.destroy()).unwrap();
        run_fuse_future(router.destroy()).unwrap();
    }

    #[test]
    fn directory_sync_uses_the_open_directory_after_rename() {
        let tree = Tree::new();
        let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
        let options = FuseOptions::default();
        std::fs::create_dir(tree.0.join("original")).unwrap();
        let entry = fs.lookup(fs.root(), b"original", &options).unwrap();
        let dh = fs.opendir(entry.ino, &options).unwrap();
        fs.forget(entry.ino, 1).unwrap();
        std::fs::rename(tree.0.join("original"), tree.0.join("renamed")).unwrap();
        std::fs::create_dir(tree.0.join("original")).unwrap();
        let replacement = fs.lookup(fs.root(), b"original", &options).unwrap();
        assert!(fs.fsyncdir(replacement.ino, dh, false, &options).unwrap_err().starts_with("EBADF:"));
        fs.fsyncdir(entry.ino, dh, false, &options).unwrap();
        fs.fsyncdir(entry.ino, dh, true, &options).unwrap();
        let cancel = crate::CancellationToken::default();
        cancel.cancel();
        assert!(fs.fsyncdir(entry.ino, dh, true, &FuseOptions {
            cancel: Some(&cancel),
            ..Default::default()
        }).unwrap_err().starts_with("ECANCELED:"));
        fs.releasedir(entry.ino, dh).unwrap();
        assert!(fs.fsyncdir(entry.ino, dh, false, &options).is_err());
        fs.forget(replacement.ino, 1).unwrap();
    }

    #[test]
    fn unit_real_fuse_retained_handles_and_crud() {
        block_on(async {
            let tree = Tree::new();
            let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
            mkdir_fuse_path(
                &fs,
                b"/nested/dir",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            assert_eq!(
                stat_fuse_path(&fs, b"/nested/dir", &Default::default())
                    .unwrap()
                    .metadata
                    .kind,
                VfsEntryKind::Directory
            );
            write_fuse_file(
                &fs,
                b"/nested/dir/hello.txt",
                b"real-vfs-bytes",
                &Default::default(),
            )
            .await
            .unwrap();
            let mut held = open_fuse_file(
                &fs,
                b"/nested/dir/hello.txt",
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            )
            .await
            .unwrap();
            let ino = held.path.entry.ino;
            let original = fs.getattr(ino, Some(held.fh), &Default::default()).unwrap();
            rename_fuse_path(
                &fs,
                b"/nested/dir/hello.txt",
                b"/nested/dir/retained",
                false,
                &Default::default(),
            )
            .await
            .unwrap();
            write_fuse_file(
                &fs,
                b"/nested/dir/hello.txt",
                b"replacement",
                &Default::default(),
            )
            .await
            .unwrap();
            assert_eq!(
                fs.read(ino, held.fh, 5, 3, &Default::default()).unwrap(),
                b"vfs"
            );
            assert_eq!(
                fs.getattr(ino, Some(held.fh), &Default::default())
                    .unwrap()
                    .metadata
                    .identity,
                original.metadata.identity
            );
            held.release(&Default::default()).unwrap();
            rename_fuse_path(
                &fs,
                b"/nested/dir/retained",
                b"/nested/dir/hello.txt",
                false,
                &Default::default(),
            )
            .await
            .unwrap();
            assert_eq!(
                read_fuse_file(&fs, b"/nested/dir/hello.txt", &Default::default())
                    .await
                    .unwrap(),
                b"real-vfs-bytes"
            );
            let names: Vec<_> = read_fuse_directory(&fs, b"/nested/dir", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            assert_eq!(names, vec![b"hello.txt".to_vec()]);

            assert!(
                rename_fuse_path(&fs, b"/", b"/moved", false, &Default::default())
                    .await
                    .is_err()
            );
            assert!(
                rename_fuse_path(
                    &fs,
                    b"/nested/dir/hello.txt",
                    b"/absent/../moved",
                    false,
                    &Default::default()
                )
                .await
                .is_err()
            );
            write_fuse_file(&fs, b"/occupied", b"keep", &Default::default())
                .await
                .unwrap();
            assert!(
                rename_fuse_path(
                    &fs,
                    b"/nested/dir/hello.txt",
                    b"/occupied",
                    true,
                    &Default::default()
                )
                .await
                .unwrap_err()
                .starts_with("EEXIST:")
            );
            assert_eq!(
                read_fuse_file(&fs, b"/occupied", &Default::default())
                    .await
                    .unwrap(),
                b"keep"
            );
            rename_fuse_path(
                &fs,
                b"/nested/dir/hello.txt",
                b"/moved",
                true,
                &Default::default(),
            )
            .await
            .unwrap();
            rename_fuse_path(
                &fs,
                b"/moved",
                b"/nested/dir/hello.txt",
                false,
                &Default::default(),
            )
            .await
            .unwrap();
            assert!(
                remove_fuse_path(
                    &fs,
                    b"/absent/../nested",
                    &FuseRemovePathOptions {
                        recursive: true,
                        ..Default::default()
                    }
                )
                .await
                .is_err()
            );
            assert!(
                remove_fuse_path(
                    &fs,
                    b"/",
                    &FuseRemovePathOptions {
                        recursive: true,
                        ..Default::default()
                    }
                )
                .await
                .is_err()
            );
            remove_fuse_path(&fs, b"/nested/dir/hello.txt", &Default::default())
                .await
                .unwrap();
            assert!(
                stat_fuse_path(&fs, b"/nested/dir/hello.txt", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        });
    }

    #[test]
    fn unit_real_fuse_links_and_confined_traversal() {
        block_on(async {
            let tree = Tree::new();
            let root = tree.0.join("root");
            std::fs::create_dir(&root).unwrap();
            std::fs::create_dir(tree.0.join("outside")).unwrap();
            std::fs::write(tree.0.join("outside/keep"), b"outside").unwrap();
            let fs = RealFuse::open(&root, &Default::default()).unwrap();
            mkdir_fuse_path(
                &fs,
                b"/nested/dir",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            write_fuse_file(
                &fs,
                b"/nested/dir/hello.txt",
                b"real-vfs-bytes",
                &Default::default(),
            )
            .await
            .unwrap();
            symlink_fuse_path(
                &fs,
                b"hello.txt",
                b"/nested/dir/link.txt",
                &Default::default(),
            )
            .await
            .unwrap();
            assert!(
                write_fuse_file(
                    &fs,
                    b"/nested/dir/link.txt",
                    b"no",
                    &OpenFuseOutputOptions {
                        flag: FuseCreateFlag::WriteExclusive,
                        mode: Some(0o600),
                        ..Default::default()
                    }
                )
                .await
                .unwrap_err()
                .starts_with("EEXIST:")
            );
            assert_eq!(
                read_fuse_file(&fs, b"/nested/dir/hello.txt", &Default::default())
                    .await
                    .unwrap(),
                b"real-vfs-bytes"
            );
            assert_eq!(
                read_fuse_file(&fs, b"/nested/dir/link.txt", &Default::default())
                    .await
                    .unwrap(),
                b"real-vfs-bytes"
            );
            let nofollow = ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            };
            let mut link = resolve_fuse_path(&fs, b"/nested/dir/link.txt", &nofollow).unwrap();
            assert_eq!(
                fs.readlink(link.entry.ino, &Default::default()).unwrap(),
                b"hello.txt"
            );
            link_fuse_path(
                &fs,
                b"/nested/dir/link.txt",
                b"/other-link",
                false,
                &Default::default(),
            )
            .await
            .unwrap();
            let linked = stat_fuse_path(&fs, b"/other-link", &nofollow)
                .unwrap()
                .metadata;
            assert_eq!(linked.identity, link.entry.stat.metadata.identity);
            assert_eq!(linked.kind, VfsEntryKind::Symlink);
            assert_eq!(linked.nlink, Some(2));
            link.forget().unwrap();
            remove_fuse_path(&fs, b"/other-link", &Default::default())
                .await
                .unwrap();
            symlink_fuse_path(
                &fs,
                b"/nested/dir/hello.txt",
                b"/absolute",
                &Default::default(),
            )
            .await
            .unwrap();
            assert_eq!(
                read_fuse_file(&fs, b"/absolute", &Default::default())
                    .await
                    .unwrap(),
                b"real-vfs-bytes"
            );
            let mut absolute = resolve_fuse_path(&fs, b"/absolute", &nofollow).unwrap();
            assert_eq!(
                fs.readlink(absolute.entry.ino, &Default::default())
                    .unwrap(),
                b"/nested/dir/hello.txt"
            );
            absolute.forget().unwrap();

            // Stored link bytes carry no authority; following them enforces the retained root.
            symlink_fuse_path(&fs, b"../outside", b"/escape", &Default::default())
                .await
                .unwrap();
            std::os::unix::fs::symlink("../outside", root.join("outside")).unwrap();
            let scoped = ResolveFusePathOptions {
                root: Some(fs.root()),
                ..Default::default()
            };
            for path in [b"/escape".as_slice(), b"/outside"] {
                assert!(
                    read_fuse_directory(
                        &fs,
                        path,
                        &FuseReadDirectoryOptions {
                            resolution: scoped.clone(),
                            ..Default::default()
                        }
                    )
                    .unwrap_err()
                    .starts_with("EACCES:")
                );
                assert!(
                    stat_fuse_path(&fs, path, &scoped)
                        .unwrap_err()
                        .starts_with("EACCES:")
                );
            }
            assert!(
                link_fuse_path(
                    &fs,
                    b"/nested/dir/hello.txt",
                    b"/outside/no-link",
                    false,
                    &scoped
                )
                .await
                .unwrap_err()
                .starts_with("EACCES:")
            );
            assert!(
                write_fuse_file(
                    &fs,
                    b"/outside/never-created",
                    b"x",
                    &OpenFuseOutputOptions {
                        resolution: scoped.clone(),
                        ..Default::default()
                    }
                )
                .await
                .unwrap_err()
                .starts_with("EACCES:")
            );
            assert!(
                rename_fuse_path(
                    &fs,
                    b"/nested/dir/hello.txt",
                    b"/outside/never-created",
                    false,
                    &scoped
                )
                .await
                .unwrap_err()
                .starts_with("EACCES:")
            );
            let mut outside = resolve_fuse_path(&fs, b"/outside", &nofollow).unwrap();
            assert_eq!(
                fs.readlink(outside.entry.ino, &Default::default()).unwrap(),
                b"../outside"
            );
            outside.forget().unwrap();
            remove_fuse_path(&fs, b"/outside", &Default::default())
                .await
                .unwrap();
            assert_eq!(
                std::fs::read(tree.0.join("outside/keep")).unwrap(),
                b"outside"
            );
            assert!(!tree.0.join("outside/never-created").exists());
            assert!(!tree.0.join("outside/no-link").exists());
            symlink_fuse_path(&fs, b"nested/dir", b"/alias", &Default::default())
                .await
                .unwrap();
            let names: Vec<_> = read_fuse_directory(&fs, b"/alias/..", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            assert_eq!(names, vec![b"dir".to_vec()]);
        });
    }

    #[test]
    fn unit_real_fuse_guarded_symlink_publication_has_no_fallback() {
        block_on(async {
            let tree = Tree::new();
            let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
            write_fuse_file(&fs, b"/replace", b"old", &Default::default())
                .await
                .unwrap();
            link_fuse_path(&fs, b"/replace", b"/old", false, &Default::default())
                .await
                .unwrap();
            let expected = stat_fuse_path(&fs, b"/replace", &Default::default()).unwrap();
            assert!(!expected.atomic_publication);
            assert!(
                fs.publish_symlink(
                    fs.root(),
                    b"replace",
                    b"hello.txt",
                    &FusePublicationOptions {
                        expected: expected.revision.clone(),
                        ..Default::default()
                    }
                )
                .await
                .unwrap_err()
                .starts_with("ENOTSUP:")
            );
            assert_eq!(
                read_fuse_file(&fs, b"/old", &Default::default())
                    .await
                    .unwrap(),
                b"old"
            );
            assert_eq!(
                read_fuse_file(&fs, b"/replace", &Default::default())
                    .await
                    .unwrap(),
                b"old"
            );
            let unchanged = stat_fuse_path(&fs, b"/replace", &Default::default()).unwrap();
            assert_eq!(unchanged.metadata.identity, expected.metadata.identity);
            assert_eq!(unchanged.metadata.kind, VfsEntryKind::File);
            assert_eq!(unchanged.metadata.nlink, Some(2));
            assert!(
                fs.publish_symlink(fs.root(), b"missing", b"hello.txt", &Default::default())
                    .await
                    .unwrap_err()
                    .starts_with("ENOTSUP:")
            );
            assert!(
                stat_fuse_path(&fs, b"/missing", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
            assert_eq!(
                read_fuse_directory(&fs, b"/", &Default::default())
                    .unwrap()
                    .len(),
                2
            );
        });
    }

    #[test]
    fn unit_real_fuse_chmod_stat_and_directory_traversal_normalization() {
        block_on(async {
            use std::os::unix::fs::PermissionsExt;
            let tree = Tree::new();
            let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
            write_fuse_file(&fs, b"/../../confined.txt", b"safe", &Default::default())
                .await
                .unwrap();
            let stat = stat_fuse_path(&fs, b"/confined.txt", &Default::default()).unwrap();
            assert_eq!(stat.metadata.size, 4);
            assert_eq!(stat.metadata.kind, VfsEntryKind::File);
            mkdir_fuse_path(
                &fs,
                b"/shared/nested",
                &FuseMkdirPathOptions {
                    recursive: true,
                    mode: Some(0o777),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            // Native mkdir respects the host umask; explicit chmod sets the requested bits.
            for path in [b"/shared".as_slice(), b"/shared/nested"] {
                setattr_fuse_path(
                    &fs,
                    path,
                    &FuseAttributes {
                        mode: Some(0o777),
                        ..Default::default()
                    },
                    &Default::default(),
                )
                .await
                .unwrap();
                assert_eq!(
                    stat_fuse_path(&fs, path, &Default::default())
                        .unwrap()
                        .metadata
                        .mode
                        & 0o777,
                    0o777
                );
            }
            assert!(
                mkdir_fuse_path(
                    &fs,
                    b"/shared",
                    &FuseMkdirPathOptions {
                        mode: Some(0o700),
                        ..Default::default()
                    }
                )
                .await
                .is_err()
            );
            assert_eq!(
                stat_fuse_path(&fs, b"/shared", &Default::default())
                    .unwrap()
                    .metadata
                    .mode
                    & 0o777,
                0o777
            );
            for destination in [b"/absent/link".as_slice(), b"/absent/../wrong"] {
                assert!(
                    symlink_fuse_path(&fs, b"confined.txt", destination, &Default::default())
                        .await
                        .unwrap_err()
                        .starts_with("ENOENT:")
                );
            }
            assert!(stat_fuse_path(&fs, b"/absent", &Default::default()).is_err());
            assert!(stat_fuse_path(&fs, b"/wrong", &Default::default()).is_err());
            symlink_fuse_path(&fs, b"confined.txt", b"/alias", &Default::default())
                .await
                .unwrap();
            setattr_fuse_path(
                &fs,
                b"/alias",
                &FuseAttributes {
                    mode: Some(0o610),
                    mtime_ns: Some(1_600_000_001_234_000_000),
                    ..Default::default()
                },
                &Default::default(),
            )
            .await
            .unwrap();
            let metadata = std::fs::metadata(tree.0.join("confined.txt")).unwrap();
            assert_eq!(metadata.permissions().mode() & 0o7777, 0o610);
            let stat = stat_fuse_path(&fs, b"/alias", &Default::default()).unwrap();
            assert_eq!(stat.metadata.mode, 0o100610);
            assert_eq!(stat.metadata.mtime_ms, 1_600_000_001_234.0);
            assert_eq!(
                stat_fuse_path(
                    &fs,
                    b"/alias",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .unwrap()
                .metadata
                .kind,
                VfsEntryKind::Symlink
            );
        });
    }

    #[test]
    fn unit_real_fuse_append_and_remove_recursive() {
        block_on(async {
            let tree = Tree::new();
            let fs = RealFuse::open(&tree.0, &Default::default()).unwrap();
            mkdir_fuse_path(
                &fs,
                b"/sub/tree",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            write_fuse_file(&fs, b"/sub/tree/log.txt", b"a", &Default::default())
                .await
                .unwrap();
            setattr_fuse_path(
                &fs,
                b"/sub/tree/log.txt",
                &FuseAttributes {
                    atime_ns: Some(1_000_000_000),
                    ..Default::default()
                },
                &Default::default(),
            )
            .await
            .unwrap();
            write_fuse_file(
                &fs,
                b"/sub/tree/log.txt",
                b"b",
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::Append,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            assert_eq!(
                stat_fuse_path(&fs, b"/sub/tree/log.txt", &Default::default())
                    .unwrap()
                    .metadata
                    .atime_ms,
                1_000.0
            );
            assert_eq!(
                read_fuse_file(&fs, b"/sub/tree/log.txt", &Default::default())
                    .await
                    .unwrap(),
                b"ab"
            );
            remove_fuse_path(
                &fs,
                b"/sub",
                &FuseRemovePathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            assert!(
                stat_fuse_path(&fs, b"/sub", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
            assert!(
                read_fuse_directory(&fs, b"/", &Default::default())
                    .unwrap()
                    .is_empty()
            );
        });
    }
}
