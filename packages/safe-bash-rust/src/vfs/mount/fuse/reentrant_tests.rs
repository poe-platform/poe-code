use super::*;
use crate::vfs::fuse_runtime::{mkdir_fuse_path, read_fuse_file, rename_fuse_path, symlink_fuse_path, write_fuse_file, FuseMkdirPathOptions};

type Callback = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
struct CallbackFuse {
    inner: crate::vfs::memory::MemoryFuse,
    callback: Mutex<Option<Callback>>,
    pending: Mutex<Option<(&'static str, crate::CancellationToken)>>,
    invalid_create: Mutex<Option<crate::CancellationToken>>,
}
impl CallbackFuse {
    fn call(&self, operation: &str) -> Result<(), String> {
        let callback = self.callback.lock().unwrap().clone();
        callback.map_or(Ok(()), |callback| callback(operation))
    }
}
impl CallbackFuse {
    async fn wait_for(&self, operation: &str, options: &FuseOptions<'_>) -> Result<(), String> {
        let wait = self
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(name, _)| *name == operation)
            .map(|(_, token)| token.clone());
        if let Some(wait) = wait {
            let mut ready = Box::pin(wait.cancelled());
            let mut cancel = options.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel
                    .as_mut()
                    .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
                {
                    return std::task::Poll::Ready(options.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            })
            .await?;
        }
        Ok(())
    }
}
macro_rules! forward_async {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty, $controls:expr;)*) => {$(
        fn $name<'a>(&'a self, $($arg: $ty),*) -> FuseFuture<'a, $ret> {
            Box::pin(async move {
                self.call(stringify!($name))?;
                self.wait_for(stringify!($name), $controls).await?;
                self.inner.$name($($arg),*).await
            })
        }
    )*};
}
macro_rules! forward {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret {
            self.call(stringify!($name))?;
            self.inner.$name($($arg),*)
        }
    )*};
}
impl FuseFileSystem for CallbackFuse {
    fn getxattr(
        &self,
        ino: FuseInode,
        name: &str,
        o: &FuseOptions<'_>,
    ) -> Result<Option<Vec<u8>>, String> {
        let size=self.inner.getattr(ino,None,&crate::vfs::fuse::FuseGetattrOptions { operation: o.clone(), expected: None })?.metadata.size;
        Ok((name == "user.size").then(||size.to_le_bytes().to_vec()))
    }
    fn listxattr(&self, ino: FuseInode, o: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        self.inner.getattr(ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: o.clone(), expected: None })?;
        Ok(vec!["user.size".into()])
    }
    fn ioctl(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        operation: &str,
        input: &[u8],
        o: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        if operation != "virtual.control" {
            return Err("ENOTSUP: unknown control".into());
        }
        let mut result = self.inner.read(ino, fh, 0, 4, o)?;
        result.extend_from_slice(input);
        Ok(result)
    }
    fn trash_put<'a>(
        &'a self,
        directory: FuseInode,
        name: &'a [u8],
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.call("trash_put")?;
            self.wait_for("trash_put", options).await?;
            self.inner.getattr(directory, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?;
            assert_eq!(name, b"file");
            Ok(())
        })
    }
    fn trash_list<'a>(
        &'a self,
        directory: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        Box::pin(async move {
            self.call("trash_list")?;
            self.wait_for("trash_list", options).await?;
            self.inner.getattr(directory, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?;
            Ok(vec![FuseTrashItem {
                item: "opaque:item".into(),
                path: "/display-only/file".into(),
                deletion_date: "2026-12-09T21:00:00".into(),
            }])
        })
    }
    fn trash_restore<'a>(
        &'a self,
        directory: FuseInode,
        item: &'a str,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.call("trash_restore")?;
            self.wait_for("trash_restore", options).await?;
            self.inner.getattr(directory, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None })?;
            assert_eq!(item, "opaque:item");
            Ok(())
        })
    }
    fn supports_atomic_observations(&self) -> bool { self.inner.supports_atomic_observations() }
    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> { self.inner.observe(condition) }

    fn publish<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        self.inner.publish(parent, name, source, options)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        self.call("release")?;
        if options.discard { self.call("discard_release")?; }
        self.inner.release(ino, fh, options)?;
        self.call("released")
    }
    fn root(&self) -> FuseInode {
        self.call("root").unwrap();
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            self.call("create")?;
            self.wait_for("create", &options.mutation.operation).await?;
            let mut created = self.inner.create(parent, name, options).await?;
            if let Some(gate) = self.invalid_create.lock().unwrap().clone() {
                created.entry.boundary = Some(FuseInode {
                    scope: created.entry.ino.scope,
                    id: u64::MAX,
                });
                created.cleanup = created.cleanup.map(|inner| {
                    Arc::new(DelayedCleanup { gate, inner }) as Arc<dyn FuseTreeCleanup>
                });
            }
            Ok(created)
        })
    }
    forward_async! {
        create_anonymous(parent: FuseInode, mode: u32, options: &'a FuseOptions<'a>) -> FuseCreatedEntry, options;
        prepare_tree_cleanup(parent: FuseInode, name: &'a [u8], ino: FuseInode, options: &'a FuseMutationOptions<'a>) -> Arc<dyn FuseTreeCleanup>, &options.operation;
        remove_recursive(parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> (), &options.mutation.operation;
        remove_tree(parent: FuseInode, name: &'a [u8], options: &'a FuseTreeRemoveOptions<'a>) -> (), &options.mutation.operation;
        publish_symlink(parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FusePublicationOptions<'a>) -> FuseEntry, &options.mutation.operation;
        unlink(parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> Option<FuseRemovalReceipt>, &options.mutation.operation;
        rmdir(parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> Option<FuseRemovalReceipt>, &options.mutation.operation;
        symlink(parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FuseMutationOptions<'a>) -> FuseEntry, &options.operation;
        rename(parent: FuseInode, name: &'a [u8], destination: FuseInode, new_name: &'a [u8], options: &'a FuseRenameOptions<'a>) -> (), &options.mutation.operation;
        link(ino: FuseInode, parent: FuseInode, name: &'a [u8], options: &'a FuseLinkOptions<'a>) -> FuseEntry, &options.mutation.operation;
        setattr(ino: FuseInode, changes: &'a FuseAttributes, fh: Option<FuseFileHandle>, options: &'a FuseSetattrOptions<'a>) -> FuseStat, &options.mutation.operation;
        open(ino: FuseInode, open: &'a FuseOpenOptions, options: &'a FuseMutationOptions<'a>) -> FuseFileHandle, &options.operation;
        mkdir(parent: FuseInode, name: &'a [u8], mode: Option<u32>, options: &'a FuseMkdirOptions<'a>) -> FuseDirectoryCreation, &options.mutation.operation;
    }
    forward! {
        same_inode(ino: FuseInode, other: FuseInode, options: &FuseOptions<'_>) -> Result<Option<bool>, String>;
        storage_identity(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Option<FuseStorageIdentity>, String>;
        check_entries(options: &FuseMutationOptions<'_>) -> Result<(), String>;
        check_tree_cleanup(cleanup: &Arc<dyn FuseTreeCleanup>, ino: FuseInode, options: &FuseOptions<'_>) -> Result<(), String>;
        lookup(parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &crate::vfs::fuse::FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        flush(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<(), String>;
        fsync(ino: FuseInode, fh: FuseFileHandle, data_only: bool, options: &FuseOptions<'_>) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, maximum: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

fn fixture() -> (Arc<MountFuse>, Arc<CallbackFuse>) {
    let storage = crate::MemoryVfs::new();
    let backing = storage.fuse();
    let recursive = FuseMkdirPathOptions { recursive: true, ..Default::default() };
    for dir in [b"/dir/empty".as_slice(), b"/guard"] {
        fuse_async::block_on(mkdir_fuse_path(&backing, dir, &recursive)).unwrap();
    }
    fuse_async::block_on(write_fuse_file(&backing, b"/dir/file", b"data", &Default::default())).unwrap();
    fuse_async::block_on(symlink_fuse_path(&backing, b"target", b"/dir/link", &Default::default())).unwrap();
    let core = Arc::new(CallbackFuse {
        inner: storage.fuse(),
        callback: Mutex::new(None),
        pending: Mutex::new(None),
        invalid_create: Mutex::new(None),
    });
    let fs = Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: core.clone(),
            read_only: false,
        }])
        .unwrap(),
    );
    (fs, core)
}

#[test]
fn conditional_setattr_rechecks_each_store_after_backing_reentry() {
    use crate::vfs::fuse_runtime::{resolve_fuse_path, stat_fuse_path};

    for replace_outer in [false, true] {
        let root = crate::MemoryVfs::new();
        crate::shell::fixtures::seed_directory(&root, "/top").unwrap();
        let storage = crate::MemoryVfs::new();
        crate::shell::fixtures::seed_file(&storage, "/d/file", b"keep").unwrap();
        let core = Arc::new(CallbackFuse {
            inner: storage.fuse(),
            callback: Mutex::new(None),
            pending: Mutex::new(None),
            invalid_create: Mutex::new(None),
        });
        let fs = Arc::new(MountFuse::new(vec![
            FuseMount { path: "/".into(), core: Arc::new(root.fuse()), read_only: false },
            FuseMount { path: "/top/m".into(), core: core.clone(), read_only: false },
        ]).unwrap());
        let mut target = resolve_fuse_path(&*fs, b"/top/m/d/file", &Default::default()).unwrap();
        let initial_mode = target.entry.stat.metadata.mode;
        let replaced = if replace_outer { root.clone() } else { storage.clone() };
        let path = if replace_outer { b"/top".as_slice() } else { b"/d" };
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
            if operation != "setattr" { return Ok(()); }
            assert!(weak.upgrade().unwrap().state.try_lock().is_ok());
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            fuse_async::block_on(rename_fuse_path(
                &replaced.fuse(), path, b"/original", false, &Default::default(),
            )).unwrap();
            crate::shell::fixtures::seed_directory(&replaced, std::str::from_utf8(path).unwrap()).unwrap();
            Ok(())
        }));
        let error = fuse_async::block_on(fs.setattr(
            target.entry.ino,
            &FuseAttributes { mode: Some(0o777), ..Default::default() },
            None,
            &FuseSetattrOptions {
                mutation: FuseMutationOptions { ancestors: &target.ancestors, ..Default::default() },
                expected: target.entry.stat.revision.clone(),
            },
        )).unwrap_err();
        assert!(error.starts_with("EAGAIN:"), "{error}");
        assert!(core.callback.lock().unwrap().is_none());
        let retained_path = if replace_outer { b"/d/file".as_slice() } else { b"/original/file" };
        assert_eq!(stat_fuse_path(&storage.fuse(), retained_path, &Default::default()).unwrap().metadata.mode, initial_mode);
        assert_eq!(fuse_async::block_on(read_fuse_file(&storage.fuse(), retained_path, &Default::default())).unwrap(), b"keep");
        target.forget().unwrap();
    }
}

#[test]
fn inode_callbacks_can_forget_their_inputs_and_destroy_drains_them() {
    for operation in ["lookup", "access", "readlink"] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let link = fs.lookup(dir.ino, b"link", &Default::default()).unwrap();
        let ino = if operation == "lookup" {
            dir.ino
        } else {
            link.ino
        };
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            if fs.state.try_lock().is_err() {
                return Err(format!("EIO: {operation} called backing under mount lock"));
            }
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            fs.forget(ino, 1).unwrap();
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        match operation {
            "lookup" => {
                fs.lookup(ino, b"link", &Default::default()).unwrap();
            }
            "access" => {
                fs.access(ino, 0, &Default::default()).unwrap();
            }
            _ => assert_eq!(fs.readlink(ino, &Default::default()).unwrap(), b"target"),
        }
        assert!(core.callback.lock().unwrap().is_none());
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
}

#[derive(Debug)]
struct PanicRestore;
impl FuseModeRestore for PanicRestore {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move { panic!("backing restore panicked") })
    }
}
#[test]
fn panicking_destruction_settles_later_destroyers() {
    let (fs, _) = fixture();
    let _lease = fs.own_restore(1, Arc::new(PanicRestore), None);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut destruction = fs.destroy();
            let _ = destruction.as_mut().poll(&mut cx);
        }))
        .is_err()
    );
    let mut destruction = fs.destroy();
    assert!(matches!(destruction.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Err(reason)) if reason.starts_with("EIO:")));
}

#[test]
fn deferred_forget_failure_keeps_the_operation_error_and_reaches_destroy() {
    let (fs, core) = fixture();
    let entry = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let weak = Arc::downgrade(&fs);
    *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
        let fs = weak.upgrade().unwrap();
        assert!(fs.state.try_lock().is_ok());
        match name {
            "readlink" => {
                fs.forget(entry.ino, 1).unwrap();
                Err("EIO: primary read failure".into())
            }
            "forget" => Err("EIO: deferred forget failed".into()),
            _ => Ok(()),
        }
    }));
    assert_eq!(
        fs.readlink(entry.ino, &Default::default()),
        Err("EIO: primary read failure".into())
    );
    *core.callback.lock().unwrap() = None;
    let mut destruction = fs.destroy();
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(matches!(destruction.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Err(reason)) if reason == "EIO: deferred forget failed"));
}

#[test]
fn panicking_deferred_retirement_does_not_strand_destroy() {
    let (fs, core) = fixture();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let entry = fs.lookup(dir.ino, b"link", &Default::default()).unwrap();
    let weak = Arc::downgrade(&fs);
    let weak_core = Arc::downgrade(&core);
    *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
        match name {
            "readlink" => weak.upgrade().unwrap().forget(entry.ino, 1).unwrap(),
            "forget" => {
                *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
                panic!("backing forget panicked");
            }
            _ => (),
        }
        Ok(())
    }));
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            fs.readlink(entry.ino, &Default::default()).unwrap();
        }))
        .is_err()
    );
    let mut destruction = fs.destroy();
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(matches!(destruction.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Err(reason)) if reason.starts_with("EIO:")));
}

