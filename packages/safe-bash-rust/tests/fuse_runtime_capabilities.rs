use safe_bash_rust::vfs::dirname_posix_path;
#[path = "support/fuse_async.rs"]
mod fuse_async;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::{MemoryVfs, VfsEntryKind};
use std::sync::{Arc, Mutex};

struct Provider {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    implicit: bool,
    snapshot_rmdir: bool,
    native: bool,
    refuse: bool,
    fail_cleanup: bool,
    cancel: Option<safe_bash_rust::CancellationToken>,
    contexts: Mutex<Vec<Arc<FuseRemovalContext>>>,
    materialized: Mutex<Vec<(Vec<u8>, u32)>>,
    native_calls: Mutex<usize>,
    atomic_calls: Mutex<usize>,
}
impl Provider {
    fn new(storage: &MemoryVfs) -> Self {
        Self {
            inner: storage.fuse(),
            implicit: false,
            snapshot_rmdir: false,
            native: false,
            refuse: false,
            fail_cleanup: false,
            cancel: None,
            contexts: Mutex::default(),
            materialized: Mutex::default(),
            native_calls: Mutex::default(),
            atomic_calls: Mutex::default(),
        }
    }
    fn observe(&self, options: &FuseOptions<'_>) {
        if let Some(context) = &options.removal {
            assert!(context.active());
            self.contexts.lock().unwrap().push(context.clone());
        }
    }
    fn capabilities(&self, mut stat: FuseStat) -> FuseStat {
        if stat.metadata.kind == VfsEntryKind::Directory {
            stat.implicit_directory = self.implicit;
            stat.snapshot_rmdir = self.snapshot_rmdir;
            stat.recursive_removal = self.native;
        }
        stat
    }
}
macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}
impl FuseFileSystem for Provider {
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
        self.observe(&options.operation);
        self.inner
            .getattr(ino, fh, options)
            .map(|stat| self.capabilities(stat))
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.observe(&options.operation);
        self.inner.access(ino, mask, options)
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        self.observe(options);
        self.inner.lookup(parent, name, options).map(|mut entry| {
            entry.stat = self.capabilities(entry.stat);
            entry
        })
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        for context in self.contexts.lock().unwrap().iter() {
            assert!(context.active());
        }
        self.inner.forget(ino, count)?;
        if self.fail_cleanup {
            Err("EIO: forget failed".into())
        } else {
            Ok(())
        }
    }
    fn mkdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        mode: Option<u32>,
        options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            if options.materialize {
                self.materialized
                    .lock()
                    .unwrap()
                    .push((name.to_vec(), mode.expect("materialization retains the observed mode")));
                let entry = self
                    .inner
                    .lookup(parent, name, &options.mutation.operation)?;
                Ok(FuseDirectoryCreation {
                    entry,
                    cleanup: None,
                    mode_restore: None,
                })
            } else {
                self.inner.mkdir(parent, name, Some(mode.unwrap_or(0o700)), options).await
            }
        })
    }
    fn remove_recursive<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.observe(&options.mutation.operation);
            *self.native_calls.lock().unwrap() += 1;
            if self.refuse {
                return Err("ENOTSUP: native removal refused".into());
            }
            if let Some(cancel) = &self.cancel {
                cancel.cancel();
                return options.mutation.operation.check();
            }
            self.inner.rmdir(parent, name, options).await.map(|_| ())
        })
    }
    fn remove_tree<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.observe(&options.mutation.operation);
            *self.atomic_calls.lock().unwrap() += 1;
            self.inner.remove_tree(parent, name, options).await
        })
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        self.observe(options);
        assert!(
            !self.native,
            "native removal must not fall back to enumeration"
        );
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
        self.observe(options);
        self.inner.readdir(ino, dh, offset, max_entries, options)
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            self.observe(&options.mutation.operation);
            self.inner.unlink(parent, name, options).await
        })
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            self.observe(&options.mutation.operation);
            self.inner.rmdir(parent, name, options).await
        })
    }
    delegate! {
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
    }
}

#[test]
fn recursive_mkdir_materializes_implicit_ancestors_using_observed_modes() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/child",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/parent",
        &FuseAttributes {
            mode: Some(0o750),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &storage.fuse(),
        b"/parent/child",
        &FuseAttributes {
            mode: Some(0o700),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &storage.fuse(),
        b"/parent/child",
        b"/alias",
        &Default::default(),
    ))
    .unwrap();
    let mut fs = Provider::new(&storage);
    fs.implicit = true;
    assert_eq!(
        fuse_async::block_on(mkdir_fuse_path(
            &fs,
            b"/alias",
            &FuseMkdirPathOptions {
                recursive: true,
                mode: Some(0o777),
                ..Default::default()
            }
        ))
        .unwrap(),
        None
    );
    assert_eq!(
        *fs.materialized.lock().unwrap(),
        vec![(b"parent".to_vec(), 0o750), (b"child".to_vec(), 0o700)]
    );
}

