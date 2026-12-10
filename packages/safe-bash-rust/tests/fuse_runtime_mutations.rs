use safe_bash_rust::vfs::dirname_posix_path;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn mutation_parent_retains_authority_and_enforces_raw_path_limits() {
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
    let fs = storage.fuse();
    let mut target = resolve_fuse_parent(&fs, b"/dir/file", &Default::default()).unwrap();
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
    let created =
        fuse_async::block_on(fs.create(target.path.entry.ino, &target.name, &Default::default()))
            .unwrap();
    fs.release(created.entry.ino, created.fh, &Default::default())
        .unwrap();
    fs.forget(created.entry.ino, 1).unwrap();
    target.path.forget().unwrap();
    assert!(stat_fuse_path(&storage.fuse(), b"/moved/file", &Default::default()).is_ok());
    assert!(!stat_fuse_path(&storage.fuse(), b"/dir/file", &Default::default()).is_ok());
    let options = ResolveFusePathOptions {
        path_limits: Some(FusePathLimits {
            max_path_bytes: 8,
            max_path_components: 2,
            max_symlinks: 40,
        }),
        ..Default::default()
    };
    assert!(
        resolve_fuse_parent(&fs, b"/dir/longname", &options)
            .err()
            .unwrap()
            .starts_with("ENAMETOOLONG:")
    );
    for (path, code) in [
        (b"/".as_slice(), "EBUSY:"),
        (b"/dir/.", "EINVAL:"),
        (b"/dir/..", "EINVAL:"),
        (b"", "ENOENT:"),
    ] {
        assert!(
            resolve_fuse_parent(&fs, path, &Default::default())
                .err()
                .unwrap()
                .starts_with(code)
        );
    }
}
#[test]
fn recursive_mkdir_follows_existing_symlinks_and_returns_first_created_spelling() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/target",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/target",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let fs = storage.fuse();
    let options = FuseMkdirPathOptions {
        recursive: true,
        mode: Some(0o750),
        ..Default::default()
    };
    assert_eq!(
        fuse_async::block_on(mkdir_fuse_path(&fs, b"/link/a/b/", &options)).unwrap(),
        Some(b"/link/a".to_vec())
    );
    assert!(
        stat_fuse_path(&storage.fuse(), b"/target/a/b", &Default::default())
            .is_ok_and(|stat| stat.metadata.kind == safe_bash_rust::VfsEntryKind::Directory)
    );
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/target/a/b", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode,
        0o40750
    );
    assert_eq!(
        fuse_async::block_on(mkdir_fuse_path(&fs, b"/link/a/b", &options)).unwrap(),
        None
    );
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"",
        &Default::default(),
    ))
    .unwrap();
    assert!(
        fuse_async::block_on(mkdir_fuse_path(&fs, b"/file", &options))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    assert!(
        fuse_async::block_on(mkdir_fuse_path(&fs, b"/link", &Default::default()))
            .unwrap_err()
            .starts_with("EEXIST:")
    );
    assert!(fuse_async::block_on(mkdir_fuse_path(&fs, b"/new/../leaf", &options)).is_ok());
    assert!(
        stat_fuse_path(&storage.fuse(), b"/leaf", &Default::default())
            .is_ok_and(|stat| stat.metadata.kind == safe_bash_rust::VfsEntryKind::Directory)
    );
    assert!(
        fuse_async::block_on(mkdir_fuse_path(&fs, b"/target/.", &Default::default()))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
}
#[test]
fn namespace_mutations_use_bytes_and_do_not_follow_final_removal_links() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/keep",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/keep/file";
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
            b"content",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = storage.fuse();
    fuse_async::block_on(symlink_fuse_path(
        &fs,
        b"/keep",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/link",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/keep/file",
            &Default::default()
        ))
        .unwrap(),
        b"content"
    );
    fuse_async::block_on(link_fuse_path(
        &fs,
        b"/keep/file",
        b"/hard",
        false,
        &Default::default(),
    ))
    .unwrap();
    fuse_async::block_on(rename_fuse_path(
        &fs,
        b"/hard",
        b"/\xc3\xa9",
        false,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        fuse_async::block_on(read_fuse_file(&fs, b"/\xc3\xa9", &Default::default())).unwrap(),
        b"content"
    );
    fuse_async::block_on(setattr_fuse_path(
        &fs,
        b"/\xc3\xa9",
        &FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        stat_fuse_path(&storage.fuse(), b"/keep/file", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode,
        0o100600
    );
    fuse_async::block_on(remove_fuse_path(&fs, b"/\xc3\xa9", &Default::default())).unwrap();
    assert!(stat_fuse_path(&storage.fuse(), b"/keep/file", &Default::default()).is_ok());
}
#[test]
fn ordinary_recursive_removal_and_conditional_tree_removal_keep_distinct_guards() {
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
            b"old",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let fs = storage.fuse();
    let mut observed = resolve_fuse_path(&fs, b"/tree", &Default::default()).unwrap();
    let receipt = observed.entry.stat.revision.clone();
    observed.forget().unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/tree/new";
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
            b"new",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    assert!(
        fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/tree",
            &FuseRemovePathOptions {
                recursive: true,
                expected: receipt,
                ..Default::default()
            }
        ))
        .unwrap_err()
        .starts_with("EAGAIN:")
    );
    assert!(stat_fuse_path(&storage.fuse(), b"/tree/new", &Default::default()).is_ok());
    assert!(
        fuse_async::block_on(remove_fuse_path(&fs, b"/tree", &Default::default()))
            .unwrap_err()
            .starts_with("EISDIR:")
    );
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/tree",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(!stat_fuse_path(&storage.fuse(), b"/tree", &Default::default()).is_ok());
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/missing/child",
        &FuseRemovePathOptions {
            force: true,
            ..Default::default()
        },
    ))
    .unwrap();
}
#[test]
fn trailing_slashes_and_exclusive_rename_preserve_entries_on_refusal() {
    let storage = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/file",
        b"data",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &storage.fuse(),
        b"/other",
        b"other",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/empty",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let fs = storage.fuse();
    assert!(
        fuse_async::block_on(remove_fuse_path(&fs, b"/file/", &Default::default()))
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    assert!(
        fuse_async::block_on(rename_fuse_path(
            &fs,
            b"/file/",
            b"/new",
            false,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    assert!(
        fuse_async::block_on(rename_fuse_path(
            &fs,
            b"/file",
            b"/other",
            true,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("EEXIST:")
    );
    assert!(
        fuse_async::block_on(symlink_fuse_path(
            &fs,
            b"/file",
            b"/new/",
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    assert!(
        fuse_async::block_on(link_fuse_path(
            &fs,
            b"/file",
            b"/new/",
            false,
            &Default::default()
        ))
        .unwrap_err()
        .starts_with("ENOTDIR:")
    );
    fuse_async::block_on(rmdir_fuse_path(&fs, b"/empty", None, &Default::default())).unwrap();
    assert!(!stat_fuse_path(&storage.fuse(), b"/empty", &Default::default()).is_ok());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
}

struct RacingRemoval {
    storage: MemoryVfs,
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    cancel: Option<safe_bash_rust::CancellationToken>,
    disappear_on: Option<&'static str>,
    injected_faults: std::sync::Mutex<Vec<&'static str>>,
    sub: std::sync::Mutex<Option<FuseInode>>,
    missing_root: bool,
    fail_child_cleanup: Option<&'static str>,
    cleanup_code: &'static str,
    fail_walk_cleanup: bool,
    root_attempts: std::sync::atomic::AtomicUsize,
    lookups: std::sync::atomic::AtomicUsize,
    forgets: std::sync::atomic::AtomicUsize,
}
macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}
impl FuseFileSystem for RacingRemoval {
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move { self.inner.open(ino, open, options).await })
    }

    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        if self.missing_root {
            if let Some(cancel) = &self.cancel {
                cancel.cancel();
            }
            let calls = self
                .root_attempts
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            return Err(if calls < 3 {
                "ENOENT: root disappeared"
            } else {
                "EIO: test stopped repeated root resolution"
            }
            .into());
        }
        self.inner.getattr(ino, fh, options)
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let entry = self.inner.lookup(parent, name, options)?;
        if name == b"sub" {
            *self.sub.lock().unwrap() = Some(entry.ino);
        }
        self.lookups
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(entry)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.forgets
            .fetch_add(count as usize, std::sync::atomic::Ordering::Relaxed);
        self.inner.forget(ino, count)?;
        if self.fail_walk_cleanup {
            return Err(format!("{}: parent walk cleanup failed", self.cleanup_code));
        }
        if self.fail_child_cleanup == Some("forget") && Some(ino) == *self.sub.lock().unwrap() {
            self.injected_faults.lock().unwrap().push("forget");
            return Err(format!("{}: child forget failed", self.cleanup_code));
        }
        Ok(())
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        if self.disappear_on == Some("opendir") && Some(ino) == *self.sub.lock().unwrap() {
            run_fuse_future(remove_fuse_path(
                &self.storage.fuse(),
                b"/tree/sub",
                &FuseRemovePathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            self.injected_faults.lock().unwrap().push("opendir");
            return Err("ENOENT: child disappeared before opendir".into());
        }
        self.inner.opendir(ino, options)
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        max_entries: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        if self.fail_child_cleanup == Some("releasedir") && Some(ino) == *self.sub.lock().unwrap() {
            self.injected_faults.lock().unwrap().push("readdir");
            return Err("ENOENT: child disappeared during readdir".into());
        }
        self.inner.readdir(ino, dh, offset, max_entries, options)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(ino, dh)?;
        if self.fail_child_cleanup == Some("releasedir") && Some(ino) == *self.sub.lock().unwrap() {
            self.injected_faults.lock().unwrap().push("releasedir");
            return Err(format!("{}: child releasedir failed", self.cleanup_code));
        }
        Ok(())
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            if name == b"sub"
                && (self.disappear_on == Some("opendir")
                    || self.fail_child_cleanup == Some("releasedir"))
            {
                // Reach the directory hooks despite the runtime's early rmdir attempt.
                return Err("ENOTEMPTY: child must be traversed before the injected fault".into());
            }
            if name == b"sub" && self.disappear_on == Some("rmdir") {
                run_fuse_future(remove_fuse_path(
                    &self.storage.fuse(),
                    b"/tree/sub",
                    &FuseRemovePathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
                self.injected_faults.lock().unwrap().push("rmdir");
            }
            self.inner.rmdir(parent, name, options).await
        })
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            let result = self.inner.unlink(parent, name, options).await?;
            if let Some(token) = &self.cancel {
                token.cancel();
                self.injected_faults.lock().unwrap().push("unlink");
            }
            Ok(result)
        })
    }
    delegate! {
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
    }
}
#[test]
fn recursive_removal_continues_when_an_enumerated_child_directory_disappears() {
    for disappear_on in ["rmdir", "opendir"] {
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
            let fixture_path = "/tree/last";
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
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage: storage.clone(),
            cancel: None,
            disappear_on: Some(disappear_on),
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: false,
            fail_child_cleanup: None,
            cleanup_code: "EIO",
            fail_walk_cleanup: false,
            root_attempts: 0.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/tree",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(*fs.injected_faults.lock().unwrap(), [disappear_on]);
        assert!(!stat_fuse_path(&storage.fuse(), b"/tree", &Default::default()).is_ok());
        assert_eq!(
            fs.lookups.load(std::sync::atomic::Ordering::Relaxed),
            fs.forgets.load(std::sync::atomic::Ordering::Relaxed)
        );
    }
}
#[test]
fn cancelled_recursive_removal_retires_all_pending_directory_lookups() {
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
        let fixture_path = "/tree/sub/first";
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
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/tree/sub/second";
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
    let cancel = safe_bash_rust::CancellationToken::new();
    let fs = RacingRemoval {
        inner: storage.fuse(),
        storage: storage.clone(),
        cancel: Some(cancel.clone()),
        disappear_on: None,
        injected_faults: Default::default(),
        sub: Default::default(),
        missing_root: false,
        fail_child_cleanup: None,
        cleanup_code: "EIO",
        fail_walk_cleanup: false,
        root_attempts: 0.into(),
        lookups: 0.into(),
        forgets: 0.into(),
    };
    let result = fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/tree",
        &FuseRemovePathOptions {
            resolution: ResolveFusePathOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    ..Default::default()
                },
                ..Default::default()
            },
            recursive: true,
            ..Default::default()
        },
    ));
    assert!(result.unwrap_err().starts_with("ECANCELED:"));
    assert_eq!(*fs.injected_faults.lock().unwrap(), ["unlink"]);
    assert!(cancel.is_cancelled());
    assert_eq!(
        fs.lookups.load(std::sync::atomic::Ordering::Relaxed),
        fs.forgets.load(std::sync::atomic::Ordering::Relaxed)
    );
    assert!(
        stat_fuse_path(&storage.fuse(), b"/tree/sub/first", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &storage.fuse(),
            b"/tree/sub/second",
            &Default::default()
        ))
        .unwrap(),
        b"data"
    );
}
#[test]
fn recursive_removal_reopens_bounded_batches_after_namespace_changes() {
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
    for i in 0..150 {
        run_fuse_future(async {
            let fixture_fs = storage.fuse();
            let fixture_path = &format!("/tree/{i:03}");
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
    }
    let fs = storage.fuse();
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/tree",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(!stat_fuse_path(&storage.fuse(), b"/tree", &Default::default()).is_ok());
}

#[test]
fn recursive_mkdir_stops_when_its_root_has_disappeared() {
    for (path, attempts) in [
        (b"missing".as_slice(), 2),
        (b"/missing", 2),
        (b"/", 1),
        (b".", 1),
        (b"./", 1),
    ] {
        let storage = MemoryVfs::new();
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage,
            cancel: None,
            disappear_on: None,
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: true,
            fail_child_cleanup: None,
            cleanup_code: "EIO",
            fail_walk_cleanup: false,
            root_attempts: 0.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        let error = fuse_async::block_on(mkdir_fuse_path(
            &fs,
            path,
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap_err();
        assert!(error.starts_with("ENOENT:"), "{error}");
        assert_eq!(
            fs.root_attempts.load(std::sync::atomic::Ordering::Relaxed),
            attempts
        );
    }
}

#[test]
fn vanished_children_do_not_hide_cleanup_failures() {
    for (cleanup, code, force, path) in [
        ("forget", "EIO", false, b"/tree".as_slice()),
        ("releasedir", "EIO", false, b"/tree".as_slice()),
        ("forget", "EIO", true, b"/tree/sub".as_slice()),
        ("releasedir", "EIO", true, b"/tree/sub".as_slice()),
        ("forget", "ENOENT", true, b"/tree/sub".as_slice()),
        ("releasedir", "ENOENT", true, b"/tree/sub".as_slice()),
    ] {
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
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage,
            cancel: None,
            disappear_on: (cleanup == "forget").then_some("rmdir"),
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: false,
            fail_child_cleanup: Some(cleanup),
            cleanup_code: code,
            fail_walk_cleanup: false,
            root_attempts: 0.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        let error = fuse_async::block_on(remove_fuse_path(
            &fs,
            path,
            &FuseRemovePathOptions {
                recursive: true,
                force,
                ..Default::default()
            },
        ))
        .unwrap_err();
        assert!(error.starts_with(&format!("{code}:")), "{cleanup}: {error}");
        assert!(error.contains(cleanup));
        assert_eq!(
            *fs.injected_faults.lock().unwrap(),
            if cleanup == "forget" {
                ["rmdir", "forget"]
            } else {
                ["readdir", "releasedir"]
            }
        );
        assert_eq!(
            fs.lookups.load(std::sync::atomic::Ordering::Relaxed),
            fs.forgets.load(std::sync::atomic::Ordering::Relaxed)
        );
    }
}

#[test]
fn forceful_removal_preserves_failed_parent_walk_cleanup() {
    for code in ["EIO", "ENOENT"] {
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
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage,
            cancel: None,
            disappear_on: None,
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: false,
            fail_child_cleanup: None,
            cleanup_code: code,
            fail_walk_cleanup: true,
            root_attempts: 0.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        let error = fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/tree/missing/target",
            &FuseRemovePathOptions {
                force: true,
                ..Default::default()
            },
        ))
        .unwrap_err();
        assert!(error.starts_with(&format!("{code}:")), "{error}");
        assert!(error.contains("parent walk cleanup"));
    }
}

#[test]
fn removal_root_admission_preserves_cancellation_precedence() {
    for force in [false, true] {
        let storage = MemoryVfs::new();
        let cancel = safe_bash_rust::CancellationToken::new();
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage,
            cancel: Some(cancel.clone()),
            disappear_on: None,
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: true,
            fail_child_cleanup: None,
            cleanup_code: "EIO",
            fail_walk_cleanup: false,
            root_attempts: 4.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        let error = fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/target",
            &FuseRemovePathOptions {
                force,
                resolution: ResolveFusePathOptions {
                    operation: FuseOptions {
                        cancel: Some(&cancel),
                        ..Default::default()
                    },
                    ..Default::default()
                },
                ..Default::default()
            },
        ))
        .unwrap_err();
        assert!(error.starts_with("ECANCELED:"), "{error}");
    }
}

#[test]
fn recursive_mkdir_preserves_missing_walk_cleanup_without_creating_parents() {
    for code in ["EIO", "ENOENT"] {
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
        let fs = RacingRemoval {
            inner: storage.fuse(),
            storage: storage.clone(),
            cancel: None,
            disappear_on: None,
            injected_faults: Default::default(),
            sub: Default::default(),
            missing_root: false,
            fail_child_cleanup: None,
            cleanup_code: code,
            fail_walk_cleanup: true,
            root_attempts: 0.into(),
            lookups: 0.into(),
            forgets: 0.into(),
        };
        let error = fuse_async::block_on(mkdir_fuse_path(
            &fs,
            b"/tree/missing/child",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap_err();
        assert!(error.starts_with(&format!("{code}:")), "{error}");
        assert!(error.contains("parent walk cleanup"), "{error}");
        assert_eq!(fs.lookups.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(fs.forgets.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert!(!stat_fuse_path(&storage.fuse(), b"/tree/missing", &Default::default()).is_ok());
    }
}