#[test]
fn explicit_retirement_callbacks_can_reenter_and_destroy_waits() {
    for operation in ["forget", "release", "releasedir"] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
        let fh = if operation == "release" {
            Some(
                fuse_async::block_on(fs.open(
                    dir.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                ))
                .unwrap(),
            )
        } else {
            None
        };
        if operation == "forget" {
            fs.releasedir(dir.ino, dh).unwrap();
        }
        let weak = Arc::downgrade(&fs);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            assert!(fs.state.try_lock().is_ok());
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        match operation {
            "forget" => fs.forget(dir.ino, 1).unwrap(),
            "release" => fs.release(dir.ino, fh.unwrap(), &Default::default()).unwrap(),
            _ => fs.releasedir(dir.ino, dh).unwrap(),
        }
        *core.callback.lock().unwrap() = None;
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
}

#[test]
fn retirement_revokes_the_last_public_inode_reference_before_backing_cleanup() {
    for operation in ["release", "releasedir"] {
        let (fs, core) = fixture();
        let entry = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let fh = if operation == "release" {
            Some(
                fuse_async::block_on(fs.open(
                    entry.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                ))
                .unwrap(),
            )
        } else {
            None
        };
        let dh = if operation == "releasedir" {
            Some(fs.opendir(entry.ino, &Default::default()).unwrap())
        } else {
            None
        };
        fs.forget(entry.ino, 1).unwrap();
        let weak = Arc::downgrade(&fs);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            match fs.getattr(entry.ino, None, &Default::default()) {
                Err(reason) if reason.starts_with("EBADF:") => Ok(()),
                _ => Err("EIO: retired inode admitted a new operation".into()),
            }
        }));
        if let Some(fh) = fh {
            fs.release(entry.ino, fh, &Default::default()).unwrap();
        }
        if let Some(dh) = dh {
            fs.releasedir(entry.ino, dh).unwrap();
        }
        assert!(
            fs.getattr(entry.ino, None, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
    }
}