#[test]
fn recursive_removal_dispatches_native_operation_and_retires_its_invocation() {
    for outcome in ["success", "refusal", "cancel", "cleanup"] {
        let storage = MemoryVfs::new();
        run_fuse_future(mkdir_fuse_path(
            &storage.fuse(),
            b"/parent/child",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let mut fs = Provider::new(&storage);
        fs.native = true;
        fs.refuse = outcome == "refusal";
        fs.fail_cleanup = outcome == "cleanup";
        let cancel = safe_bash_rust::CancellationToken::new();
        if outcome == "cancel" {
            fs.cancel = Some(cancel.clone());
        }
        let result = fuse_async::block_on(remove_fuse_path(
            &fs,
            b"/parent/child",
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
        match outcome {
            "success" => result.unwrap(),
            "refusal" => assert!(result.unwrap_err().starts_with("ENOTSUP:")),
            "cancel" => assert!(result.unwrap_err().starts_with("ECANCELED:")),
            _ => assert!(result.unwrap_err().starts_with("EIO:")),
        }
        assert_eq!(*fs.native_calls.lock().unwrap(), 1);
        assert_eq!(*fs.atomic_calls.lock().unwrap(), 0);
        assert_eq!(
            stat_fuse_path(&storage.fuse(), b"/parent/child", &Default::default()).is_ok(),
            matches!(outcome, "refusal" | "cancel")
        );
        let contexts = fs.contexts.lock().unwrap();
        assert!(contexts.len() >= 5);
        assert!(
            contexts
                .iter()
                .all(|context| Arc::ptr_eq(context, &contexts[0]) && !context.active())
        );
    }
}

#[test]
fn fallback_removal_shares_one_context_and_separate_calls_get_fresh_contexts() {
    let storage = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &storage.fuse(),
        b"/parent/tree/sub",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = storage.fuse();
        let fixture_path = "/parent/tree/sub/file";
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
    let fs = Provider::new(&storage);
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/parent/tree",
        &FuseRemovePathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let first = {
        let mut contexts = fs.contexts.lock().unwrap();
        assert!(contexts.len() > 10);
        let first = contexts[0].clone();
        assert!(
            contexts
                .iter()
                .all(|context| Arc::ptr_eq(context, &first) && !context.active())
        );
        contexts.clear();
        first
    };
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/parent/missing/child",
        &FuseRemovePathOptions {
            force: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let contexts = fs.contexts.lock().unwrap();
    assert!(!contexts.is_empty());
    assert!(
        contexts
            .iter()
            .all(|context| !Arc::ptr_eq(context, &first) && !context.active())
    );
}

#[test]
fn revision_guarded_recursive_removal_stays_atomic_even_with_native_capability() {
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
    let mut fs = Provider::new(&storage);
    fs.native = true;
    let mut observed = resolve_fuse_path(&fs, b"/tree", &Default::default()).unwrap();
    let expected = observed.entry.stat.revision.clone();
    observed.forget().unwrap();
    fuse_async::block_on(remove_fuse_path(
        &fs,
        b"/tree",
        &FuseRemovePathOptions {
            recursive: true,
            expected,
            ..Default::default()
        },
    ))
    .unwrap();
    assert!(!stat_fuse_path(&storage.fuse(), b"/tree", &Default::default()).is_ok());
    assert_eq!(*fs.native_calls.lock().unwrap(), 0);
    assert_eq!(*fs.atomic_calls.lock().unwrap(), 1);
    assert!(
        fs.contexts
            .lock()
            .unwrap()
            .iter()
            .all(|context| !context.active())
    );
}


#[test]
fn mount_preserves_snapshot_rmdir_only_for_writable_routes() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};

    let storage = MemoryVfs::new();
    let mut provider = Provider::new(&storage);
    provider.snapshot_rmdir = true;
    let provider: Arc<dyn FuseFileSystem> = Arc::new(provider);
    let mount = MountFuse::new(vec![
        FuseMount { path: "/".into(), core: provider.clone(), read_only: false },
        FuseMount { path: "/readonly".into(), core: provider, read_only: true },
    ]).unwrap();
    assert!(mount.getattr(mount.root(), None, &Default::default()).unwrap().snapshot_rmdir);
    let mut readonly = resolve_fuse_path(&mount, b"/readonly", &Default::default()).unwrap();
    assert!(!readonly.entry.stat.snapshot_rmdir);
    assert!(!mount.getattr(readonly.entry.ino, None, &Default::default()).unwrap().snapshot_rmdir);
    readonly.forget().unwrap();
}


#[test]
fn mkdir_forwards_default_mode_through_mounts_to_the_owning_provider() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};

    let storage = MemoryVfs::new();
    let owner = Arc::new(Provider::new(&storage));
    let mount = MountFuse::new(vec![FuseMount {
        path: "/".into(), core: owner, read_only: false,
    }]).unwrap();
    for (name, mode, expected) in [
        (b"/default".as_slice(), None, 0o700),
        (b"/public", Some(0o777), 0o777),
        (b"/shared", Some(0o755), 0o755),
    ] {
        fuse_async::block_on(mkdir_fuse_path(&mount, name, &FuseMkdirPathOptions {
            mode, ..Default::default()
        })).unwrap();
        let mut entry = resolve_fuse_path(&mount, name, &Default::default()).unwrap();
        assert_eq!(entry.entry.stat.metadata.mode & 0o7777, expected);
        entry.forget().unwrap();
    }
    let leaf = storage.fuse();
    let entry = fuse_async::block_on(leaf.mkdir(leaf.root(), b"leaf", None, &Default::default())).unwrap();
    assert_eq!(entry.entry.stat.metadata.mode & 0o7777, 0o777);
    leaf.forget(entry.entry.ino, 1).unwrap();
}