#[test]
fn file_callbacks_can_retire_their_handle_without_interrupting_admitted_io() {
    for operation in [
        "getattr",
        "file_info",
        "seek_end",
        "probe_read",
        "read",
        "write",
        "append",
        "flush",
        "fsync",
    ] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let entry = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
        let fh = fuse_async::block_on(fs.open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::ReadWrite,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            if fs.state.try_lock().is_err() {
                return Err(format!("EIO: {operation} called backing under mount lock"));
            }
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            fs.release(entry.ino, fh, &Default::default()).unwrap();
            fs.forget(entry.ino, 1).unwrap();
            assert!(
                fs.getattr(entry.ino, None, &Default::default())
                    .unwrap_err()
                    .starts_with("EBADF:")
            );
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        let options = FuseOptions::default();
        match operation {
            "getattr" => fs.getattr(entry.ino, Some(fh), &crate::vfs::fuse::FuseGetattrOptions { operation: options.clone(), expected: None }).map(|_| ()),
            "file_info" => fs.file_info(entry.ino, fh, &options).map(|_| ()),
            "seek_end" => fs.seek_end(entry.ino, fh, &options).map(|_| ()),
            "probe_read" => fs.probe_read(entry.ino, fh, &options).map(|_| ()),
            "read" => fs
                .read(entry.ino, fh, 0, 4, &options)
                .map(|bytes| assert_eq!(bytes, b"data")),
            "write" => fs
                .write(entry.ino, fh, 0, b"x", &FuseMutationOptions { operation: options.clone(), ..Default::default() })
                .map(|count| assert_eq!(count, 1)),
            "append" => fs
                .append(entry.ino, fh, b"x", &FuseMutationOptions { operation: options.clone(), ..Default::default() })
                .map(|result| assert_eq!(result.count, 1)),
            "flush" => fs.flush(entry.ino, fh, &options),
            _ => fs.fsync(entry.ino, fh, false, &options),
        }
        .unwrap();
        assert!(core.callback.lock().unwrap().is_none());
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
}

#[test]
fn acquisition_and_directory_callbacks_retain_their_inputs_until_completion() {
    for operation in ["open", "opendir", "readdir"] {
        let (fs, core) = fixture();
        let entry = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let dh = if operation == "readdir" {
            Some(fs.opendir(entry.ino, &Default::default()).unwrap())
        } else {
            None
        };
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            if fs.state.try_lock().is_err() {
                return Err(format!("EIO: {operation} called backing under mount lock"));
            }
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            if let Some(dh) = dh {
                fs.releasedir(entry.ino, dh).unwrap();
            }
            fs.forget(entry.ino, 1).unwrap();
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        let result = match operation {
            "open" => fuse_async::block_on(fs.open(
                entry.ino,
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            ))
            .map(|_| ()),
            "opendir" => fs.opendir(entry.ino, &Default::default()).map(|_| ()),
            _ => fs
                .readdir(entry.ino, dh.unwrap(), 0, 10, &Default::default())
                .map(|page| assert!(page.entries.iter().any(|entry| entry.name == b"file"))),
        };
        if operation == "open" {
            assert!(result.unwrap_err().starts_with("EBADF:"));
        } else {
            result.unwrap();
        }
        assert!(core.callback.lock().unwrap().is_none());
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
}

#[test]
fn failed_deferred_release_preserves_other_handle_cleanup() {
    use std::sync::atomic::AtomicUsize;
    for panic in [false, true] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let entry = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
        let options = FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let first =
            fuse_async::block_on(fs.open(entry.ino, &options, &Default::default())).unwrap();
        let second =
            fuse_async::block_on(fs.open(entry.ino, &options, &Default::default())).unwrap();
        let released = Arc::new(AtomicUsize::new(0));
        let count = released.clone();
        let weak = Arc::downgrade(&fs);
        *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
            match operation {
                "read" => {
                    let fs = weak.upgrade().unwrap();
                    fs.release(entry.ino, first, &Default::default()).unwrap();
                    fs.release(entry.ino, second, &Default::default()).unwrap();
                    fs.forget(entry.ino, 1).unwrap();
                }
                "released" if count.fetch_add(1, Ordering::Relaxed) == 1 => {
                    if panic {
                        panic!("first backing release panicked");
                    }
                    return Err("EIO: first backing release failed".into());
                }
                _ => (),
            }
            Ok(())
        }));
        let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            fs.read(entry.ino, first, 0, 4, &Default::default())
                .unwrap()
        }));
        if panic {
            assert!(read.is_err());
        } else {
            assert_eq!(read.unwrap(), b"data");
        }
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(
            matches!(destruction.as_mut().poll(&mut cx), std::task::Poll::Ready(Err(reason)) if reason.starts_with("EIO:"))
        );
        assert_eq!(
            released.load(Ordering::Relaxed),
            2,
            "both borrowed and unborrowed handles must retire"
        );
    }
}

#[test]
fn publication_does_not_retain_unrelated_directory_handles() {
    use std::sync::atomic::AtomicUsize;
    struct Source {
        fs: Arc<MountFuse>,
        ino: FuseInode,
        released: Arc<AtomicUsize>,
        done: bool,
    }
    impl FuseByteSource for Source {
        fn poll_next(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            if self.done {
                return std::task::Poll::Ready(None);
            }
            self.done = true;
            std::task::Poll::Ready(Some((|| {
                for count in 1..=3 {
                    let dh = self.fs.opendir(self.ino, &Default::default())?;
                    self.fs.releasedir(self.ino, dh)?;
                    if self.released.load(Ordering::Relaxed) != count {
                        return Err(
                            "EIO: publication retained an unrelated directory handle".into()
                        );
                    }
                }
                Ok(b"done".to_vec())
            })()))
        }
        fn poll_close(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), String>> {
            std::task::Poll::Ready(Ok(()))
        }
    }
    let (fs, core) = fixture();
    let entry = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let released = Arc::new(AtomicUsize::new(0));
    let count = released.clone();
    *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
        if operation == "releasedir" {
            count.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }));
    let options = FusePublicationOptions::default();
    let mut publication = fs.publish(
        entry.ino,
        b"output",
        Box::new(Source {
            fs: fs.clone(),
            ino: entry.ino,
            released,
            done: false,
        }),
        &options,
    );
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(matches!(
        publication.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Ok(_))
    ));
}

#[test]
fn reading_one_handle_does_not_retain_other_handles_on_the_same_inode() {
    use std::sync::atomic::AtomicUsize;
    let (fs, core) = fixture();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let entry = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let fh = fuse_async::block_on(fs.open(entry.ino, &open, &Default::default())).unwrap();
    let released = Arc::new(AtomicUsize::new(0));
    let count = released.clone();
    let weak = Arc::downgrade(&fs);
    *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
        if operation == "released" {
            count.fetch_add(1, Ordering::Relaxed);
        }
        if operation == "read" {
            let fs = weak.upgrade().unwrap();
            for expected in 1..=3 {
                let other = fuse_async::block_on(fs.open(entry.ino, &open, &Default::default()))?;
                fs.release(entry.ino, other, &Default::default())?;
                if count.load(Ordering::Relaxed) != expected {
                    return Err("EIO: read retained an unrelated file handle".into());
                }
            }
        }
        Ok(())
    }));
    assert_eq!(
        fs.read(entry.ino, fh, 0, 4, &Default::default()).unwrap(),
        b"data"
    );
    assert_eq!(released.load(Ordering::Relaxed), 3);
    fs.release(entry.ino, fh, &Default::default()).unwrap();
}

#[test]
fn mutations_retain_inputs_and_guards_across_reentrant_callbacks() {
    for operation in [
        "check_entries",
        "create_anonymous",
        "prepare_tree_cleanup",
        "check_tree_cleanup",
        "remove_recursive",
        "remove_tree",
        "publish_symlink",
        "create",
        "mkdir",
        "unlink",
        "rmdir",
        "symlink",
        "rename",
        "link",
        "setattr",
    ] {
        let (fs, core) = fixture();
        let parent = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let guard = fs.lookup(fs.root(), b"guard", &Default::default()).unwrap();
        let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
        let empty = fs
            .lookup(parent.ino, b"empty", &Default::default())
            .unwrap();
        let revision = empty.stat.revision.clone().unwrap();
        if !["prepare_tree_cleanup", "check_tree_cleanup"].contains(&operation) {
            fs.forget(empty.ino, 1).unwrap();
        }
        let entries = [FuseEntryBinding {
            parent: guard.ino,
            name: b"absent".to_vec(),
            expected: None,
        }];
        let ancestors = [FuseAncestorBinding {
            parent: fs.root(),
            name: b"guard".to_vec(),
            ino: guard.ino,
        }];
        let mutation = FuseMutationOptions {
            entries: &entries,
            ancestors: &ancestors,
            ..Default::default()
        };
        let cleanup = if operation == "check_tree_cleanup" {
            Some(
                fuse_async::block_on(fs.prepare_tree_cleanup(
                    parent.ino,
                    b"empty",
                    empty.ino,
                    &Default::default(),
                ))
                .unwrap(),
            )
        } else {
            None
        };
        let fh = if operation == "setattr" {
            Some(
                fuse_async::block_on(fs.open(
                    file.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::ReadWrite,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                ))
                .unwrap(),
            )
        } else {
            None
        };
        let mut forgotten = vec![parent.ino, guard.ino];
        if ["prepare_tree_cleanup", "check_tree_cleanup"].contains(&operation) {
            forgotten.push(empty.ino);
        }
        if ["link", "setattr"].contains(&operation) {
            forgotten.push(file.ino);
        }
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation {
                return Ok(());
            }
            let fs = weak.upgrade().unwrap();
            if fs.state.try_lock().is_err() {
                return Err(format!("EIO: {operation} called backing under mount lock"));
            }
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            if let Some(fh) = fh {
                fs.release(file.ino, fh, &Default::default()).unwrap();
            }
            for ino in &forgotten {
                fs.forget(*ino, 1).unwrap();
            }
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        let result = match operation {
            "check_entries" => fs.check_entries(&mutation),
            "create_anonymous" => {
                fuse_async::block_on(fs.create_anonymous(parent.ino, 0o600, &Default::default()))
                    .map(|_| ())
            }
            "prepare_tree_cleanup" => fuse_async::block_on(
                fs.prepare_tree_cleanup(parent.ino, b"empty", empty.ino, &mutation),
            )
            .and_then(|lease| fuse_async::block_on(lease.close())),
            "check_tree_cleanup" => {
                fs.check_tree_cleanup(cleanup.as_ref().unwrap(), empty.ino, &Default::default())
            }
            "remove_recursive" => fuse_async::block_on(fs.remove_recursive(
                parent.ino,
                b"file",
                &FuseRemoveOptions {
                    mutation,
                    ..Default::default()
                },
            )),
            "remove_tree" => fuse_async::block_on(fs.remove_tree(
                parent.ino,
                b"empty",
                &FuseTreeRemoveOptions {
                    mutation,
                    expected: revision,
                },
            )),
            "publish_symlink" => fuse_async::block_on(fs.publish_symlink(
                parent.ino,
                b"new",
                b"file",
                &FusePublicationOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            "create" => fuse_async::block_on(fs.create(
                parent.ino,
                b"new",
                &FuseCreateOptions {
                    mutation,
                    flag: FuseCreateFlag::WriteExclusive,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            "mkdir" => fuse_async::block_on(fs.mkdir(
                parent.ino,
                b"new",
                Some(0o755),
                &FuseMkdirOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            "unlink" => fuse_async::block_on(fs.unlink(
                parent.ino,
                b"file",
                &FuseRemoveOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            "rmdir" => fuse_async::block_on(fs.rmdir(
                parent.ino,
                b"empty",
                &FuseRemoveOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            "symlink" => {
                fuse_async::block_on(fs.symlink(parent.ino, b"new", b"file", &mutation)).map(|_| ())
            }
            "rename" => fuse_async::block_on(fs.rename(
                parent.ino,
                b"file",
                parent.ino,
                b"moved",
                &FuseRenameOptions {
                    mutation,
                    ..Default::default()
                },
            )),
            "link" => fuse_async::block_on(fs.link(
                file.ino,
                parent.ino,
                b"alias",
                &FuseLinkOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
            _ => fuse_async::block_on(fs.setattr(
                file.ino,
                &FuseAttributes {
                    mode: Some(0o600),
                    ..Default::default()
                },
                fh,
                &FuseSetattrOptions {
                    mutation,
                    ..Default::default()
                },
            ))
            .map(|_| ()),
        };
        if operation == "remove_recursive" {
            assert_eq!(result, Err("ENOTSUP: recursive removal unavailable".into()));
        } else if ["check_entries", "check_tree_cleanup"].contains(&operation) {
            result.unwrap_or_else(|reason| panic!("{operation}: {reason}"));
        } else {
            assert!(result.unwrap_err().starts_with("EBADF:"), "{operation}");
        }
        if let Some(cleanup) = cleanup {
            fuse_async::block_on(cleanup.close()).unwrap();
        }
        assert!(core.callback.lock().unwrap().is_none());
        let mut destruction = fs.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(matches!(
            destruction.as_mut().poll(&mut cx),
            std::task::Poll::Ready(Ok(()))
        ));
    }
}

#[test]
fn mounted_root_accessor_runs_outside_state_lock() {
    let (_, core) = fixture();
    let fs = Arc::new(
        MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(crate::MemoryVfs::new().fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt".into(),
                core: core.clone(),
                read_only: false,
            },
        ])
        .unwrap(),
    );
    let locked = Arc::new(AtomicBool::new(false));
    let observed = locked.clone();
    let weak = Arc::downgrade(&fs);
    *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
        if operation == "root" && weak.upgrade().unwrap().state.try_lock().is_err() {
            observed.store(true, Ordering::Relaxed);
        }
        Ok(())
    }));
    fs.lookup(fs.root(), b"mnt", &Default::default()).unwrap();
    assert!(
        !locked.load(Ordering::Relaxed),
        "root accessor ran under mount state lock"
    );
}

#[test]
fn pending_directory_creation_retains_inputs_and_observes_destruction() {
    let (fs, core) = fixture();
    let parent = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    *core.pending.lock().unwrap() = Some(("mkdir", crate::CancellationToken::new()));
    let options = FuseMkdirOptions::default();
    let mut creation = fs.mkdir(parent.ino, b"new", Some(0o700), &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(creation.as_mut().poll(&mut cx).is_pending());
    fs.forget(parent.ino, 1).unwrap();
    let mut destruction = fs.destroy();
    assert!(destruction.as_mut().poll(&mut cx).is_pending());
    assert!(matches!(creation.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Err(reason)) if reason.starts_with("EBADF:")));
    assert!(matches!(
        destruction.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Ok(()))
    ));
    let dir = core
        .inner
        .lookup(core.inner.root(), b"dir", &Default::default())
        .unwrap();
    assert!(
        core.inner
            .lookup(dir.ino, b"new", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    core.inner.forget(dir.ino, 1).unwrap();
}

#[test]
fn pending_mutations_keep_inputs_until_destroy_cancels_backing_work() {
    struct WakeCount(std::sync::atomic::AtomicUsize);
    impl std::task::Wake for WakeCount {
        fn wake(self: Arc<Self>) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }
    for drop_pending in [false, true] {
        for operation in [
            "open",
            "create",
            "create_anonymous",
            "prepare_tree_cleanup",
            "setattr",
            "symlink",
            "link",
            "rename",
            "unlink",
            "rmdir",
            "remove_recursive",
            "remove_tree",
            "publish_symlink",
        ] {
            let (fs, core) = fixture();
            let parent = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
            let empty = fs
                .lookup(parent.ino, b"empty", &Default::default())
                .unwrap();
            let fh = if operation == "setattr" {
                Some(
                    fuse_async::block_on(fs.open(
                        file.ino,
                        &FuseOpenOptions {
                            access: FuseAccess::ReadWrite,
                            synchronization: None,
                            write_operation: None,
                            special: None,
                        },
                        &Default::default(),
                    ))
                    .unwrap(),
                )
            } else {
                None
            };
            *core.pending.lock().unwrap() = Some((operation, crate::CancellationToken::new()));
            let mut pending: FuseFuture<'_, ()> = Box::pin(async {
                match operation {
                    "open" => fs
                        .open(
                            file.ino,
                            &FuseOpenOptions {
                                access: FuseAccess::Read,
                                synchronization: None,
                                write_operation: None,
                                special: None,
                            },
                            &Default::default(),
                        )
                        .await
                        .map(|_| ()),
                    "create" => fs
                        .create(parent.ino, b"new", &Default::default())
                        .await
                        .map(|_| ()),
                    "create_anonymous" => fs
                        .create_anonymous(parent.ino, 0o600, &Default::default())
                        .await
                        .map(|_| ()),
                    "prepare_tree_cleanup" => fs
                        .prepare_tree_cleanup(parent.ino, b"empty", empty.ino, &Default::default())
                        .await
                        .map(|_| ()),
                    "setattr" => fs
                        .setattr(
                            file.ino,
                            &FuseAttributes {
                                mode: Some(0o600),
                                ..Default::default()
                            },
                            fh,
                            &Default::default(),
                        )
                        .await
                        .map(|_| ()),
                    "symlink" => fs
                        .symlink(parent.ino, b"new", b"file", &Default::default())
                        .await
                        .map(|_| ()),
                    "link" => fs
                        .link(file.ino, parent.ino, b"new", &Default::default())
                        .await
                        .map(|_| ()),
                    "rename" => {
                        fs.rename(parent.ino, b"file", parent.ino, b"new", &Default::default())
                            .await
                    }
                    "unlink" => fs
                        .unlink(parent.ino, b"file", &Default::default())
                        .await
                        .map(|_| ()),
                    "rmdir" => fs
                        .rmdir(parent.ino, b"empty", &Default::default())
                        .await
                        .map(|_| ()),
                    "remove_recursive" => {
                        fs.remove_recursive(parent.ino, b"empty", &Default::default())
                            .await
                    }
                    "remove_tree" => {
                        fs.remove_tree(
                            parent.ino,
                            b"empty",
                            &FuseTreeRemoveOptions {
                                mutation: Default::default(),
                                expected: empty.stat.revision.clone().unwrap(),
                            },
                        )
                        .await
                    }
                    _ => fs
                        .publish_symlink(parent.ino, b"new", b"file", &Default::default())
                        .await
                        .map(|_| ()),
                }
            });
            let wakes = Arc::new(WakeCount(std::sync::atomic::AtomicUsize::new(0)));
            let waker = std::task::Waker::from(wakes.clone());
            let mut cx = std::task::Context::from_waker(&waker);
            assert!(pending.as_mut().poll(&mut cx).is_pending(), "{operation}");
            if let Some(fh) = fh {
                fs.release(file.ino, fh, &Default::default()).unwrap();
            }
            for ino in [parent.ino, file.ino, empty.ino] {
                fs.forget(ino, 1).unwrap();
            }
            if drop_pending {
                drop(pending);
            } else {
                let mut destruction = fs.destroy();
                assert!(
                    destruction.as_mut().poll(&mut cx).is_pending(),
                    "{operation}"
                );
                assert!(wakes.0.load(Ordering::Relaxed) > 0, "{operation}");
                assert!(
                    matches!(pending.as_mut().poll(&mut cx), std::task::Poll::Ready(Err(reason)) if reason.starts_with("EBADF:")),
                    "{operation}"
                );
                assert!(
                    matches!(
                        destruction.as_mut().poll(&mut cx),
                        std::task::Poll::Ready(Ok(()))
                    ),
                    "{operation}"
                );
            }
            let mut destruction = fs.destroy();
            assert!(
                matches!(
                    destruction.as_mut().poll(&mut cx),
                    std::task::Poll::Ready(Ok(()))
                ),
                "{operation}"
            );
            let parent = core
                .inner
                .lookup(core.inner.root(), b"dir", &Default::default())
                .unwrap();
            assert!(
                core.inner
                    .lookup(parent.ino, b"new", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
            let file = core
                .inner
                .lookup(parent.ino, b"file", &Default::default())
                .unwrap();
            assert_ne!(file.stat.metadata.mode & 0o7777, 0o600);
            core.inner.forget(file.ino, 1).unwrap();
            core.inner.forget(parent.ino, 1).unwrap();
        }
    }
}

#[test]
fn caller_cancellation_is_visible_inside_a_backing_open_poll() {
    let (fs, core) = fixture();
    let parent = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
    let cancel = crate::CancellationToken::new();
    let caller = cancel.clone();
    *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
        if name == "open" {
            caller.cancel();
        }
        Ok(())
    }));
    let result = fuse_async::block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &FuseMutationOptions { operation: FuseOptions {
            cancel: Some(&cancel),
            check: None,
            removal: None,
        }, ..Default::default() },
    ));
    assert!(result.unwrap_err().starts_with("ECANCELED:"));
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn caller_cancellation_is_visible_inside_a_backing_mkdir_poll() {
    let (fs, core) = fixture();
    let cancel = crate::CancellationToken::new();
    let caller = cancel.clone();
    *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
        if name == "mkdir" {
            caller.cancel();
        }
        Ok(())
    }));
    let result = fuse_async::block_on(fs.mkdir(
        fs.root(),
        b"new",
        Some(0o700),
        &FuseMkdirOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    check: None,
                    removal: None,
                },
                ..Default::default()
            },
            ..Default::default()
        },
    ));
    assert!(result.err().unwrap().starts_with("ECANCELED:"));
    assert!(
        core.inner
            .lookup(core.inner.root(), b"new", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn caller_cancellation_inside_source_poll_prevents_publication() {
    struct CancellingSource(crate::CancellationToken);
    impl FuseByteSource for CancellingSource {
        fn poll_next(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            self.0.cancel();
            std::task::Poll::Ready(None)
        }
        fn poll_close(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), String>> {
            std::task::Poll::Ready(Ok(()))
        }
    }
    let (fs, core) = fixture();
    let cancel = crate::CancellationToken::new();
    let result = fuse_async::block_on(fs.publish(
        fs.root(),
        b"new",
        Box::new(CancellingSource(cancel.clone())),
        &FusePublicationOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&cancel),
                    check: None,
                    removal: None,
                },
                ..Default::default()
            },
            ..Default::default()
        },
    ));
    assert!(result.err().unwrap().starts_with("ECANCELED:"));
    assert!(
        core.inner
            .lookup(core.inner.root(), b"new", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn caller_admission_revocation_during_source_read_or_close_prevents_publication() {
    use std::cell::Cell;
    use std::task::{Context, Poll};
    struct Source<'a> {
        revoked: &'a Cell<bool>,
        closed: &'a Cell<usize>,
        polls: &'a Cell<usize>,
        revoke_on_close: bool,
    }
    impl FuseByteSource for Source<'_> {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
            self.polls.set(self.polls.get() + 1);
            if self.polls.get() == 1 {
                if !self.revoke_on_close { self.revoked.set(true); }
                Poll::Ready(Some(Ok(b"new contents".to_vec())))
            } else {
                Poll::Ready(None)
            }
        }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
            self.closed.set(self.closed.get() + 1);
            if self.revoke_on_close { self.revoked.set(true); }
            Poll::Ready(Ok(()))
        }
    }
    for revoke_on_close in [false, true] {
        let (fs, core) = fixture();
        let revoked = Cell::new(false);
        let closed = Cell::new(0);
        let polls = Cell::new(0);
        let check = || if revoked.get() { Err("EINTR: publication ownership revoked".to_owned()) } else { Ok(()) };
        let result = fuse_async::block_on(fs.publish(
            fs.root(),
            b"new",
            Box::new(Source { revoked: &revoked, closed: &closed, polls: &polls, revoke_on_close }),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    operation: FuseOptions { check: Some(&check), ..Default::default() },
                    ..Default::default()
                },
                ..Default::default()
            },
        ));
        assert_eq!(result.unwrap_err(), "EINTR: publication ownership revoked");
        assert_eq!(polls.get(), if revoke_on_close { 2 } else { 1 });
        assert_eq!(closed.get(), 1);
        assert!(core.inner.lookup(core.inner.root(), b"new", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

struct DelayedCleanup {
    gate: crate::CancellationToken,
    inner: Arc<dyn FuseTreeCleanup>,
}
impl std::fmt::Debug for DelayedCleanup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DelayedCleanup")
    }
}
impl FuseTreeCleanup for DelayedCleanup {
    fn remove<'a>(&'a self, options: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel
                    .as_mut()
                    .is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready())
                {
                    return std::task::Poll::Ready(options.operation.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            })
            .await?;
            self.inner.remove(options).await
        })
    }
    fn close(&self) -> FuseFuture<'_, ()> {
        self.inner.close()
    }
}

#[test]
fn failed_creation_keeps_pending_cleanup_when_its_future_is_dropped() {
    for drop_creation in [false, true] {
        let (fs, core) = fixture();
        let gate = crate::CancellationToken::new();
        *core.invalid_create.lock().unwrap() = Some(gate.clone());
        let options = FuseCreateOptions {
            own_cleanup: true,
            flag: FuseCreateFlag::WriteExclusive,
            ..Default::default()
        };
        let mut creation = fs.create(fs.root(), b"failed", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(creation.as_mut().poll(&mut cx).is_pending());
        let entry = core
            .inner
            .lookup(core.inner.root(), b"failed", &Default::default())
            .unwrap();
        core.inner.forget(entry.ino, 1).unwrap();
        if drop_creation {
            drop(creation);
            let mut destruction = fs.destroy();
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            drop(destruction);
            gate.cancel();
        } else {
            let mut destruction = fs.destroy();
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            gate.cancel();
            assert!(
                matches!(creation.as_mut().poll(&mut cx), std::task::Poll::Ready(Err(reason)) if reason.starts_with("ENOTSUP:"))
            );
            assert!(matches!(
                destruction.as_mut().poll(&mut cx),
                std::task::Poll::Ready(Ok(()))
            ));
        }
        fuse_async::block_on(fs.destroy()).unwrap();
        assert!(core
            .inner
            .lookup(core.inner.root(), b"failed", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:"));
        assert!(core
            .inner
            .getattr(core.inner.root(), None, &Default::default())
            .is_ok());
    }
}

#[derive(Debug)]
struct FailingCleanup(bool);
impl FuseTreeCleanup for FailingCleanup {
    fn remove<'a>(&'a self, _: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            assert!(!self.0, "cleanup panicked");
            Err("EIO: cleanup failed".into())
        })
    }
    fn close(&self) -> FuseFuture<'_, ()> {
        panic!("failed acquisition must be removed");
    }
}

#[test]
fn failed_cleanup_errors_and_panics_settle_destruction() {
    for panicking in [false, true] {
        let (fs, core) = fixture();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            fuse_async::block_on(fs.remove_failed_cleanup(Arc::new(FailingCleanup(panicking))));
        }));
        assert_eq!(result.is_err(), panicking);
        let expected = if panicking {
            "EIO: mount cleanup interrupted"
        } else {
            "EIO: cleanup failed"
        };
        assert_eq!(fuse_async::block_on(fs.destroy()), Err(expected.into()));
        assert_eq!(fuse_async::block_on(fs.destroy()), Err(expected.into()));
        assert!(core
            .inner
            .getattr(core.inner.root(), None, &Default::default())
            .is_ok());
    }
}


#[test]
fn failed_creation_registers_cleanup_before_releasing_acquired_handles() {
    let (fs, core) = fixture();
    let gate = crate::CancellationToken::new();
    *core.invalid_create.lock().unwrap() = Some(gate.clone());
    let weak_core = Arc::downgrade(&core);
    *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
        if operation == "release" {
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            panic!("backing release interrupted");
        }
        Ok(())
    }));
    let options = FuseCreateOptions {
        own_cleanup: true,
        flag: FuseCreateFlag::WriteExclusive,
        ..Default::default()
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        fuse_async::block_on(fs.create(fs.root(), b"failed", &options))
    }));
    assert!(result.is_err());
    let mut destruction = fs.destroy();
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(destruction.as_mut().poll(&mut cx).is_pending());
    gate.cancel();
    assert!(matches!(destruction.as_mut().poll(&mut cx),
        std::task::Poll::Ready(Err(reason)) if reason.starts_with("EIO:")));
    assert!(core.inner.lookup(core.inner.root(), b"failed", &Default::default())
        .unwrap_err().starts_with("ENOENT:"));
}


#[test]
fn deferred_file_release_preserves_discard_intent() {
    use std::sync::atomic::AtomicUsize;
    let (fs, core) = fixture();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let entry = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
    let open = FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None };
    let fh = fuse_async::block_on(fs.open(entry.ino, &open, &Default::default())).unwrap();
    let discarded = Arc::new(AtomicUsize::new(0));
    let count = discarded.clone();
    let weak = Arc::downgrade(&fs);
    *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
        if operation == "read" {
            weak.upgrade().unwrap().release(entry.ino, fh, &FuseReleaseOptions { discard: true })?;
            assert_eq!(count.load(Ordering::Relaxed), 0);
        }
        if operation == "discard_release" { count.fetch_add(1, Ordering::Relaxed); }
        Ok(())
    }));
    fs.read(entry.ino, fh, 0, 4, &Default::default()).unwrap();
    assert_eq!(discarded.load(Ordering::Relaxed), 1);
    fs.forget(entry.ino, 1).unwrap(); fs.forget(dir.ino, 1).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn identity_comparison_pins_both_inputs_across_reentrant_retirement() {
    for operation in ["same_inode", "storage_identity"] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let link = fs.lookup(dir.ino, b"link", &Default::default()).unwrap();
        let weak = Arc::downgrade(&fs);
        let weak_core = Arc::downgrade(&core);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            if name != operation { return Ok(()); }
            let fs = weak.upgrade().unwrap();
            assert!(fs.state.try_lock().is_ok());
            *weak_core.upgrade().unwrap().callback.lock().unwrap() = None;
            fs.forget(dir.ino, 1).unwrap();
            fs.forget(link.ino, 1).unwrap();
            let mut destruction = fs.destroy();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(destruction.as_mut().poll(&mut cx).is_pending());
            Ok(())
        }));
        if operation == "same_inode" {
            assert_eq!(fs.same_inode(dir.ino, link.ino, &Default::default()).unwrap(), Some(false));
        } else {
            assert!(fs.storage_identity(dir.ino, &Default::default()).unwrap().is_some());
        }
        assert!(core.callback.lock().unwrap().is_none());
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn handle_guards_survive_callbacks_and_recheck_at_the_backing_commit() {
    for overlay in [false, true] {
        for operation in ["open", "write", "append"] {
            let storage = crate::MemoryVfs::new();
            let backing = storage.fuse();
            fuse_async::block_on(mkdir_fuse_path(&backing, b"/allowed", &Default::default())).unwrap();
            fuse_async::block_on(write_fuse_file(&backing, b"/allowed/file", b"original", &Default::default())).unwrap();
            let core = Arc::new(CallbackFuse {
                inner: storage.fuse(), callback: Mutex::new(None),
                pending: Mutex::new(None), invalid_create: Mutex::new(None),
            });
            let lower = Arc::new(crate::MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = if overlay {
                Arc::new(crate::vfs::overlay::OverlayFuse::new(lower.clone(), core.clone()).unwrap())
            } else {
                Arc::new(MountFuse::new(vec![FuseMount { path: "/".into(), core: core.clone(), read_only: false }]).unwrap())
            };
            let parent = fs.lookup(fs.root(), b"allowed", &Default::default()).unwrap();
            let file = fs.lookup(parent.ino, b"file", &Default::default()).unwrap();
            let open = FuseOpenOptions { access: FuseAccess::Write, synchronization: None, write_operation: None, special: None };
            let fh = fuse_async::block_on(fs.open(file.ino, &open, &Default::default())).unwrap();
            let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"allowed".to_vec(), ino: parent.ino }];
            let controls = FuseMutationOptions { ancestors: &ancestors, ..Default::default() };
            let changed = storage.fuse();
            let weak = Arc::downgrade(&fs);
            *core.callback.lock().unwrap() = Some(Arc::new(move |method| {
                if method == operation {
                    weak.upgrade().unwrap().forget(parent.ino, 1)?;
                    fuse_async::block_on(rename_fuse_path(&changed, b"/allowed", b"/outside", false, &Default::default()))?;
                }
                Ok(())
            }));
            let result = match operation {
                "open" => fuse_async::block_on(fs.open(file.ino, &open, &controls)).map(|_| ()),
                "write" => fs.write(file.ino, fh, 0, b"bad", &controls).map(|_| ()),
                _ => fs.append(file.ino, fh, b"bad", &controls).map(|_| ()),
            };
            assert!(result.unwrap_err().starts_with("EAGAIN:"));
            assert_eq!(fuse_async::block_on(read_fuse_file(&backing, b"/outside/file", &Default::default())).unwrap(), b"original");
            *core.callback.lock().unwrap() = None;
            fs.release(file.ino, fh, &Default::default()).unwrap();
            fs.forget(file.ino, 1).unwrap();
            fuse_async::block_on(fs.destroy()).unwrap();
            fuse_async::block_on(core.destroy()).unwrap();
            fuse_async::block_on(lower.destroy()).unwrap();
        }
    }
}


#[test]
fn explicit_trash_routes_retained_authority_and_normal_removal_never_invokes_it() {
    for operation in ["trash_put", "trash_list", "trash_restore"] {
        let (fs, core) = fixture();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let weak = Arc::downgrade(&fs);
        *core.callback.lock().unwrap() = Some(Arc::new(move |name| {
            let fs = weak.upgrade().unwrap();
            assert!(
                fs.state.try_lock().is_ok(),
                "backing callback held mount lock"
            );
            if name == operation {
                fs.forget(dir.ino, 1).unwrap();
            }
            Ok(())
        }));
        match operation {
            "trash_put" => {
                fuse_async::block_on(fs.trash_put(dir.ino, b"file", &Default::default())).unwrap()
            }
            "trash_restore" => {
                fuse_async::block_on(fs.trash_restore(dir.ino, "opaque:item", &Default::default()))
                    .unwrap()
            }
            _ => {
                let items =
                    fuse_async::block_on(fs.trash_list(dir.ino, &Default::default())).unwrap();
                assert_eq!(items[0].item, "opaque:item");
                assert_eq!(items[0].path, "/display-only/file");
                assert_eq!(items[0].deletion_date, "2026-12-09T21:00:00");
            }
        }
        assert!(fs
            .getattr(dir.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:"));
        *core.callback.lock().unwrap() = Some(Arc::new(|name| {
            assert!(
                !name.starts_with("trash_"),
                "ordinary removal invoked trash"
            );
            Ok(())
        }));
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        fuse_async::block_on(fs.unlink(dir.ino, b"file", &Default::default())).unwrap();
        fuse_async::block_on(fs.rmdir(dir.ino, b"empty", &Default::default())).unwrap();
        fs.forget(dir.ino, 1).unwrap();
        fuse_async::block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn trash_obeys_mount_policy_and_validates_selectors_before_callbacks() {
    let (original, core) = fixture();
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(crate::MemoryVfs::new().fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/nested/provider".into(),
            core: core.clone(),
            read_only: true,
        },
    ])
    .unwrap();
    let nested = fs
        .lookup(fs.root(), b"nested", &Default::default())
        .unwrap();
    let mounted = fs
        .lookup(nested.ino, b"provider", &Default::default())
        .unwrap();
    let dir = fs.lookup(mounted.ino, b"dir", &Default::default()).unwrap();
    let file = fs.lookup(dir.ino, b"file", &Default::default()).unwrap();
    *core.callback.lock().unwrap() = Some(Arc::new(|name| {
        assert!(!matches!(name, "trash_put" | "trash_restore"));
        Ok(())
    }));
    assert!(
        fuse_async::block_on(fs.trash_put(dir.ino, b"file", &Default::default()))
            .unwrap_err()
            .starts_with("EROFS:")
    );
    assert!(
        fuse_async::block_on(fs.trash_restore(dir.ino, "opaque:item", &Default::default()))
            .unwrap_err()
            .starts_with("EROFS:")
    );
    assert_eq!(
        fuse_async::block_on(fs.trash_list(dir.ino, &Default::default()))
            .unwrap()
            .len(),
        1
    );
    for ino in [fs.root(), nested.ino] {
        assert!(
            fuse_async::block_on(fs.trash_list(ino, &Default::default()))
                .unwrap_err()
                .starts_with("ENOTSUP:")
        );
    }
    assert!(
        fuse_async::block_on(fs.trash_list(file.ino, &Default::default()))
            .unwrap_err()
            .starts_with("ENOTDIR:")
    );
    assert!(
        fuse_async::block_on(fs.trash_list(original.root(), &Default::default()))
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fuse_async::block_on(fs.destroy()).unwrap();
    fuse_async::block_on(original.destroy()).unwrap();

    let (fs, core) = fixture();
    let nested = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: core.clone(),
            read_only: false,
        },
        FuseMount {
            path: "/dir".into(),
            core: core.clone(),
            read_only: false,
        },
    ])
    .unwrap();
    *core.callback.lock().unwrap() = Some(Arc::new(|name| {
        assert_ne!(name, "trash_put");
        Ok(())
    }));
    assert!(
        fuse_async::block_on(nested.trash_put(nested.root(), b"dir", &Default::default()))
            .unwrap_err()
            .starts_with("EBUSY:")
    );
    assert!(
        fuse_async::block_on(nested.trash_put(nested.root(), b"../file", &Default::default()))
            .unwrap_err()
            .starts_with("EINVAL:")
    );
    fuse_async::block_on(nested.destroy()).unwrap();
    fuse_async::block_on(fs.destroy()).unwrap();
}

#[test]
fn pending_trash_keeps_directory_authority_and_cancels_with_caller_or_destruction() {
    for operation in ["trash_put", "trash_list", "trash_restore"] {
        for destroy in [false, true] {
            let (fs, core) = fixture();
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            *core.pending.lock().unwrap() = Some((operation, crate::CancellationToken::new()));
            let cancel = crate::CancellationToken::new();
            let options = FuseOptions {
                cancel: Some(&cancel),
                ..Default::default()
            };
            let mut pending: FuseFuture<'_, ()> = match operation {
                "trash_put" => fs.trash_put(dir.ino, b"file", &options),
                "trash_restore" => fs.trash_restore(dir.ino, "opaque:item", &options),
                _ => Box::pin(async { fs.trash_list(dir.ino, &options).await.map(|_| ()) }),
            };
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(pending.as_mut().poll(&mut cx).is_pending());
            fs.forget(dir.ino, 1).unwrap();
            assert!(fs.state.lock().unwrap().nodes.contains_key(&dir.ino.id));
            if destroy {
                let mut destruction = fs.destroy();
                assert!(destruction.as_mut().poll(&mut cx).is_pending());
            } else {
                cancel.cancel();
            }
            let std::task::Poll::Ready(Err(error)) = pending.as_mut().poll(&mut cx) else {
                panic!("trash did not settle");
            };
            assert!(
                error.starts_with(if destroy { "EBADF:" } else { "ECANCELED:" }),
                "{error}"
            );
            drop(pending);
            fuse_async::block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn attributes_and_controls_follow_retained_readonly_mount_and_overlay_handles() {
    let (_, backing) = fixture();
    let mount = Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: backing,
            read_only: true,
        }])
        .unwrap(),
    );
    let upper = crate::MemoryVfs::new();
    let overlay = crate::vfs::overlay::OverlayFuse::new(mount, Arc::new(upper.fuse())).unwrap();
    let opts = FuseOptions::default();
    let parent = overlay.lookup(overlay.root(), b"dir", &opts).unwrap();
    let file = overlay.lookup(parent.ino, b"file", &opts).unwrap();
    assert_eq!(
        overlay.listxattr(file.ino, &opts).unwrap(),
        vec!["user.size"]
    );
    assert_eq!(
        overlay.getxattr(file.ino, "user.size", &opts).unwrap(),
        Some(4u64.to_le_bytes().to_vec())
    );
    assert_eq!(overlay.getxattr(file.ino, "absent", &opts).unwrap(), None);
    let fh = crate::vfs::fuse_runtime::run_fuse_future(overlay.open(
        file.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            special: None,
            synchronization: None,
            write_operation: None,
        },
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        overlay
            .ioctl(file.ino, fh, "virtual.control", &[0, 255], &opts)
            .unwrap(),
        b"data\x00\xff"
    );
    overlay.release(file.ino, fh, &Default::default()).unwrap();
    assert!(
        overlay
            .ioctl(file.ino, fh, "virtual.control", &[], &opts)
            .unwrap_err()
            .starts_with("EBADF:")
    );
    overlay.forget(file.ino, 1).unwrap();
    overlay.forget(parent.ino, 1).unwrap();
}
