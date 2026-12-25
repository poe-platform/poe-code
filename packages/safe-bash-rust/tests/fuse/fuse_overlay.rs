use super::fuse_async;
use fuse_async::block_on;
use safe_bash_rust::MemoryVfs;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::overlay::OverlayFuse;
use std::sync::Arc;

fn seed(fs: &dyn FuseFileSystem, path: &[u8], bytes: &[u8]) {
    block_on(write_fuse_file(fs, path, bytes, &Default::default())).unwrap();
}

#[test]
fn overlay_merges_directories_and_reuses_retained_lookup_identity() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    for layer in [&lower, &upper] {
        let dir = block_on(layer.mkdir(layer.root(), b"dir", Some(0o755), &Default::default())).unwrap();
        layer.forget(dir.entry.ino, 1).unwrap();
    }
    seed(lower.as_ref(), b"/dir/lower", b"lower");
    seed(lower.as_ref(), b"/dir/shared", b"hidden");
    seed(upper.as_ref(), b"/dir/upper", b"upper");
    seed(upper.as_ref(), b"/dir/shared", b"visible");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let same = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    assert_eq!(dir.ino, same.ino);
    fs.forget(same.ino, 1).unwrap();
    let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
    let mut cookie = 0;
    let mut names = Vec::new();
    loop {
        let page = fs
            .readdir(dir.ino, dh, cookie, 1, &Default::default())
            .unwrap();
        for entry in page.entries {
            assert_ne!(cookie, entry.cookie);
            cookie = entry.cookie;
            names.push(entry.name);
        }
        if page.eof {
            break;
        }
    }
    names.sort();
    assert_eq!(
        names,
        [b"lower".to_vec(), b"shared".to_vec(), b"upper".to_vec()]
    );
    assert_eq!(
        block_on(read_fuse_file(&fs, b"/dir/shared", &Default::default())).unwrap(),
        b"visible"
    );
    assert_eq!(
        block_on(read_fuse_file(&fs, b"/dir/lower", &Default::default())).unwrap(),
        b"lower"
    );
    fs.forget(dir.ino, 1).unwrap();
    assert!(fs.getattr(dir.ino, None, &Default::default()).is_ok());
    fs.releasedir(dir.ino, dh).unwrap();
    assert!(
        fs.getattr(dir.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    block_on(fs.destroy()).unwrap();
    assert!(
        lower
            .getattr(lower.root(), None, &Default::default())
            .is_ok()
    );
    assert!(
        upper
            .getattr(upper.root(), None, &Default::default())
            .is_ok()
    );
}

#[test]
fn overlay_reads_retained_layer_handles_after_their_names_are_replaced() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"lower-original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let first = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let fh = block_on(fs.open(first.ino, &open, &Default::default())).unwrap();
    fs.forget(first.ino, 1).unwrap();
    block_on(lower.rename(
        lower.root(),
        b"file",
        lower.root(),
        b"moved",
        &Default::default(),
    ))
    .unwrap();
    seed(upper.as_ref(), b"/file", b"upper-replacement");
    let replacement = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert_ne!(first.ino, replacement.ino);
    assert_eq!(
        fs.read(first.ino, fh, 0, 64, &Default::default()).unwrap(),
        b"lower-original"
    );
    assert_eq!(
        block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(),
        b"upper-replacement"
    );
    block_on(lower.unlink(lower.root(), b"moved", &Default::default())).unwrap();
    assert_eq!(
        fs.read(first.ino, fh, 0, 64, &Default::default()).unwrap(),
        b"lower-original"
    );
    fs.release(first.ino, fh, &Default::default()).unwrap();
    assert!(
        fs.getattr(first.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.forget(replacement.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_upper_directory_hides_a_lower_file_at_the_same_name() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/entry", b"file");
    let dir = block_on(upper.mkdir(upper.root(), b"entry", Some(0o755), &Default::default())).unwrap();
    upper.forget(dir.entry.ino, 1).unwrap();
    seed(upper.as_ref(), b"/entry/child", b"child");
    let fs = OverlayFuse::new(lower, upper).unwrap();
    let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
    let dh = fs.opendir(entry.ino, &Default::default()).unwrap();
    let page = fs
        .readdir(entry.ino, dh, 0, 10, &Default::default())
        .unwrap();
    assert_eq!(
        page.entries
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>(),
        [b"child".to_vec()]
    );
    fs.releasedir(entry.ino, dh).unwrap();
    fs.forget(entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_write_access_borrows_a_readonly_lower_and_respects_file_permissions() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/writable", b"data");
    seed(lower.as_ref(), b"/denied", b"data");
    let denied = lower
        .lookup(lower.root(), b"denied", &Default::default())
        .unwrap();
    block_on(lower.setattr(
        denied.ino,
        &FuseAttributes {
            mode: Some(0o444),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    lower.forget(denied.ino, 1).unwrap();
    let readonly = Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: lower,
            read_only: true,
        }])
        .unwrap(),
    );
    let fs = OverlayFuse::new(readonly, upper.clone()).unwrap();
    let writable = fs
        .lookup(fs.root(), b"writable", &Default::default())
        .unwrap();
    fs.access(writable.ino, 2, &Default::default()).unwrap();
    let denied = fs
        .lookup(fs.root(), b"denied", &Default::default())
        .unwrap();
    assert!(
        fs.access(denied.ino, 2, &Default::default())
            .unwrap_err()
            .starts_with("EACCES:")
    );
    fs.forget(writable.ino, 1).unwrap();
    fs.forget(denied.ino, 1).unwrap();
    assert!(
        upper
            .lookup(upper.root(), b"writable", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_copy_up_keeps_old_read_handles_and_preserves_source_metadata() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let original = vec![b'x'; 131_073];
    seed(lower.as_ref(), b"/file", &original);
    let source = lower
        .lookup(lower.root(), b"file", &Default::default())
        .unwrap();
    block_on(lower.setattr(
        source.ino,
        &FuseAttributes {
            mode: Some(0o640),
            atime_ns: Some(123_000_000),
            mtime_ns: Some(456_000_000),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    lower.forget(source.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let read = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let old = block_on(fs.open(file.ino, &read, &Default::default())).unwrap();
    let write = FuseOpenOptions {
        access: FuseAccess::ReadWrite,
        write_operation: Some(FuseWriteOperation::Write),
        ..read
    };
    let output = block_on(fs.open(file.ino, &write, &Default::default())).unwrap();
    let copied = fs
        .getattr(file.ino, Some(output), &Default::default())
        .unwrap();
    assert_eq!(copied.metadata.mode, 0o100640);
    assert_eq!(copied.atime_ns, Some(123_000_000));
    assert_eq!(copied.mtime_ns, Some(456_000_000));
    assert_eq!(
        fs.read(file.ino, output, 131_070, 10, &Default::default())
            .unwrap(),
        b"xxx"
    );
    assert_eq!(
        fs.write(file.ino, output, 0, b"new", &Default::default())
            .unwrap(),
        3
    );
    assert_eq!(
        fs.read(file.ino, old, 0, 3, &Default::default()).unwrap(),
        b"xxx"
    );
    assert_eq!(
        fs.read(file.ino, output, 0, 3, &Default::default())
            .unwrap(),
        b"new"
    );
    assert_eq!(
        block_on(read_fuse_file(
            lower.as_ref(),
            b"/file",
            &Default::default()
        ))
        .unwrap(),
        original
    );
    fs.release(file.ino, old, &Default::default()).unwrap();
    fs.release(file.ino, output, &Default::default()).unwrap();
    fs.forget(file.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

struct GatedFs {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    gate: safe_bash_rust::CancellationToken,
}
macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}
impl FuseFileSystem for GatedFs {
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            use std::future::Future;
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
            self.inner.open(ino, open, options).await
        })
    }
    fn rename<'a>(&'a self, parent: FuseInode, name: &'a [u8], destination: FuseInode, new_name: &'a [u8], options: &'a FuseRenameOptions<'a>) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.mutation.operation.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.rename(parent, name, destination, new_name, options).await
        })
    }
    fn rmdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.mutation.operation.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.rmdir(parent, name, options).await
        })
    }
    fn unlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.mutation.operation.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.unlink(parent, name, options).await
        })
    }
    fn link<'a>(&'a self, ino: FuseInode, parent: FuseInode, name: &'a [u8], options: &'a FuseLinkOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.mutation.operation.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.link(ino, parent, name, options).await
        })
    }
    fn create_anonymous<'a>(&'a self, parent: FuseInode, mode: u32, options: &'a FuseOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.create_anonymous(parent, mode, options).await
        })
    }
    fn create<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseCreateOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) {
                    return std::task::Poll::Ready(options.mutation.operation.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.create(parent, name, options).await
        })
    }
    fn setattr<'a>(&'a self, ino: FuseInode, attributes: &'a FuseAttributes, fh: Option<FuseFileHandle>, options: &'a FuseSetattrOptions<'a>) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) {
                    return std::task::Poll::Ready(options.mutation.operation.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.setattr(ino, attributes, fh, options).await
        })
    }
    fn mkdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], mode: Option<u32>, options: &'a FuseMkdirOptions<'a>) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) {
                    return std::task::Poll::Ready(options.mutation.operation.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.mkdir(parent, name, mode, options).await
        })
    }
    fn symlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) {
                    return std::task::Poll::Ready(options.operation.check());
                }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.symlink(parent, name, target, options).await
        })
    }
    fn publish_symlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], target: &'a [u8], options: &'a FusePublicationOptions<'a>) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            use std::future::Future;
            let mut ready = Box::pin(self.gate.cancelled());
            let mut cancel = options.mutation.operation.cancel.map(|token| Box::pin(token.cancelled()));
            std::future::poll_fn(|cx| {
                if cancel.as_mut().is_some_and(|cancel| cancel.as_mut().poll(cx).is_ready()) { return std::task::Poll::Ready(options.mutation.operation.check()); }
                ready.as_mut().poll(cx).map(|_| Ok(()))
            }).await?;
            self.inner.publish_symlink(parent, name, target, options).await
        })
    }
    fn publish<'a>(&'a self, parent: FuseInode, name: &'a [u8], source: Box<dyn FuseByteSource + 'a>, options: &'a FusePublicationOptions<'a>) -> FuseFuture<'a, FusePublishedEntry> {
        self.inner.publish(parent, name, source, options)
    }
    delegate! {
        supports_symlink_publication() -> bool;
        observe(condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String>;
        check_entries(options: &FuseMutationOptions<'_>) -> Result<(), String>;

        lookup(parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, maximum: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn queued_overlay_open_keeps_admitted_authority_after_forget() {
    let storage = MemoryVfs::new();
    let seed_fs = storage.fuse();
    seed(&seed_fs, b"/file", b"original");
    block_on(seed_fs.destroy()).unwrap();
    let lower = Arc::new(GatedFs {
        inner: storage.fuse(),
        gate: safe_bash_rust::CancellationToken::new(),
    });
    let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FuseMutationOptions::default();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let mut first = fs.open(file.ino, &open, &options);
    let mut second = fs.open(file.ino, &open, &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(first.as_mut().poll(&mut cx).is_pending());
    assert!(second.as_mut().poll(&mut cx).is_pending());
    fs.forget(file.ino, 1).unwrap();
    drop(first);
    lower.gate.cancel();
    let handle = block_on(second).unwrap();
    assert_eq!(
        fs.read(file.ino, handle, 0, 64, &options.operation).unwrap(),
        b"original"
    );
    fs.release(file.ino, handle, &Default::default()).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn queued_overlay_read_selects_the_completed_copy_up() {
    let storage = MemoryVfs::new();
    let seed_fs = storage.fuse();
    seed(&seed_fs, b"/file", b"original");
    block_on(seed_fs.destroy()).unwrap();
    let lower = Arc::new(GatedFs {
        inner: storage.fuse(),
        gate: safe_bash_rust::CancellationToken::new(),
    });
    let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FuseMutationOptions::default();
    let read = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let write = FuseOpenOptions {
        access: FuseAccess::Write,
        write_operation: Some(FuseWriteOperation::Write),
        ..read
    };
    let mut first = fs.open(file.ino, &write, &options);
    let mut second = fs.open(file.ino, &read, &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(first.as_mut().poll(&mut cx).is_pending());
    assert!(second.as_mut().poll(&mut cx).is_pending());
    lower.gate.cancel();
    let output = block_on(first).unwrap();
    fs.write(file.ino, output, 0, b"new", &options).unwrap();
    let input = block_on(second).unwrap();
    assert_eq!(fs.read(file.ino, input, 0, 3, &options.operation).unwrap(), b"new");
    fs.release(file.ino, input, &Default::default()).unwrap();
    fs.release(file.ino, output, &Default::default()).unwrap();
    fs.forget(file.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_destruction_cancels_active_copy_up_and_queued_opens() {
    for destruction in [false, true] {
        let storage = MemoryVfs::new();
        let seed_fs = storage.fuse();
        seed(&seed_fs, b"/file", b"original");
        block_on(seed_fs.destroy()).unwrap();
        let lower = Arc::new(GatedFs {
            inner: storage.fuse(),
            gate: safe_bash_rust::CancellationToken::new(),
        });
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseMutationOptions {
            operation: FuseOptions { cancel: Some(&cancel), ..Default::default() },
            ..Default::default()
        };
        let read = FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let write = FuseOpenOptions {
            access: FuseAccess::Write,
            write_operation: Some(FuseWriteOperation::Write),
            ..read
        };
        let mut first = fs.open(file.ino, &write, &options);
        let mut second = fs.open(file.ino, &read, &options);
        struct Wakes(std::sync::atomic::AtomicUsize);
        impl std::task::Wake for Wakes {
            fn wake(self: Arc<Self>) {
                self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        }
        let wakes = Arc::new(Wakes(std::sync::atomic::AtomicUsize::new(0)));
        let waker = std::task::Waker::from(wakes.clone());
        let mut cx = std::task::Context::from_waker(&waker);
        assert!(first.as_mut().poll(&mut cx).is_pending());
        assert!(second.as_mut().poll(&mut cx).is_pending());
        let mut destroying = if destruction {
            let mut destroying = fs.destroy();
            assert!(destroying.as_mut().poll(&mut cx).is_pending());
            Some(destroying)
        } else {
            cancel.cancel();
            None
        };
        assert!(wakes.0.load(std::sync::atomic::Ordering::Relaxed) >= 2);
        let code = if destruction { "EBADF:" } else { "ECANCELED:" };
        assert!(
            matches!(first.as_mut().poll(&mut cx), std::task::Poll::Ready(Err(reason)) if reason.starts_with(code))
        );
        assert!(
            matches!(second.as_mut().poll(&mut cx), std::task::Poll::Ready(Err(reason)) if reason.starts_with(code))
        );
        if let Some(destroying) = destroying.as_mut() {
            assert_eq!(
                destroying.as_mut().poll(&mut cx),
                std::task::Poll::Ready(Ok(()))
            );
        } else {
            fs.forget(file.ino, 1).unwrap();
            block_on(fs.destroy()).unwrap();
        }
        assert!(
            upper
                .lookup(upper.root(), b"file", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
}

type Hook = Box<dyn FnOnce() + Send>;
struct CallbackFs {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    hooks: std::sync::Mutex<std::collections::HashMap<&'static str, Hook>>,
    releases: std::sync::atomic::AtomicUsize,
    discarded_releases: std::sync::atomic::AtomicUsize,
    directory_releases: std::sync::atomic::AtomicUsize,
    directory_name: std::sync::Mutex<Option<Vec<u8>>>,
    directory_cookie: std::sync::Mutex<Option<u64>>,
    directory_probe: std::sync::Mutex<Option<FuseDirectoryPage>>,
    cycle: bool,
    delegate_unlink: bool,
    special: Option<(safe_bash_rust::vfs::VfsEntryKind, u32)>,
    pages: std::sync::atomic::AtomicUsize,
    reads: std::sync::Mutex<Vec<(u64, usize)>>,
}
impl CallbackFs {
    fn new(inner: safe_bash_rust::vfs::memory::MemoryFuse) -> Self {
        Self {
            inner,
            hooks: Default::default(),
            releases: Default::default(),
            discarded_releases: Default::default(),
            directory_releases: Default::default(),
            directory_name: Default::default(),
            directory_cookie: Default::default(),
            directory_probe: Default::default(),
            cycle: false,
            delegate_unlink: false,
            special: None,
            pages: Default::default(),
            reads: Default::default(),
        }
    }
    fn describe(&self, mut stat: FuseStat) -> FuseStat {
        if stat.metadata.kind == safe_bash_rust::vfs::VfsEntryKind::File
            && let Some((kind, mode)) = self.special {
            stat.metadata.kind = kind;
            stat.metadata.mode = (stat.metadata.mode & 0o7777) | mode;
        }
        stat
    }
    fn on(&self, event: &'static str, hook: impl FnOnce() + Send + 'static) {
        self.hooks.lock().unwrap().insert(event, Box::new(hook));
    }
    fn call(&self, event: &'static str) {
        let hook = self.hooks.lock().unwrap().remove(event);
        if let Some(hook) = hook {
            hook();
        }
    }
}
impl FuseFileSystem for CallbackFs {
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            let fh = self.inner.open(ino, open, options).await?;
            self.call("opened");
            Ok(fh)
        })
    }
    fn create_anonymous<'a>(&'a self, parent: FuseInode, mode: u32, options: &'a FuseOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            let created = self.inner.create_anonymous(parent, mode, options).await?;
            self.call("anonymous");
            Ok(created)
        })
    }
    fn create<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseCreateOptions<'a>) -> FuseFuture<'a, FuseCreatedEntry> {
        self.inner.create(parent, name, options)
    }
    fn unlink<'a>(&'a self, parent: FuseInode, name: &'a [u8], options: &'a FuseRemoveOptions<'a>) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        if self.delegate_unlink { self.inner.unlink(parent, name, options) }
        else { Box::pin(async { Err("ENOTSUP: unlink unavailable".into()) }) }
    }
    fn publish<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async move {
            let result = self.inner.publish(parent, name, source, options).await?;
            self.call("published");
            Ok(result)
        })
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut entry = self.inner.lookup(parent, name, options)?;
        self.call("lookup");
        entry.stat = self.describe(entry.stat);
        Ok(entry)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.reads.lock().unwrap().push((offset, size));
        self.call("read");
        self.inner.read(ino, fh, offset, size, options)
    }
    fn release(&self, ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String> {
        self.call("release");
        if options.discard { self.discarded_releases.fetch_add(1, std::sync::atomic::Ordering::Relaxed); }
        self.releases
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.release(ino, fh, options)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.call("forget");
        self.inner.forget(ino, count)
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        if maximum == 0 {
            let page = self.inner.readdir(ino, dh, offset, maximum, options)?;
            self.call("directory_probed");
            if let Some(page) = self.directory_probe.lock().unwrap().as_ref() {
                return Ok(page.clone());
            }
            return Ok(page);
        }
        self.call("readdir");
        let calls = self.pages.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if self.cycle {
            if calls >= 16 {
                return Err("EOVERFLOW: fixture traversal limit".into());
            }
            return Ok(FuseDirectoryPage {
                entries: vec![FuseDirectoryEntry {
                    name: b"shared".to_vec(),
                    kind: safe_bash_rust::vfs::VfsEntryKind::File,
                    cookie: if offset == 3 { 1 } else { offset + 1 },
                }],
                eof: false,
            });
        }
        let mut page = self.inner.readdir(ino, dh, offset, maximum, options)?;
        if let Some(name) = self.directory_name.lock().unwrap().as_ref()
            && let Some(entry) = page.entries.last_mut() {
            entry.name = name.clone();
        }
        if let Some(cookie) = *self.directory_cookie.lock().unwrap()
            && let Some(entry) = page.entries.last_mut() {
            entry.cookie = cookie;
        }
        self.call("directory_read");
        Ok(page)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.call("releasedir");
        self.directory_releases
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.releasedir(ino, dh)
    }
    fn opendir(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> {
        let dh = self.inner.opendir(ino, options)?;
        self.call("directory_opened");
        Ok(dh)
    }
    fn getattr(&self, ino: FuseInode, fh: Option<FuseFileHandle>, options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>) -> Result<FuseStat, String> {
        self.inner.getattr(ino, fh, options).map(|stat| self.describe(stat))
    }
    fn rename<'a>(&'a self, parent: FuseInode, name: &'a [u8], destination: FuseInode, new_name: &'a [u8], options: &'a FuseRenameOptions<'a>) -> FuseFuture<'a, ()> {
        self.inner.rename(parent, name, destination, new_name, options)
    }
    fn setattr<'a>(&'a self, ino: FuseInode, attributes: &'a FuseAttributes, fh: Option<FuseFileHandle>, options: &'a FuseSetattrOptions<'a>) -> FuseFuture<'a, FuseStat> {
        self.inner.setattr(ino, attributes, fh, options)
    }
    delegate! {
        check_entries(options: &FuseMutationOptions<'_>) -> Result<(), String>;

        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;

        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
    }
}

#[test]
fn overlay_directory_reads_recheck_generation_after_backing_calls() {
    use std::sync::atomic::Ordering;
    for layer in ["upper", "lower"] {
        for maximum in [0, 10] {
            let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
            let mut upper = CallbackFs::new(MemoryVfs::new().fuse());
            upper.delegate_unlink = true;
            let upper = Arc::new(upper);
            for backing in [&lower, &upper] {
                let dir = block_on(backing.inner.mkdir(backing.root(), b"dir", None, &Default::default())).unwrap();
                backing.forget(dir.entry.ino, 1).unwrap();
            }
            seed(&upper.inner, b"/dir/removed", b"removed");
            seed(&lower.inner, b"/dir/kept", b"kept");
            let fs = Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap());
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
            let weak = Arc::downgrade(&fs);
            let backing = if layer == "upper" { &upper } else { &lower };
            backing.on(if maximum == 0 { "directory_probed" } else { "directory_read" }, move || {
                let fs = weak.upgrade().unwrap();
                block_on(fs.unlink(dir.ino, b"removed", &Default::default())).unwrap();
            });
            let result = fs.readdir(dir.ino, dh, 0, maximum, &Default::default());
            assert!(result.as_ref().is_err_and(|reason| reason.starts_with("EAGAIN:")),
                "{layer}, maximum={maximum}: {result:?}");
            assert!(backing.hooks.lock().unwrap().is_empty());
            assert!(fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap_err().starts_with("EAGAIN:"));
            let fresh = fs.opendir(dir.ino, &Default::default()).unwrap();
            let page = fs.readdir(dir.ino, fresh, 0, 10, &Default::default()).unwrap();
            assert!(page.eof);
            assert_eq!(page.entries.len(), 1);
            assert_eq!(page.entries[0].name, b"kept");
            fs.releasedir(dir.ino, fresh).unwrap();
            fs.releasedir(dir.ino, dh).unwrap();
            fs.forget(dir.ino, 1).unwrap();
            block_on(fs.destroy()).unwrap();
            for backing in [&lower, &upper] {
                assert_eq!(backing.directory_releases.load(Ordering::Relaxed), 2);
                block_on(backing.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn overlay_directory_reads_recheck_admission_without_issuing_cookies() {
    use std::sync::atomic::{AtomicBool, Ordering};
    for stage in ["probe", "empty", "entries", "shadow"] {
        for revoked_layer in ["upper", "lower"] {
            if stage == "shadow" && revoked_layer == "lower" { continue; }
            for budget in [false, true] {
                let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
                let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
                for layer in [&lower, &upper] {
                    let dir = block_on(layer.inner.mkdir(layer.root(), b"dir", None, &Default::default())).unwrap();
                    layer.forget(dir.entry.ino, 1).unwrap();
                    if stage != "empty" { seed(&layer.inner, b"/dir/shared", b"value"); }
                }
                let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
                let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
                let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
                let cancel = safe_bash_rust::CancellationToken::new();
                let denied = Arc::new(AtomicBool::new(false));
                let token = cancel.clone();
                let revoked = denied.clone();
                let layer = if revoked_layer == "upper" { &upper } else { &lower };
                layer.on(match stage {
                    "probe" => "directory_probed", "shadow" => "lookup", _ => "directory_read",
                }, move || {
                    if budget { revoked.store(true, Ordering::Relaxed); } else { token.cancel(); }
                });
                let check = || if denied.load(Ordering::Relaxed) {
                    Err("EINTR: directory budget revoked".to_owned())
                } else { Ok(()) };
                let result = fs.readdir(dir.ino, dh, 0, if stage == "probe" { 0 } else { 10 },
                    &FuseOptions { cancel: Some(&cancel), check: Some(&check), ..Default::default() });
                let expected = if budget { "EINTR: directory budget revoked" } else { "ECANCELED: filesystem operation cancelled" };
                assert!(result.as_ref().is_err_and(|reason| reason == expected),
                    "{stage}, {revoked_layer}, budget={budget}: {result:?}");
                assert!(fs.readdir(dir.ino, dh, 1, 10, &Default::default()).unwrap_err().starts_with("EINVAL:"));
                let page = fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap();
                assert!(page.eof);
                assert_eq!(page.entries.len(), usize::from(stage != "empty"));
                if let Some(entry) = page.entries.first() {
                    assert_eq!(entry.name, b"shared");
                    assert_eq!(entry.cookie, 1);
                }
                fs.releasedir(dir.ino, dh).unwrap();
                fs.forget(dir.ino, 1).unwrap();
                block_on(fs.destroy()).unwrap();
                for layer in [&lower, &upper] {
                    assert_eq!(layer.directory_releases.load(Ordering::Relaxed), 1);
                    block_on(layer.destroy()).unwrap();
                }
            }
        }
    }
}

#[test]
fn overlay_directory_acquisition_rechecks_admission_and_retires_acquired_layers() {
    use std::sync::atomic::{AtomicBool, Ordering};
    for revoked_layer in ["upper", "lower"] {
        for budget in [false, true] {
            let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
            let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
            for layer in [&lower, &upper] {
                let dir = block_on(layer.inner.mkdir(layer.root(), b"dir", None, &Default::default())).unwrap();
                layer.forget(dir.entry.ino, 1).unwrap();
            }
            let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let cancel = safe_bash_rust::CancellationToken::new();
            let denied = Arc::new(AtomicBool::new(false));
            let token = cancel.clone();
            let revoked = denied.clone();
            let layer = if revoked_layer == "upper" { &upper } else { &lower };
            layer.on("directory_opened", move || {
                if budget { revoked.store(true, Ordering::Relaxed); } else { token.cancel(); }
            });
            let check = || if denied.load(Ordering::Relaxed) {
                Err("EINTR: directory budget revoked".to_owned())
            } else { Ok(()) };
            let result = fs.opendir(dir.ino, &FuseOptions { cancel: Some(&cancel), check: Some(&check), ..Default::default() });
            let expected = if budget { "EINTR: directory budget revoked" } else { "ECANCELED: filesystem operation cancelled" };
            assert!(result.as_ref().is_err_and(|reason| reason == expected),
                "{revoked_layer}, budget={budget}: {result:?}");
            assert_eq!(upper.directory_releases.load(Ordering::Relaxed), 1);
            assert_eq!(lower.directory_releases.load(Ordering::Relaxed), usize::from(revoked_layer == "lower"));
            fs.forget(dir.ino, 1).unwrap();
            assert!(fs.getattr(dir.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
            fs.releasedir(dir.ino, dh).unwrap();
            fs.forget(dir.ino, 1).unwrap();
            block_on(fs.destroy()).unwrap();
            assert_eq!(upper.directory_releases.load(Ordering::Relaxed), 2);
            assert_eq!(lower.directory_releases.load(Ordering::Relaxed), 1 + usize::from(revoked_layer == "lower"));
            block_on(upper.destroy()).unwrap();
            block_on(lower.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_read_callbacks_can_retire_the_active_handle_and_forget_its_inode() {
    use std::sync::atomic::Ordering;
    let inner = MemoryVfs::new().fuse();
    seed(&inner, b"/file", b"original");
    let lower = Arc::new(CallbackFs::new(inner));
    let fs = Arc::new(OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap());
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        synchronization: None,
        write_operation: None,
        special: None,
    };
    let fh = block_on(fs.open(file.ino, &open, &Default::default())).unwrap();
    let other = block_on(fs.open(file.ino, &open, &Default::default())).unwrap();
    let weak = Arc::downgrade(&fs);
    let backing = Arc::downgrade(&lower);
    lower.on("read", move || {
        let fs = weak.upgrade().unwrap();
        fs.release(file.ino, fh, &FuseReleaseOptions { discard: true }).unwrap();
        fs.release(file.ino, other, &Default::default()).unwrap();
        assert_eq!(
            backing.upgrade().unwrap().releases.load(Ordering::Relaxed),
            1
        );
        fs.forget(file.ino, 1).unwrap();
        assert!(
            fs.read(file.ino, fh, 0, 1, &Default::default())
                .unwrap_err()
                .starts_with("EBADF:")
        );
    });
    for event in ["release", "forget"] {
        let weak = Arc::downgrade(&fs);
        lower.on(event, move || {
            let fs = weak.upgrade().unwrap();
            fs.getattr(fs.root(), None, &Default::default()).unwrap();
        });
    }
    assert_eq!(
        fs.read(file.ino, fh, 0, 64, &Default::default()).unwrap(),
        b"original"
    );
    assert_eq!(lower.releases.load(Ordering::Relaxed), 2);
    assert_eq!(lower.discarded_releases.load(Ordering::Relaxed), 1);
    assert!(
        fs.getattr(file.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(lower.hooks.lock().unwrap().is_empty());
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_directory_callbacks_can_retire_the_active_handle_and_forget_its_inode() {
    use std::sync::atomic::Ordering;
    let inner = MemoryVfs::new().fuse();
    let dir = block_on(inner.mkdir(inner.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    inner.forget(dir.entry.ino, 1).unwrap();
    seed(&inner, b"/dir/file", b"data");
    let lower = Arc::new(CallbackFs::new(inner));
    let fs = Arc::new(OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap());
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
    let weak = Arc::downgrade(&fs);
    let backing = Arc::downgrade(&lower);
    lower.on("readdir", move || {
        let fs = weak.upgrade().unwrap();
        fs.releasedir(dir.ino, dh).unwrap();
        fs.forget(dir.ino, 1).unwrap();
        assert_eq!(
            backing
                .upgrade()
                .unwrap()
                .directory_releases
                .load(Ordering::Relaxed),
            0
        );
    });
    for event in ["releasedir", "forget"] {
        let weak = Arc::downgrade(&fs);
        lower.on(event, move || {
            let fs = weak.upgrade().unwrap();
            fs.getattr(fs.root(), None, &Default::default()).unwrap();
        });
    }
    let page = fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap();
    assert!(page.eof);
    assert_eq!(page.entries[0].name, b"file");
    assert_eq!(lower.directory_releases.load(Ordering::Relaxed), 1);
    assert!(
        fs.getattr(dir.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    assert!(lower.hooks.lock().unwrap().is_empty());
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rejects_zero_backing_continuation_cookies_without_advancing() {
    use std::sync::atomic::Ordering;
    for in_upper in [false, true] {
        for maximum in [1, 10] {
            let backing = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
            let dir = block_on(backing.inner.mkdir(backing.root(), b"dir", None, &Default::default())).unwrap();
            backing.forget(dir.entry.ino, 1).unwrap();
            seed(&backing.inner, b"/dir/first", b"one");
            seed(&backing.inner, b"/dir/second", b"two");
            let other = Arc::new(MemoryVfs::new().fuse());
            let fs = if in_upper { OverlayFuse::new(other.clone(), backing.clone()) }
                else { OverlayFuse::new(backing.clone(), other.clone()) }.unwrap();
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
            let offset = if maximum == 1 {
                let first = fs.readdir(dir.ino, dh, 0, 1, &Default::default()).unwrap();
                assert_eq!(first.entries.len(), 1);
                assert_eq!(first.entries[0].name, b"first");
                assert_eq!(first.entries[0].cookie, 1);
                first.entries[0].cookie
            } else { 0 };
            *backing.directory_cookie.lock().unwrap() = Some(0);
            let error = fs.readdir(dir.ino, dh, offset, maximum, &Default::default()).unwrap_err();
            assert!(error.starts_with("EIO:"), "upper={in_upper}, maximum={maximum}: {error}");
            *backing.directory_cookie.lock().unwrap() = None;
            assert!(fs.readdir(dir.ino, dh, offset + 1, 10, &Default::default()).unwrap_err().starts_with("EINVAL:"));
            let page = fs.readdir(dir.ino, dh, offset, 10, &Default::default()).unwrap();
            assert!(page.eof);
            let expected = [(b"first".as_slice(), 1), (b"second".as_slice(), 2)];
            assert_eq!(page.entries.iter().map(|entry| (entry.name.as_slice(), entry.cookie)).collect::<Vec<_>>(),
                expected[offset as usize..]);
            fs.releasedir(dir.ino, dh).unwrap();
            fs.forget(dir.ino, 1).unwrap();
            block_on(fs.destroy()).unwrap();
            assert_eq!(backing.directory_releases.load(Ordering::Relaxed), 1);
            block_on(backing.destroy()).unwrap(); block_on(other.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_rejects_malformed_directory_probes_before_reading_or_issuing_cookies() {
    use std::sync::atomic::Ordering;
    for in_upper in [false, true] {
        for eof in [false, true] {
            for maximum in [0, 10] {
                let backing = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
                let dir = block_on(backing.inner.mkdir(backing.root(), b"dir", None, &Default::default())).unwrap();
                backing.forget(dir.entry.ino, 1).unwrap();
                seed(&backing.inner, b"/dir/first", b"one");
                let other = Arc::new(MemoryVfs::new().fuse());
                let fs = if in_upper { OverlayFuse::new(other.clone(), backing.clone()) }
                    else { OverlayFuse::new(backing.clone(), other.clone()) }.unwrap();
                let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
                let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
                *backing.directory_probe.lock().unwrap() = Some(FuseDirectoryPage {
                    entries: if eof { vec![] } else { vec![FuseDirectoryEntry {
                        name: b"unexpected".to_vec(),
                        kind: safe_bash_rust::vfs::VfsEntryKind::File,
                        cookie: 1,
                    }] },
                    eof,
                });
                let error = fs.readdir(dir.ino, dh, 0, maximum, &Default::default()).unwrap_err();
                assert!(error.starts_with("EIO:"), "upper={in_upper}, eof={eof}, maximum={maximum}: {error}");
                assert_eq!(backing.pages.load(Ordering::Relaxed), 0);
                *backing.directory_probe.lock().unwrap() = None;
                assert!(fs.readdir(dir.ino, dh, 1, 10, &Default::default()).unwrap_err().starts_with("EINVAL:"));
                let probe = fs.readdir(dir.ino, dh, 0, 0, &Default::default()).unwrap();
                assert!(probe.entries.is_empty() && !probe.eof);
                let page = fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap();
                assert!(page.eof);
                assert_eq!(page.entries.len(), 1);
                assert_eq!(page.entries[0].name, b"first");
                assert_eq!(page.entries[0].cookie, 1);
                fs.releasedir(dir.ino, dh).unwrap();
                fs.forget(dir.ino, 1).unwrap();
                block_on(fs.destroy()).unwrap();
                assert_eq!(backing.directory_releases.load(Ordering::Relaxed), 1);
                block_on(backing.destroy()).unwrap(); block_on(other.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn overlay_reports_invalid_backing_directory_names_as_io_errors_without_issuing_cookies() {
    use std::sync::atomic::Ordering;
    for in_upper in [false, true] {
        for name in [vec![], b".".to_vec(), b"..".to_vec(), b"../escape".to_vec(), b"nul\0name".to_vec(), vec![b'a'; 256]] {
            let backing = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
            let dir = block_on(backing.inner.mkdir(backing.root(), b"dir", None, &Default::default())).unwrap();
            backing.forget(dir.entry.ino, 1).unwrap();
            seed(&backing.inner, b"/dir/first", b"one");
            seed(&backing.inner, b"/dir/second", b"two");
            let other = Arc::new(MemoryVfs::new().fuse());
            let fs = if in_upper { OverlayFuse::new(other.clone(), backing.clone()) }
                else { OverlayFuse::new(backing.clone(), other.clone()) }.unwrap();
            let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
            let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
            *backing.directory_name.lock().unwrap() = Some(name.clone());
            let error = fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap_err();
            assert!(error.starts_with("EIO:"), "upper={in_upper}, name={name:?}: {error}");
            *backing.directory_name.lock().unwrap() = None;
            assert!(fs.readdir(dir.ino, dh, 1, 10, &Default::default()).unwrap_err().starts_with("EINVAL:"));
            let page = fs.readdir(dir.ino, dh, 0, 10, &Default::default()).unwrap();
            assert!(page.eof);
            assert_eq!(page.entries.iter().map(|entry| (entry.name.as_slice(), entry.cookie)).collect::<Vec<_>>(),
                [(b"first".as_slice(), 1), (b"second".as_slice(), 2)]);
            fs.releasedir(dir.ino, dh).unwrap();
            fs.forget(dir.ino, 1).unwrap();
            block_on(fs.destroy()).unwrap();
            assert_eq!(backing.directory_releases.load(Ordering::Relaxed), 1);
            block_on(backing.destroy()).unwrap(); block_on(other.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_batches_directory_reads_without_losing_shadowed_entries_or_cookie_replay() {
    use std::sync::atomic::Ordering;
    let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    for layer in [&lower, &upper] {
        let dir = block_on(layer.inner.mkdir(layer.root(), b"dir", Some(0o755), &Default::default())).unwrap();
        layer.forget(dir.entry.ino, 1).unwrap();
    }
    for index in 0..300 {
        let path = format!("/dir/file{index:03}");
        seed(&lower.inner, path.as_bytes(), b"lower");
        if index < 100 { seed(&upper.inner, path.as_bytes(), b"upper"); }
    }
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
    let page = fs.readdir(dir.ino, dh, 0, 400, &Default::default()).unwrap();
    assert!(page.eof);
    assert_eq!(page.entries.len(), 300);
    for (index, entry) in page.entries.iter().enumerate() {
        assert_eq!(entry.name, format!("file{index:03}").as_bytes());
        assert_eq!(entry.cookie, index as u64 + 1);
    }
    assert_eq!(upper.pages.load(Ordering::Relaxed), 1, "upper directory must fit in one bounded page");
    assert_eq!(lower.pages.load(Ordering::Relaxed), 3, "lower directory must use bounded batches");
    let replay = fs.readdir(dir.ino, dh, 90, 30, &Default::default()).unwrap();
    assert_eq!(replay.entries, page.entries[90..120]);
    assert!(!replay.eof);
    let cancel = safe_bash_rust::CancellationToken::new();
    let canceled = cancel.clone();
    upper.on("forget", move || canceled.cancel());
    assert!(fs.readdir(dir.ino, dh, 0, 400, &FuseOptions { cancel: Some(&cancel), ..Default::default() })
        .unwrap_err().starts_with("ECANCELED:"));
    assert!(upper.hooks.lock().unwrap().is_empty());
    fs.releasedir(dir.ino, dh).unwrap();
    fs.forget(dir.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_reuses_issued_directory_cookies_after_backward_seeks() {
    use std::sync::atomic::Ordering;
    for layer in ["upper", "lower", "mixed"] {
        let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
        let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
        for backing in [&lower, &upper] {
            let dir = block_on(backing.inner.mkdir(backing.root(), b"dir", Some(0o755), &Default::default())).unwrap();
            backing.forget(dir.entry.ino, 1).unwrap();
        }
        for index in 0..1024 {
            let path = format!("/dir/file{index:04}");
            seed(if layer == "upper" { &upper.inner } else { &lower.inner }, path.as_bytes(), b"");
            if layer == "mixed" && index < 512 { seed(&upper.inner, path.as_bytes(), b""); }
        }
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let dh = fs.opendir(dir.ino, &Default::default()).unwrap();
        let mut pages = std::collections::HashMap::new();
        let mut offset = 0;
        loop {
            let page = fs.readdir(dir.ino, dh, offset, 16, &Default::default()).unwrap();
            let eof = page.eof;
            let next = page.entries.last().map_or(offset, |entry| entry.cookie);
            pages.insert(offset, page);
            if eof { break; }
            offset = next;
        }
        // Revisit an evicted early position and the final page without replaying
        // the prefix on every read. Zero-size probes must not change positions.
        for cookie in [16, 1008] {
            lower.pages.store(0, Ordering::Relaxed);
            upper.pages.store(0, Ordering::Relaxed);
            for _ in 0..8 {
                let probe = fs.readdir(dir.ino, dh, cookie, 0, &Default::default()).unwrap();
                assert!(probe.entries.is_empty());
                assert!(!probe.eof);
                let mut page = fs.readdir(dir.ino, dh, cookie, 16, &Default::default()).unwrap();
                assert_eq!(page.entries, pages[&cookie].entries);
                assert_eq!(page.eof, pages[&cookie].eof);
                page.entries[0].name.fill(0);
            }
            let reads = lower.pages.load(Ordering::Relaxed) + upper.pages.load(Ordering::Relaxed);
            assert!(reads <= 10, "{layer} cookie {cookie}: {reads} backing reads for eight replays");
        }
        let rewind = fs.readdir(dir.ino, dh, 0, 16, &Default::default()).unwrap();
        assert_eq!(rewind.entries, pages[&0].entries);
        assert!(fs.readdir(dir.ino, dh, 1025, 1, &Default::default()).unwrap_err().starts_with("EINVAL:"));
        seed(&upper.inner, b"/dir/new", b"");
        assert!(fs.readdir(dir.ino, dh, 1008, 16, &Default::default()).unwrap_err().starts_with("EAGAIN:"));
        fs.releasedir(dir.ino, dh).unwrap();
        fs.forget(dir.ino, 1).unwrap();
        assert_eq!(lower.directory_releases.load(Ordering::Relaxed), 1);
        assert_eq!(upper.directory_releases.load(Ordering::Relaxed), 1);
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rejects_backing_cookie_cycles_even_when_every_lower_entry_is_shadowed() {
    let lower = Arc::new(CallbackFs {
        cycle: true,
        ..CallbackFs::new(MemoryVfs::new().fuse())
    });
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(upper.as_ref(), b"/shared", b"upper");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let reason = fs
        .readdir(fs.root(), dh, 0, 10, &Default::default())
        .unwrap_err();
    assert!(reason.starts_with("EIO:"), "{reason}");
    assert!(lower.pages.load(std::sync::atomic::Ordering::Relaxed) < 16);
    fs.releasedir(fs.root(), dh).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_open_does_not_publish_a_handle_after_backing_callback_destroys_it() {
    let inner = MemoryVfs::new().fuse();
    seed(&inner, b"/file", b"data");
    let lower = Arc::new(CallbackFs::new(inner));
    let fs = Arc::new(OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap());
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let weak = Arc::downgrade(&fs);
    lower.on("opened", move || {
        drop(weak.upgrade().unwrap().destroy());
    });
    let reason = block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &Default::default(),
    ))
    .unwrap_err();
    assert!(reason.starts_with("EBADF:"), "{reason}");
    assert_eq!(lower.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_refuses_to_split_a_lower_hardlink_group_during_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let source = lower
        .lookup(lower.root(), b"file", &Default::default())
        .unwrap();
    let alias =
        block_on(lower.link(source.ino, lower.root(), b"alias", &Default::default())).unwrap();
    lower.forget(source.ino, 1).unwrap();
    lower.forget(alias.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let reason = block_on(fs.open(
        file.ino,
        &FuseOpenOptions {
            access: FuseAccess::Write,
            synchronization: None,
            write_operation: Some(FuseWriteOperation::Write),
            special: None,
        },
        &Default::default(),
    ))
    .unwrap_err();
    assert!(reason.starts_with("ENOTSUP:"), "{reason}");
    assert!(
        upper
            .lookup(upper.root(), b"file", &Default::default())
            .unwrap_err()
            .starts_with("ENOENT:")
    );
    assert_eq!(
        block_on(read_fuse_file(
            lower.as_ref(),
            b"/alias",
            &Default::default()
        ))
        .unwrap(),
        b"original"
    );
    fs.forget(file.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_copy_up_reuses_its_retained_inode_on_subsequent_and_racing_lookup() {
    for racing in [false, true] {
        let inner = MemoryVfs::new().fuse();
        seed(&inner, b"/file", b"original");
        let lower = Arc::new(CallbackFs::new(inner));
        let fs =
            Arc::new(OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap());
        let first = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let weak = Arc::downgrade(&fs);
        let copy = move || {
            let fs = weak.upgrade().unwrap();
            let fh = block_on(fs.open(
                first.ino,
                &FuseOpenOptions {
                    access: FuseAccess::Write,
                    synchronization: None,
                    write_operation: Some(FuseWriteOperation::Write),
                    special: None,
                },
                &Default::default(),
            ))
            .unwrap();
            fs.write(first.ino, fh, 0, b"new", &Default::default())
                .unwrap();
            fs.release(first.ino, fh, &Default::default()).unwrap();
        };
        if racing {
            lower.on("lookup", copy);
        } else {
            copy();
        }
        let same = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        assert_eq!(same.ino, first.ino, "racing={racing}");
        let fh = block_on(fs.open(
            same.ino,
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            fs.read(same.ino, fh, 0, 3, &Default::default()).unwrap(),
            b"new"
        );
        fs.release(same.ino, fh, &Default::default()).unwrap();
        fs.forget(first.ino, 2).unwrap();
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rejects_invalid_lower_open_kinds_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    let link = block_on(lower.symlink(lower.root(), b"link", b"dir", &Default::default())).unwrap();
    lower.forget(link.ino, 1).unwrap();
    seed(lower.as_ref(), b"/file", b"data");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    for (name, special, code) in [
        (b"dir".as_slice(), None, "EISDIR:"),
        (b"link", None, "ELOOP:"),
        (b"file", Some(FuseSpecialType::Character), "ENOTSUP:"),
    ] {
        let entry = fs.lookup(fs.root(), name, &Default::default()).unwrap();
        let reason = block_on(fs.open(
            entry.ino,
            &FuseOpenOptions {
                access: FuseAccess::Write,
                synchronization: None,
                write_operation: Some(FuseWriteOperation::Write),
                special,
            },
            &Default::default(),
        ))
        .unwrap_err();
        assert!(reason.starts_with(code), "{reason}");
        assert!(
            upper
                .lookup(upper.root(), name, &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
        fs.forget(entry.ino, 1).unwrap();
    }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_lookup_during_upper_commit_returns_retry_without_splitting_identity() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    let fs = Arc::new(OverlayFuse::new(lower, upper.clone()).unwrap());
    let first = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let weak = Arc::downgrade(&fs);
    let result = Arc::new(std::sync::Mutex::new(None));
    let observed = result.clone();
    upper.on("published", move || {
        let fs = weak.upgrade().unwrap();
        let lookup = fs.lookup(fs.root(), b"file", &Default::default());
        if let Ok(entry) = &lookup {
            fs.forget(entry.ino, 1).unwrap();
        }
        *observed.lock().unwrap() = Some(lookup);
    });
    let fh = block_on(fs.open(
        first.ino,
        &FuseOpenOptions {
            access: FuseAccess::Write,
            synchronization: None,
            write_operation: Some(FuseWriteOperation::Write),
            special: None,
        },
        &Default::default(),
    ))
    .unwrap();
    let reason = result.lock().unwrap().take().unwrap().unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    let same = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert_eq!(same.ino, first.ino);
    fs.release(first.ino, fh, &Default::default()).unwrap();
    fs.forget(first.ino, 2).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_checks_every_copy_up_parent_before_acquiring_the_source() {
    for deny_grandparent in [false, true] {
        let inner = MemoryVfs::new().fuse();
        let first = block_on(inner.mkdir(inner.root(), b"a", Some(0o755), &Default::default())).unwrap();
        let second =
            block_on(inner.mkdir(first.entry.ino, b"b", Some(0o755), &Default::default())).unwrap();
        seed(&inner, b"/a/b/file", b"original");
        let denied = if deny_grandparent {
            first.entry.ino
        } else {
            second.entry.ino
        };
        block_on(inner.setattr(
            denied,
            &FuseAttributes {
                mode: Some(0o555),
                ..Default::default()
            },
            None,
            &Default::default(),
        ))
        .unwrap();
        inner.forget(first.entry.ino, 1).unwrap();
        inner.forget(second.entry.ino, 1).unwrap();
        let lower = Arc::new(GatedFs {
            inner,
            gate: safe_bash_rust::CancellationToken::new(),
        });
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let a = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
        let b = fs.lookup(a.ino, b"b", &Default::default()).unwrap();
        let file = fs.lookup(b.ino, b"file", &Default::default()).unwrap();
        let admission = fs.access(file.ino, 2, &Default::default());
        let options = FuseMutationOptions::default();
        let mode = FuseOpenOptions {
            access: FuseAccess::Write,
            synchronization: None,
            write_operation: Some(FuseWriteOperation::Write),
            special: None,
        };
        let mut opening = fs.open(file.ino, &mode, &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        let result = opening.as_mut().poll(&mut cx);
        assert!(
            matches!(result, std::task::Poll::Ready(Err(ref reason)) if reason.starts_with("EACCES:")),
            "grandparent={deny_grandparent}: {result:?}"
        );
        assert!(admission.unwrap_err().starts_with("EACCES:"));
        drop(opening);
        fs.access(file.ino, 4, &Default::default()).unwrap();
        assert!(
            upper
                .lookup(upper.root(), b"a", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
        for entry in [file, b, a] {
            fs.forget(entry.ino, 1).unwrap();
        }
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_mkdir_copies_its_parent_and_invalidates_existing_directory_handles() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let created = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(created.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let dh = fs.opendir(parent.ino, &Default::default()).unwrap();
    let created = block_on(fs.mkdir(parent.ino, b"child", Some(0o700), &Default::default())).unwrap();
    assert_eq!(created.entry.stat.metadata.mode, 0o40700);
    let same = fs.lookup(parent.ino, b"child", &Default::default()).unwrap();
    assert_eq!(same.ino, created.entry.ino);
    assert!(fs.readdir(parent.ino, dh, 0, 10, &Default::default()).unwrap_err().starts_with("EAGAIN:"));
    fs.releasedir(parent.ino, dh).unwrap();
    let lower_parent = lower.lookup(lower.root(), b"parent", &Default::default()).unwrap();
    assert!(lower.lookup(lower_parent.ino, b"child", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    lower.forget(lower_parent.ino, 1).unwrap();
    fs.forget(created.entry.ino, 2).unwrap();
    fs.forget(parent.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
    let upper_parent = upper.lookup(upper.root(), b"parent", &Default::default()).unwrap();
    let upper_child = upper.lookup(upper_parent.ino, b"child", &Default::default()).unwrap();
    upper.forget(upper_child.ino, 1).unwrap(); upper.forget(upper_parent.ino, 1).unwrap();
}

#[test]
fn overlay_mkdir_rejects_a_stale_lower_ancestor_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let created = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(created.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"parent".to_vec(), ino: parent.ino }];
    block_on(lower.rename(lower.root(), b"parent", lower.root(), b"moved", &Default::default())).unwrap();
    let reason = block_on(fs.mkdir(parent.ino, b"child", Some(0o755), &FuseMkdirOptions {
        mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() }, ..Default::default()
    })).unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}


#[test]
fn overlay_mkdir_checks_lower_authority_at_the_backing_commit() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let created = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(created.entry.ino, 1).unwrap();
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"parent".to_vec(), ino: parent.ino }];
    let options = FuseMkdirOptions { mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() }, ..Default::default() };
    let mut pending = fs.mkdir(parent.ino, b"child", Some(0o755), &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    block_on(lower.rename(lower.root(), b"parent", lower.root(), b"moved", &Default::default())).unwrap();
    upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_mkdir_cancellation_and_destruction_drain_a_pending_upper() {
    for destroy in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseMkdirOptions { mutation: FuseMutationOptions {
            operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default()
        }, ..Default::default() };
        let mut pending = fs.mkdir(fs.root(), b"child", Some(0o755), &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        let mut destruction = if destroy { Some(fs.destroy()) } else { cancel.cancel(); None };
        if let Some(future) = &mut destruction { assert!(future.as_mut().poll(&mut cx).is_pending()); }
        assert!(block_on(pending).unwrap_err().starts_with(if destroy { "EBADF:" } else { "ECANCELED:" }));
        if let Some(future) = destruction { block_on(future).unwrap(); }
        assert!(upper.lookup(upper.root(), b"child", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        block_on(fs.destroy()).unwrap();
    }
}


#[test]
fn overlay_mkdir_keeps_forgotten_ancestors_until_commit() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let directory = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(directory.entry.ino, 1).unwrap();
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"parent".to_vec(), ino: parent.ino }];
    let options = FuseMkdirOptions { mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() }, ..Default::default() };
    let mut pending = fs.mkdir(parent.ino, b"child", Some(0o755), &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    fs.forget(parent.ino, 1).unwrap();
    upper.gate.cancel();
    let child = block_on(pending).unwrap();
    fs.forget(child.entry.ino, 1).unwrap();
    assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_conditional_mkdir_refuses_unobservable_lower_before_copy_up() {
    let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    let created = block_on(lower.inner.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(created.entry.ino, 1).unwrap();
    let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let reason = block_on(fs.mkdir(parent.ino, b"child", Some(0o755), &FuseMkdirOptions {
        expected: FuseExpected::Absent, ..Default::default()
    })).unwrap_err();
    assert!(reason.starts_with("ENOTSUP:"), "{reason}");
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).is_err(), "unsupported conditional mkdir copied the parent");
    fs.forget(parent.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_mkdir_retires_its_lookup_when_the_backing_callback_destroys_the_view() {
    let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    seed(&lower.inner, b"/exists", b"data");
    let fs = Arc::new(OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap());
    let callback = fs.clone();
    lower.on("lookup", move || {
        let mut destruction = callback.destroy();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(destruction.as_mut().poll(&mut cx).is_pending());
    });
    assert!(block_on(fs.mkdir(fs.root(), b"exists", Some(0o755), &Default::default())).is_err());
    block_on(fs.destroy()).unwrap();
}

#[test]
fn queued_overlay_mkdir_keeps_admitted_parent_after_forget() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let original = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(original.entry.ino, 1).unwrap();
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let options = FuseMkdirOptions::default();
    let mut first = fs.mkdir(fs.root(), b"block", Some(0o755), &options);
    let mut second = fs.mkdir(parent.ino, b"child", Some(0o755), &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(first.as_mut().poll(&mut cx).is_pending());
    assert!(second.as_mut().poll(&mut cx).is_pending());
    fs.forget(parent.ino, 1).unwrap();
    drop(first);
    upper.gate.cancel();
    let child = block_on(second).unwrap();
    fs.forget(child.entry.ino, 1).unwrap();
    assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_copies_parent_preserves_target_and_invalidates_directory() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let dh = fs.opendir(parent.ino, &Default::default()).unwrap();
    let target = b"../missing/target";
    let link = block_on(fs.symlink(parent.ino, b"link", target, &Default::default())).unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), target);
    let same = fs.lookup(parent.ino, b"link", &Default::default()).unwrap();
    assert_eq!(link.ino, same.ino);
    assert!(fs.readdir(parent.ino, dh, 0, 10, &Default::default()).unwrap_err().starts_with("EAGAIN:"));
    fs.releasedir(parent.ino, dh).unwrap();
    let original = lower.lookup(lower.root(), b"parent", &Default::default()).unwrap();
    assert!(lower.lookup(original.ino, b"link", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    lower.forget(original.ino, 1).unwrap();
    fs.forget(link.ino, 2).unwrap(); fs.forget(parent.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_rejects_existing_entries_and_invalid_targets_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    seed(lower.as_ref(), b"/parent/exists", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    assert!(block_on(fs.symlink(parent.ino, b"exists", b"target", &Default::default())).unwrap_err().starts_with("EEXIST:"));
    for target in [b"".as_slice(), b"bad\0target".as_slice()] {
        assert!(block_on(fs.symlink(parent.ino, b"link", target, &Default::default())).unwrap_err().starts_with("EINVAL:"));
    }
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/parent/exists", &Default::default())).unwrap(), b"original");
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_checks_forgotten_ancestor_authority_at_commit() {
    for rename in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let dir = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
        lower.forget(dir.entry.ino, 1).unwrap();
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
        let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"parent".to_vec(), ino: parent.ino }];
        let options = FuseMutationOptions { ancestors: &ancestors, ..Default::default() };
        let mut pending = fs.symlink(parent.ino, b"link", b"target", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        fs.forget(parent.ino, 1).unwrap();
        if rename { block_on(lower.rename(lower.root(), b"parent", lower.root(), b"moved", &Default::default())).unwrap(); }
        upper.gate.cancel();
        if rename {
            assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
            assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        } else {
            let entry = block_on(pending).unwrap();
            assert_eq!(fs.readlink(entry.ino, &Default::default()).unwrap(), b"target");
            fs.forget(entry.ino, 1).unwrap();
        }
        assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_symlink_cancellation_and_destruction_drain_pending_creation() {
    for destroy in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() };
        let mut pending = fs.symlink(fs.root(), b"link", b"target", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        let mut destruction = if destroy { Some(fs.destroy()) } else { cancel.cancel(); None };
        if let Some(future) = &mut destruction { assert!(future.as_mut().poll(&mut cx).is_pending()); }
        assert!(block_on(pending).unwrap_err().starts_with(if destroy { "EBADF:" } else { "ECANCELED:" }));
        if let Some(future) = destruction { block_on(future).unwrap(); }
        assert!(upper.lookup(upper.root(), b"link", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_setattr_copies_lower_and_keeps_old_reader_and_identity() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let stat = block_on(fs.setattr(file.ino, &FuseAttributes { size: Some(3), mode: Some(0o600), mtime_ns: Some(1_234_000_000), ..Default::default() }, None, &FuseSetattrOptions { expected: file.stat.revision.clone(), ..Default::default() })).unwrap();
    assert_eq!(stat.metadata.size, 3); assert_eq!(stat.metadata.mode, 0o100600); assert_eq!(stat.mtime_ns, Some(1_234_000_000));
    assert_eq!(fs.read(file.ino, fh, 0, 20, &Default::default()).unwrap(), b"original");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"ori");
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
    let same = fs.lookup(fs.root(), b"file", &Default::default()).unwrap(); assert_eq!(file.ino, same.ino);
    fs.release(file.ino, fh, &Default::default()).unwrap(); fs.forget(file.ino, 2).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_resize_copies_only_the_retained_prefix_within_upper_limits() {
    for size in [0, 3, 65_537, 131_075] {
        let payload = vec![42; 131_073];
        let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
        seed(&lower.inner, b"/file", &payload);
        let upper = Arc::new(MemoryVfs::with_limits(safe_bash_rust::vfs::memory::MemoryVfsLimits {
            max_file_bytes: size,
            ..Default::default()
        }).unwrap().fuse());
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let result = block_on(fs.setattr(file.ino, &FuseAttributes {
            size: Some(size as u64), ..Default::default()
        }, None, &Default::default()));
        assert!(result.is_ok(), "resize to {size}: {result:?}");
        let copied = size.min(payload.len());
        let reads = lower.reads.lock().unwrap().clone();
        if size < payload.len() {
            assert_eq!(reads.iter().map(|(_, length)| length).sum::<usize>(), copied);
            assert!(reads.iter().all(|(offset, length)| *offset as usize + length <= copied));
        }
        assert_eq!(lower.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        let mut expected = payload.clone();
        expected.resize(size, 0);
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), expected);
        assert_eq!(block_on(read_fuse_file(&lower.inner, b"/file", &Default::default())).unwrap(), payload);
        fs.forget(file.ino, 1).unwrap();
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_resize_rejects_a_changed_source_even_when_discarding_its_suffix() {
    for size in [0, 3] {
        let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
        seed(&lower.inner, b"/file", b"original");
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let writer = lower.clone();
        lower.on(if size == 0 { "opened" } else { "read" }, move || {
            seed(&writer.inner, b"/file", b"changed");
        });
        let error = block_on(fs.setattr(file.ino, &FuseAttributes {
            size: Some(size), ..Default::default()
        }, None, &Default::default())).unwrap_err();
        assert!(error.starts_with("EAGAIN:"), "{error}");
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(lower.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"changed");
        fs.forget(file.ino, 1).unwrap();
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_setattr_refuses_stale_revisions_and_readonly_lower_resize_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    assert!(block_on(fs.setattr(file.ino, &FuseAttributes { size: Some(0), ..Default::default() }, Some(fh), &Default::default())).unwrap_err().starts_with("EBADF:"));
    seed(lower.as_ref(), b"/file", b"changed");
    assert!(block_on(fs.setattr(file.ino, &FuseAttributes { mode: Some(0o600), ..Default::default() }, None, &FuseSetattrOptions { expected: file.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.release(file.ino, fh, &Default::default()).unwrap(); fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_setattr_updates_retained_upper_handle_after_unlink() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(upper.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::ReadWrite, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    fs.forget(file.ino, 1).unwrap();
    block_on(upper.unlink(upper.root(), b"file", &Default::default())).unwrap();
    seed(upper.as_ref(), b"/file", b"replacement");
    let stat = block_on(fs.setattr(file.ino, &FuseAttributes { size: Some(3), ..Default::default() }, Some(fh), &Default::default())).unwrap();
    assert_eq!(stat.metadata.size, 3);
    assert_eq!(fs.read(file.ino, fh, 0, 20, &Default::default()).unwrap(), b"ori");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"replacement");
    fs.release(file.ino, fh, &Default::default()).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_refuses_a_lower_entry_created_while_upper_is_pending() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let options = FuseMutationOptions::default();
    let mut pending = fs.symlink(fs.root(), b"link", b"target", &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    seed(lower.as_ref(), b"/link", b"concurrent");
    upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"link", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/link", &Default::default())).unwrap(), b"concurrent");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_refuses_unobservable_lower_before_copy_up() {
    let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    let dir = block_on(lower.inner.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    lower.forget(dir.entry.ino, 1).unwrap();
    let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    assert!(block_on(fs.symlink(parent.ino, b"link", b"target", &Default::default())).unwrap_err().starts_with("ENOTSUP:"));
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_setattr_checks_lower_revision_at_the_upper_commit_after_forget() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FuseSetattrOptions { expected: file.stat.revision, ..Default::default() };
    let attributes = FuseAttributes { size: Some(3), mode: Some(0o600), ..Default::default() };
    let mut pending = fs.setattr(file.ino, &attributes, None, &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    fs.forget(file.ino, 1).unwrap(); seed(lower.as_ref(), b"/file", b"changed"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert!(fs.getattr(file.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"changed");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_interrupted_resize_retires_copy_up_before_the_next_mutation() {
    for abandon in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        seed(lower.as_ref(), b"/file", b"original");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseSetattrOptions { mutation: FuseMutationOptions {
            operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default()
        }, ..Default::default() };
        let attributes = FuseAttributes { size: Some(3), ..Default::default() };
        let mut pending = fs.setattr(file.ino, &attributes, None, &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        fs.forget(file.ino, 1).unwrap();
        seed(lower.as_ref(), b"/file", b"changed");
        cancel.cancel();
        upper.gate.cancel();
        if abandon { drop(pending); }
        else { assert!(block_on(pending).unwrap_err().starts_with("ECANCELED:")); }
        seed(&fs, b"/other", b"next mutation");
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"changed");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_setattr_cancellation_and_destruction_preserve_backing_metadata() {
    for destroy in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        seed(&upper.inner, b"/file", b"original");
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseSetattrOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let attributes = FuseAttributes { size: Some(0), ..Default::default() };
        let mut pending = fs.setattr(file.ino, &attributes, None, &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(file.ino, 1).unwrap();
        let mut destruction = if destroy { Some(fs.destroy()) } else { cancel.cancel(); None };
        if let Some(future) = &mut destruction { assert!(future.as_mut().poll(&mut cx).is_pending()); }
        assert!(block_on(pending).unwrap_err().starts_with(if destroy { "EBADF:" } else { "ECANCELED:" }));
        if let Some(future) = destruction { block_on(future).unwrap(); }
        assert_eq!(block_on(read_fuse_file(&upper.inner, b"/file", &Default::default())).unwrap(), b"original");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_conditional_setattr_preserves_a_concurrent_upper_write_after_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(CallbackFs { delegate_unlink: true, ..CallbackFs::new(MemoryVfs::new().fuse()) });
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let callback = upper.clone();
    upper.on("published", move || seed(&callback.inner, b"/file", b"concurrent"));
    let reason = block_on(fs.setattr(file.ino, &FuseAttributes { size: Some(3), ..Default::default() }, None, &FuseSetattrOptions { expected: file.stat.revision, ..Default::default() })).unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"concurrent");
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_mkdir_refuses_a_lower_entry_created_while_upper_is_pending() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let options = FuseMkdirOptions::default();
    let mut pending = fs.mkdir(fs.root(), b"directory", Some(0o755), &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    seed(lower.as_ref(), b"/directory", b"concurrent");
    upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"directory", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/directory", &Default::default())).unwrap(), b"concurrent");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_copies_lower_without_changing_old_readers() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let old = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let created = block_on(fs.create(fs.root(), b"file", &FuseCreateOptions {
        flag: FuseCreateFlag::Append, access: FuseAccess::ReadWrite,
        expected: FuseExpected::Revision(file.stat.revision.clone().unwrap()), ..Default::default()
    })).unwrap();
    assert_eq!(created.entry.ino, file.ino);
    assert_eq!(created.creation, FuseCreation::Opened);
    fs.append(created.entry.ino, created.fh, b"+new", &Default::default()).unwrap();
    assert_eq!(fs.read(file.ino, old, 0, 64, &Default::default()).unwrap(), b"original");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"original+new");
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
    fs.release(file.ino, old, &Default::default()).unwrap(); fs.release(created.entry.ino, created.fh, &Default::default()).unwrap();
    fs.forget(file.ino, 2).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_is_exclusive_and_checks_lower_revision_before_effects() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { flag: FuseCreateFlag::WriteExclusive, ..Default::default() })).unwrap_err().starts_with("EEXIST:"));
    seed(lower.as_ref(), b"/file", b"changed");
    assert!(block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { expected: FuseExpected::Revision(file.stat.revision.unwrap()), ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_returns_a_retained_writable_handle_and_invalidates_directories() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let created = block_on(fs.create(fs.root(), b"new", &FuseCreateOptions { access: FuseAccess::ReadWrite, flag: FuseCreateFlag::WriteExclusive, mode: Some(0o600), ..Default::default() })).unwrap();
    assert_eq!(created.creation, FuseCreation::Created);
    assert_eq!(created.entry.stat.metadata.mode & 0o7777, 0o600);
    fs.forget(created.entry.ino, 1).unwrap();
    fs.write(created.entry.ino, created.fh, 0, b"hello", &Default::default()).unwrap();
    assert_eq!(fs.read(created.entry.ino, created.fh, 0, 64, &Default::default()).unwrap(), b"hello");
    assert!(fs.readdir(fs.root(), dh, 0, 10, &Default::default()).unwrap_err().starts_with("EAGAIN:"));
    fs.release(created.entry.ino, created.fh, &Default::default()).unwrap(); fs.releasedir(fs.root(), dh).unwrap();
    assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/new", &Default::default())).unwrap(), b"hello");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_refuses_a_lower_entry_created_while_upper_is_pending() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let options = FuseCreateOptions { flag: FuseCreateFlag::WriteExclusive, ..Default::default() };
    let mut pending = fs.create(fs.root(), b"file", &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending());
    seed(lower.as_ref(), b"/file", b"concurrent"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"concurrent");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_keeps_a_queued_parent_after_forget() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let parent = block_on(upper.inner.mkdir(upper.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    upper.forget(parent.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let options = FuseCreateOptions::default();
    let mut pending = fs.create(parent.ino, b"file", &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(parent.ino, 1).unwrap(); upper.gate.cancel();
    let created = block_on(pending).unwrap();
    fs.write(created.entry.ino, created.fh, 0, b"retained", &Default::default()).unwrap();
    fs.release(created.entry.ino, created.fh, &Default::default()).unwrap(); fs.forget(created.entry.ino, 1).unwrap();
    assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    assert_eq!(block_on(read_fuse_file(&upper.inner, b"/parent/file", &Default::default())).unwrap(), b"retained");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_conditional_create_preserves_a_concurrent_upper_write_after_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let callback = upper.clone(); upper.on("published", move || seed(&callback.inner, b"/file", b"concurrent"));
    let reason = block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { expected: FuseExpected::Revision(file.stat.revision.unwrap()), ..Default::default() })).unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"concurrent");
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_create_cancellation_and_destruction_release_acquired_lookup() {
    for destroy in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        seed(&upper.inner, b"/file", b"original");
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseCreateOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut pending = fs.create(fs.root(), b"file", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(file.ino, 1).unwrap();
        let mut destruction = if destroy { Some(fs.destroy()) } else { cancel.cancel(); None };
        if let Some(future) = &mut destruction { assert!(future.as_mut().poll(&mut cx).is_pending()); }
        assert!(block_on(pending).unwrap_err().starts_with(if destroy { "EBADF:" } else { "ECANCELED:" }));
        if let Some(future) = destruction { block_on(future).unwrap(); }
        assert_eq!(block_on(read_fuse_file(&upper.inner, b"/file", &Default::default())).unwrap(), b"original");
        assert!(fs.getattr(file.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_create_opens_existing_upper_files_in_a_readonly_parent() {
    for flag in [FuseCreateFlag::Write, FuseCreateFlag::Append] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        let dir = block_on(upper.mkdir(upper.root(), b"parent", Some(0o755), &Default::default())).unwrap();
        seed(upper.as_ref(), b"/parent/file", b"original");
        let link = block_on(upper.symlink(dir.entry.ino, b"link", b"file", &Default::default())).unwrap();
        upper.forget(link.ino, 1).unwrap();
        block_on(upper.setattr(dir.entry.ino, &FuseAttributes { mode: Some(0o555), ..Default::default() }, None, &Default::default())).unwrap();
        upper.forget(dir.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(lower, upper).unwrap();
        let dir = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
        let created = block_on(fs.create(dir.ino, b"file", &FuseCreateOptions { flag, ..Default::default() })).unwrap();
        assert_eq!(created.creation, if flag == FuseCreateFlag::Write { FuseCreation::Truncated } else { FuseCreation::Opened });
        fs.release(created.entry.ino, created.fh, &Default::default()).unwrap(); fs.forget(created.entry.ino, 1).unwrap();
        assert!(block_on(fs.create(dir.ino, b"link", &Default::default())).unwrap_err().starts_with("ELOOP:"));
        assert!(block_on(fs.create(dir.ino, b"new", &Default::default())).unwrap_err().starts_with("EACCES:"));
        fs.forget(dir.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

struct OverlaySource<'a> {
    next: Box<dyn FnMut() -> Result<Option<Vec<u8>>, String> + 'a>,
    closes: &'a std::cell::Cell<usize>,
}
impl FuseByteSource for OverlaySource<'_> {
    fn poll_next(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
        std::task::Poll::Ready((self.next)().transpose())
    }
    fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> {
        self.closes.set(self.closes.get() + 1);
        std::task::Poll::Ready(Ok(()))
    }
}

#[test]
fn overlay_publication_replaces_lower_atomically_and_keeps_old_readers() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let old = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let closes = std::cell::Cell::new(0); let mut chunks = vec![b"new".to_vec(), b" bytes".to_vec()].into_iter();
    let source = OverlaySource { next: Box::new(|| Ok(chunks.next())), closes: &closes };
    let published = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision.clone(), mode: Some(0o640), ..Default::default() })).unwrap();
    assert_ne!(published.entry.ino, file.ino);
    assert_eq!(closes.get(), 1);
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"new bytes");
    assert_eq!(fs.read(file.ino, old, 0, 64, &Default::default()).unwrap(), b"original");
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
    fs.release(file.ino, old, &Default::default()).unwrap(); fs.forget(file.ino, 1).unwrap(); fs.forget(published.entry.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_source_can_create_scratch_in_the_same_view() {
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let closes = std::cell::Cell::new(0); let mut emitted = false;
    let source = OverlaySource { closes: &closes, next: Box::new(|| {
        if emitted { return Ok(None); }
        emitted = true;
        let options = FuseCreateOptions::default();
        let mut create = fs.create(fs.root(), b"scratch", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        let std::task::Poll::Ready(result) = create.as_mut().poll(&mut cx) else { panic!("publication holds mutation slot during producer callback"); };
        let created = result?; fs.release(created.entry.ino, created.fh, &Default::default())?; fs.forget(created.entry.ino, 1)?;
        Ok(Some(b"published".to_vec()))
    }) };
    let published = block_on(fs.publish(fs.root(), b"output", Box::new(source), &Default::default())).unwrap();
    assert_eq!(closes.get(), 1);
    assert_eq!(block_on(read_fuse_file(&fs, b"/output", &Default::default())).unwrap(), b"published");
    assert_eq!(block_on(read_fuse_file(&fs, b"/scratch", &Default::default())).unwrap(), b"");
    fs.forget(published.entry.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_checks_lower_at_commit_and_preserves_intervening_write() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let closes = std::cell::Cell::new(0); let mut emitted = false;
    let source = OverlaySource { closes: &closes, next: Box::new(|| {
        if emitted { return Ok(None); } emitted = true;
        seed(lower.as_ref(), b"/file", b"concurrent"); Ok(Some(b"replacement".to_vec()))
    }) };
    let reason = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, ..Default::default() })).unwrap_err();
    assert!(reason.starts_with("EAGAIN:"), "{reason}"); assert_eq!(closes.get(), 1);
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"concurrent");
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_preserves_upper_identity_and_failure_keeps_old_bytes() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(upper.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let fh = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let closes = std::cell::Cell::new(0); let mut chunks = vec![b"new".to_vec()].into_iter();
    let source = OverlaySource { next: Box::new(|| Ok(chunks.next())), closes: &closes };
    let published = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() })).unwrap();
    assert_eq!(published.entry.ino, file.ino);
    assert_eq!(fs.read(file.ino, fh, 0, 64, &Default::default()).unwrap(), b"new");
    let source = OverlaySource { next: Box::new(|| Err("source failed".into())), closes: &closes };
    assert_eq!(block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: published.entry.stat.revision, ..Default::default() })).unwrap_err(), "source failed");
    assert_eq!(closes.get(), 2);
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"new");
    fs.release(file.ino, fh, &Default::default()).unwrap(); fs.forget(file.ino, 2).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_checks_limits_with_or_without_owned_cleanup() {
    for own_cleanup in [false, true] {
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
        let closes = std::cell::Cell::new(0); let polls = std::cell::Cell::new(0);
        let source = OverlaySource { closes: &closes, next: Box::new(|| { polls.set(polls.get()+1); Ok(Some(b"too large".to_vec())) }) };
        let reason = block_on(fs.publish(fs.root(), b"new", Box::new(source), &FusePublicationOptions { max_bytes: Some(3), own_cleanup, ..Default::default() })).unwrap_err();
        assert!(reason.starts_with("EFBIG:"), "{reason}");
        assert_eq!(polls.get(), 1); assert_eq!(closes.get(), 1);
        assert!(fs.lookup(fs.root(), b"new", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_publication_cancellation_destruction_and_drop_retire_source_and_lookup() {
    struct PendingSource<'a> {
        ready: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + 'a>>,
        closes: &'a std::cell::Cell<usize>, dropped: &'a std::cell::Cell<bool>,
    }
    impl Drop for PendingSource<'_> { fn drop(&mut self) { self.dropped.set(true); } }
    impl FuseByteSource for PendingSource<'_> {
        fn poll_next(&mut self, cx: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> { self.ready.as_mut().poll(cx).map(|_| None) }
        fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> { self.closes.set(self.closes.get()+1); std::task::Poll::Ready(Ok(())) }
    }
    for action in ["cancel", "destroy", "drop"] {
        let upper = Arc::new(MemoryVfs::new().fuse()); seed(upper.as_ref(), b"/file", b"original");
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let ready = safe_bash_rust::CancellationToken::new(); let cancel = safe_bash_rust::CancellationToken::new();
        let closes = std::cell::Cell::new(0); let dropped = std::cell::Cell::new(false);
        let options = FusePublicationOptions { expected: file.stat.revision, mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let source = PendingSource { ready: Box::pin(ready.cancelled()), closes: &closes, dropped: &dropped };
        let mut pending = fs.publish(fs.root(), b"file", Box::new(source), &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(file.ino, 1).unwrap();
        let mut destruction = (action == "destroy").then(|| fs.destroy());
        if let Some(future) = &mut destruction { assert!(future.as_mut().poll(&mut cx).is_pending()); }
        if action == "drop" { drop(pending); }
        else {
            if action == "cancel" { cancel.cancel(); }
            assert!(block_on(pending).unwrap_err().starts_with(if action == "destroy" { "EBADF:" } else { "ECANCELED:" }));
            assert_eq!(closes.get(), 1);
        }
        assert!(dropped.get());
        if let Some(future) = destruction { block_on(future).unwrap(); }
        assert!(fs.getattr(file.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_anonymous_file_is_retained_without_a_directory_entry() {
    let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
    let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
    let before = fs.readdir(fs.root(), dh, 0, 10, &Default::default()).unwrap().entries;
    let file = block_on(fs.create_anonymous(fs.root(), 0o640, &Default::default())).unwrap();
    assert_eq!(file.creation, FuseCreation::Created); assert_eq!(file.entry.stat.metadata.nlink, Some(0));
    assert_eq!(file.entry.stat.metadata.mode & 0o7777, 0o640);
    fs.write(file.entry.ino, file.fh, 0, b"private", &Default::default()).unwrap();
    assert_eq!(fs.readdir(fs.root(), dh, 0, 10, &Default::default()).unwrap().entries, before); fs.releasedir(fs.root(), dh).unwrap();
    fs.forget(file.entry.ino, 1).unwrap();
    assert_eq!(fs.read(file.entry.ino, file.fh, 0, 64, &Default::default()).unwrap(), b"private");
    block_on(fs.setattr(file.entry.ino, &FuseAttributes { size: Some(3), ..Default::default() }, Some(file.fh), &Default::default())).unwrap();
    assert_eq!(fs.read(file.entry.ino, file.fh, 0, 64, &Default::default()).unwrap(), b"pri");
    fs.release(file.entry.ino, file.fh, &Default::default()).unwrap();
    assert!(fs.getattr(file.entry.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_anonymous_creation_checks_parent_and_mode_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"parent", Some(0o555), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    seed(lower.as_ref(), b"/file", b"data");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    assert!(block_on(fs.create_anonymous(fs.root(), 0o10000, &Default::default())).unwrap_err().starts_with("EINVAL:"));
    assert!(block_on(fs.create_anonymous(file.ino, 0o600, &Default::default())).unwrap_err().starts_with("ENOTDIR:"));
    assert!(block_on(fs.create_anonymous(parent.ino, 0o600, &Default::default())).unwrap_err().starts_with("EACCES:"));
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap(); fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_anonymous_creation_keeps_parent_while_pending_and_cleans_on_cancel() {
    for cancel_operation in [false, true] {
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let parent = block_on(upper.inner.mkdir(upper.root(), b"parent", Some(0o755), &Default::default())).unwrap(); upper.forget(parent.entry.ino, 1).unwrap();
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new(); let options = FuseOptions { cancel: Some(&cancel), ..Default::default() };
        let mut pending = fs.create_anonymous(parent.ino, 0o600, &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(parent.ino, 1).unwrap();
        if cancel_operation { cancel.cancel(); } else { upper.gate.cancel(); }
        let result = block_on(pending);
        if cancel_operation { assert!(result.unwrap_err().starts_with("ECANCELED:")); }
        else {
            let file = result.unwrap(); fs.forget(file.entry.ino, 1).unwrap();
            fs.write(file.entry.ino, file.fh, 0, b"owned", &Default::default()).unwrap(); fs.release(file.entry.ino, file.fh, &Default::default()).unwrap();
        }
        assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_anonymous_cancellation_after_backing_acquisition_releases_private_file() {
    let upper = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
    let cancel = safe_bash_rust::CancellationToken::new(); let trigger = cancel.clone();
    upper.on("anonymous", move || trigger.cancel());
    let result = block_on(fs.create_anonymous(fs.root(), 0o600, &FuseOptions { cancel: Some(&cancel), ..Default::default() }));
    assert!(result.unwrap_err().starts_with("ECANCELED:"));
    assert_eq!(upper.releases.load(std::sync::atomic::Ordering::Relaxed), 1);
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_publication_replaces_lower_and_keeps_retained_target() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let link = block_on(lower.symlink(lower.root(), b"link", b"before", &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let before = fs.lookup(fs.root(), b"link", &Default::default()).unwrap();
    let after = block_on(fs.publish_symlink(fs.root(), b"link", b"after", &FusePublicationOptions { expected: before.stat.revision.clone(), ..Default::default() })).unwrap();
    assert_ne!(before.ino, after.ino);
    assert_eq!(fs.readlink(before.ino, &Default::default()).unwrap(), b"before");
    assert_eq!(fs.readlink(after.ino, &Default::default()).unwrap(), b"after");
    let current = fs.lookup(fs.root(), b"link", &Default::default()).unwrap(); assert_eq!(current.ino, after.ino);
    assert!(block_on(fs.publish_symlink(fs.root(), b"link", b"stale", &FusePublicationOptions { expected: before.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    fs.forget(before.ino, 1).unwrap(); fs.forget(after.ino, 2).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_publication_checks_target_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    for target in [b"".as_slice(), b"invalid\0target".as_slice()] {
        assert!(block_on(fs.publish_symlink(parent.ino, b"link", target, &Default::default())).unwrap_err().starts_with("EINVAL:"));
    }
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_symlink_publication_checks_lower_revision_at_the_upper_commit() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let options = FusePublicationOptions { expected: file.stat.revision, ..Default::default() };
    let mut pending = fs.publish_symlink(fs.root(), b"file", b"target", &options);
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(file.ino, 1).unwrap();
    seed(lower.as_ref(), b"/file", b"concurrent"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"concurrent"); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_hardlinks_copy_lower_and_share_upper_file_identity() {
    for in_upper in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(if in_upper { upper.as_ref() } else { lower.as_ref() }, b"/source", b"before");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let linked = block_on(fs.link(source.ino, fs.root(), b"linked", &Default::default())).unwrap();
        assert_eq!(linked.stat.metadata.nlink, Some(2));
        assert_eq!(linked.stat.metadata.identity, fs.getattr(source.ino, None, &Default::default()).unwrap().metadata.identity);
        seed(&fs, b"/linked", b"after");
        assert_eq!(block_on(read_fuse_file(&fs, b"/source", &Default::default())).unwrap(), b"after");
        if !in_upper { assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/source", &Default::default())).unwrap(), b"before"); }
        fs.forget(source.ino, 1).unwrap(); fs.forget(linked.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_hardlinks_publish_anonymous_files_and_symlinks_without_following() {
    let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper).unwrap();
    let private = block_on(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
    fs.write(private.entry.ino, private.fh, 0, b"private", &Default::default()).unwrap();
    let named = block_on(fs.link(private.entry.ino, fs.root(), b"named", &Default::default())).unwrap();
    assert_eq!(named.stat.metadata.nlink, Some(1));
    fs.forget(private.entry.ino, 1).unwrap(); fs.release(private.entry.ino, private.fh, &Default::default()).unwrap();
    assert_eq!(block_on(read_fuse_file(&fs, b"/named", &Default::default())).unwrap(), b"private");
    let symbolic = block_on(fs.symlink(fs.root(), b"symbolic", b"missing", &Default::default())).unwrap();
    let alias = block_on(fs.link(symbolic.ino, fs.root(), b"alias", &Default::default())).unwrap();
    assert_eq!(alias.stat.metadata.kind, safe_bash_rust::VfsEntryKind::Symlink);
    assert_eq!(fs.readlink(alias.ino, &Default::default()).unwrap(), b"missing");
    for ino in [named.ino, symbolic.ino, alias.ino] { fs.forget(ino, 1).unwrap(); }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_hardlink_conditionally_replaces_lower_target_and_rejects_stale_revision() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/target", b"old"); seed(upper.as_ref(), b"/source", b"new");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    let target = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
    assert!(block_on(fs.link(source.ino, fs.root(), b"target", &Default::default())).unwrap_err().starts_with("EEXIST:"));
    let options = FuseLinkOptions { expected: FuseExpected::Revision(target.stat.revision.unwrap()), ..Default::default() };
    let linked = block_on(fs.link(source.ino, fs.root(), b"target", &options)).unwrap();
    assert!(block_on(fs.link(source.ino, fs.root(), b"target", &options)).unwrap_err().starts_with("EAGAIN:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/target", &Default::default())).unwrap(), b"new");
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/target", &Default::default())).unwrap(), b"old");
    for ino in [source.ino, target.ino, linked.ino] { fs.forget(ino, 1).unwrap(); }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_hardlink_refuses_directory_and_existing_destination_before_copy_up() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/source", b"source"); seed(lower.as_ref(), b"/target", b"target");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    assert!(block_on(fs.link(fs.root(), fs.root(), b"dir", &Default::default())).unwrap_err().starts_with("EPERM:"));
    assert!(block_on(fs.link(source.ino, fs.root(), b"target", &Default::default())).unwrap_err().starts_with("EEXIST:"));
    assert!(upper.lookup(upper.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(source.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_hardlink_keeps_admitted_source_and_rechecks_lower_destination_at_commit() {
    for action in ["success", "race", "cancel", "destroy"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        seed(&upper.inner, b"/source", b"data");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseLinkOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut pending = fs.link(source.ino, fs.root(), b"target", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(source.ino, 1).unwrap();
        if action == "race" { seed(lower.as_ref(), b"/target", b"concurrent"); }
        if action == "cancel" { cancel.cancel(); }
        let destruction = (action == "destroy").then(|| fs.destroy());
        upper.gate.cancel();
        let result = block_on(pending);
        if action == "success" { let linked = result.unwrap(); fs.forget(linked.ino, 1).unwrap(); }
        else {
            assert!(result.unwrap_err().starts_with(match action { "race" => "EAGAIN:", "cancel" => "ECANCELED:", _ => "EBADF:" }));
            assert!(upper.lookup(upper.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        }
        if let Some(destruction) = destruction { block_on(destruction).unwrap(); }
        assert!(fs.getattr(source.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:")); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_anonymous_hardlink_keeps_its_boundary_after_parent_forget() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let upper = Arc::new(MountFuse::new(vec![FuseMount { path: "/".into(), core: Arc::new(MemoryVfs::new().fuse()), read_only: false }, FuseMount { path: "/sandbox".into(), core: Arc::new(MemoryVfs::new().fuse()), read_only: false }]).unwrap());
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper).unwrap();
    let parent = fs.lookup(fs.root(), b"sandbox", &Default::default()).unwrap();
    let private = block_on(fs.create_anonymous(parent.ino, 0o600, &Default::default())).unwrap();
    assert_eq!(private.entry.boundary, Some(parent.ino)); fs.forget(parent.ino, 1).unwrap();
    assert!(fs.getattr(parent.ino, None, &Default::default()).is_ok());
    assert!(block_on(fs.link(private.entry.ino, fs.root(), b"escaped", &Default::default())).unwrap_err().starts_with("EXDEV:"));
    let named = block_on(fs.link(private.entry.ino, parent.ino, b"named", &Default::default())).unwrap();
    assert_eq!(named.boundary, Some(parent.ino)); fs.forget(named.ino, 1).unwrap();
    fs.forget(private.entry.ino, 1).unwrap(); fs.release(private.entry.ino, private.fh, &Default::default()).unwrap();
    assert!(fs.getattr(parent.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:")); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_hardlink_rejects_lower_alias_groups_before_copying() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/source", b"data"); let source = lower.lookup(lower.root(), b"source", &Default::default()).unwrap();
    let alias = block_on(lower.link(source.ino, lower.root(), b"alias", &Default::default())).unwrap(); lower.forget(source.ino, 1).unwrap(); lower.forget(alias.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    assert!(block_on(fs.link(source.ino, fs.root(), b"third", &Default::default())).unwrap_err().starts_with("ENOTSUP:"));
    assert!(upper.lookup(upper.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(source.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_closes_producer_before_waiting_for_a_namespace_mutation() {
    struct ClosingSource<'a, 'b> {
        fs: &'a OverlayFuse,
        options: &'a FuseCreateOptions<'a>,
        pending: &'b std::cell::RefCell<Option<FuseFuture<'a, FuseCreatedEntry>>>,
        closes: &'b std::cell::Cell<usize>,
    }
    impl FuseByteSource for ClosingSource<'_, '_> {
        fn poll_next(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> { std::task::Poll::Ready(None) }
        fn poll_close(&mut self, cx: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> {
            self.closes.set(self.closes.get()+1);
            let mut scratch = self.fs.create(self.fs.root(), b"scratch", self.options);
            assert!(scratch.as_mut().poll(cx).is_pending());
            *self.pending.borrow_mut() = Some(scratch);
            std::task::Poll::Ready(Ok(()))
        }
    }
    for cancel_publication in [false, true] {
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let scratch_options = FuseCreateOptions::default();
        let scratch = std::cell::RefCell::new(None); let closes = std::cell::Cell::new(0);
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FusePublicationOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut publishing = fs.publish(fs.root(), b"published", Box::new(ClosingSource { fs: &fs, options: &scratch_options, pending: &scratch, closes: &closes }), &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(publishing.as_mut().poll(&mut cx).is_pending(), "publication committed across a pending namespace mutation");
        assert_eq!(closes.get(), 1);
        assert!(upper.lookup(upper.root(), b"published", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        if cancel_publication { cancel.cancel(); }
        upper.gate.cancel();
        let created = block_on(scratch.borrow_mut().take().unwrap()).unwrap(); fs.release(created.entry.ino, created.fh, &Default::default()).unwrap(); fs.forget(created.entry.ino, 1).unwrap();
        let result = block_on(publishing);
        if cancel_publication { assert!(result.unwrap_err().starts_with("ECANCELED:")); }
        else { fs.forget(result.unwrap().entry.ino, 1).unwrap(); }
        assert_eq!(closes.get(), 1); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_publication_drops_its_closed_producer_before_reserving_the_namespace() {
    struct Source<'a>(&'a OverlayFuse);
    impl FuseByteSource for Source<'_> {
        fn poll_next(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Option<Result<Vec<u8>, String>>> { std::task::Poll::Ready(None) }
        fn poll_close(&mut self, _: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), String>> { std::task::Poll::Ready(Ok(())) }
    }
    impl Drop for Source<'_> {
        fn drop(&mut self) {
            let options = FuseCreateOptions::default(); let mut creating = self.0.create(self.0.root(), b"scratch", &options);
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            let std::task::Poll::Ready(result) = creating.as_mut().poll(&mut cx) else { panic!("producer drop holds the overlay mutation slot"); };
            let created = result.unwrap(); self.0.release(created.entry.ino, created.fh, &Default::default()).unwrap(); self.0.forget(created.entry.ino, 1).unwrap();
        }
    }
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let published = block_on(fs.publish(fs.root(), b"published", Box::new(Source(&fs)), &Default::default())).unwrap(); fs.forget(published.entry.ino, 1).unwrap();
    let scratch = fs.lookup(fs.root(), b"scratch", &Default::default()).unwrap(); fs.forget(scratch.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_unlink_hides_lower_and_keeps_retained_readers() {
    for in_upper in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"lower"); if in_upper { seed(upper.as_ref(), b"/file", b"upper"); }
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap(); let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let fh = block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
        let receipt = block_on(fs.unlink(fs.root(), b"file", &FuseRemoveOptions { expected: file.stat.revision, return_receipt: true, ..Default::default() })).unwrap().unwrap();
        assert_eq!(receipt.entry.metadata.nlink, Some(0));
        assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        fs.forget(file.ino, 1).unwrap(); assert_eq!(fs.read(file.ino, fh, 0, 64, &Default::default()).unwrap(), if in_upper { b"upper" } else { b"lower" }); fs.release(file.ino, fh, &Default::default()).unwrap();
        seed(&fs, b"/file", b"new");
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"new");
        block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
        assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"lower"); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_unlink_whiteout_survives_parent_retirement_and_filters_readdir() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let directory = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap(); lower.forget(directory.entry.ino, 1).unwrap(); seed(lower.as_ref(), b"/parent/file", b"data");
    let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(); let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    block_on(fs.unlink(parent.ino, b"file", &Default::default())).unwrap(); fs.forget(parent.ino, 1).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    assert!(fs.lookup(parent.ino, b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    let dh = fs.opendir(parent.ino, &Default::default()).unwrap(); assert!(fs.readdir(parent.ino, dh, 0, 10, &Default::default()).unwrap().entries.is_empty()); fs.releasedir(parent.ino, dh).unwrap();
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_unlink_does_not_require_reading_lower_file_and_rejects_stale_receipts() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse()); seed(lower.as_ref(), b"/file", b"data");
    let file = lower.lookup(lower.root(), b"file", &Default::default()).unwrap(); block_on(lower.setattr(file.ino, &FuseAttributes { mode: Some(0), ..Default::default() }, None, &Default::default())).unwrap(); lower.forget(file.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let underlying = lower.lookup(lower.root(), b"file", &Default::default()).unwrap(); block_on(lower.setattr(underlying.ino, &FuseAttributes { mode: Some(0o200), ..Default::default() }, None, &Default::default())).unwrap(); lower.forget(underlying.ino, 1).unwrap();
    assert!(block_on(fs.unlink(fs.root(), b"file", &FuseRemoveOptions { expected: file.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
    assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_publication_cannot_restore_a_lower_name_unlinked_by_its_producer() {
    let lower = Arc::new(MemoryVfs::new().fuse()); seed(lower.as_ref(), b"/file", b"data");
    let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(); let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let closes = std::cell::Cell::new(0); let mut removed = false;
    let source = OverlaySource { closes: &closes, next: Box::new(|| {
        if removed { return Ok(None); } removed = true;
        block_on(fs.unlink(fs.root(), b"file", &Default::default()))?; Ok(Some(b"replacement".to_vec()))
    }) };
    assert!(block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    assert_eq!(closes.get(), 1); assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_unlink_pending_visibility_and_cancellation_preserve_the_binding() {
    for cancel_operation in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); seed(lower.as_ref(), b"/file", b"lower");
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() }); seed(&upper.inner, b"/file", b"upper");
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let dh = fs.opendir(fs.root(), &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRemoveOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, expected: file.stat.revision, ..Default::default() };
        let mut pending = fs.unlink(fs.root(), b"file", &options); let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(file.ino, 1).unwrap();
        assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("EAGAIN:"));
        assert!(fs.readdir(fs.root(), dh, 0, 10, &Default::default()).unwrap_err().starts_with("EAGAIN:")); fs.releasedir(fs.root(), dh).unwrap();
        if cancel_operation { cancel.cancel(); } else { upper.gate.cancel(); }
        let result = block_on(pending);
        if cancel_operation {
            assert!(result.unwrap_err().starts_with("ECANCELED:"));
            upper.gate.cancel(); assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"upper");
        } else { result.unwrap(); assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:")); }
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_removed_lower_inode_cannot_resurrect_after_replacement_is_unlinked() {
    let lower = Arc::new(MemoryVfs::new().fuse()); seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(); let original = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap(); seed(&fs, b"/file", b"replacement"); block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap();
    let open = FuseOpenOptions { access: FuseAccess::Write, synchronization: None, write_operation: None, special: None };
    assert!(block_on(fs.open(original.ino, &open, &Default::default())).unwrap_err().starts_with("ENOENT:"));
    assert!(block_on(fs.link(original.ino, fs.root(), b"alias", &Default::default())).unwrap_err().starts_with("ENOENT:"));
    assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(original.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_directory_receipts_track_namespace_and_backing_changes() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let before = fs.getattr(fs.root(), None, &Default::default()).unwrap(); assert!(before.revision.is_some());
    assert_eq!(before.revision, fs.getattr(fs.root(), None, &Default::default()).unwrap().revision);
    seed(&fs, b"/file", b"data");
    let after = fs.getattr(fs.root(), None, &Default::default()).unwrap(); assert_ne!(before.revision, after.revision);
    let receipt = block_on(fs.unlink(fs.root(), b"file", &FuseRemoveOptions { return_receipt: true, ..Default::default() })).unwrap().unwrap();
    let removed = fs.getattr(fs.root(), None, &Default::default()).unwrap(); assert_ne!(after.revision, removed.revision); assert_eq!(receipt.parent.revision, removed.revision);
    seed(upper.as_ref(), b"/external", b"data");
    assert_ne!(removed.revision, fs.getattr(fs.root(), None, &Default::default()).unwrap().revision);
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_directory_metadata_maps_qualified_receipts_and_refuses_foreign_views() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let directory = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(directory.entry.ino, 1).unwrap();
    let first = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let second = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let dir = first.lookup(first.root(), b"dir", &Default::default()).unwrap(); let foreign = second.lookup(second.root(), b"dir", &Default::default()).unwrap();
    assert!(dir.stat.revision.is_some()); assert_ne!(dir.stat.revision, foreign.stat.revision);
    let mode = FuseAttributes { mode: Some(0o700), ..Default::default() };
    assert!(block_on(first.setattr(dir.ino, &mode, None, &FuseSetattrOptions { expected: foreign.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    let updated = block_on(first.setattr(dir.ino, &mode, None, &FuseSetattrOptions { expected: dir.stat.revision.clone(), ..Default::default() })).unwrap(); assert_ne!(updated.revision, dir.stat.revision);
    assert!(block_on(first.setattr(dir.ino, &mode, None, &FuseSetattrOptions { expected: dir.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    first.forget(dir.ino, 1).unwrap(); second.forget(foreign.ino, 1).unwrap(); block_on(first.destroy()).unwrap(); block_on(second.destroy()).unwrap();
}

#[test]
fn overlay_rmdir_removes_merged_empty_directory_and_recreation_is_opaque() {
    for in_upper in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        let low_dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(low_dir.entry.ino, 1).unwrap();
        if in_upper { let high_dir = block_on(upper.mkdir(upper.root(), b"dir", Some(0o755), &Default::default())).unwrap(); upper.forget(high_dir.entry.ino, 1).unwrap(); }
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap(); let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let receipt = block_on(fs.rmdir(fs.root(), b"dir", &FuseRemoveOptions { expected: dir.stat.revision, return_receipt: true, ..Default::default() })).unwrap().unwrap();
        assert_eq!(receipt.entry.metadata.nlink, Some(0)); assert_eq!(receipt.parent.revision, fs.getattr(fs.root(), None, &Default::default()).unwrap().revision);
        assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        seed(lower.as_ref(), b"/dir/later", b"hidden");
        let recreated = block_on(fs.mkdir(fs.root(), b"dir", Some(0o700), &Default::default())).unwrap();
        let dh = fs.opendir(recreated.entry.ino, &Default::default()).unwrap(); assert!(fs.readdir(recreated.entry.ino, dh, 0, 10, &Default::default()).unwrap().entries.is_empty()); fs.releasedir(recreated.entry.ino, dh).unwrap();
        assert!(fs.lookup(recreated.entry.ino, b"later", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
        assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        fs.forget(dir.ino, 1).unwrap(); fs.forget(recreated.entry.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rmdir_checks_merged_emptiness_and_ignores_whiteouted_children() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); seed(lower.as_ref(), b"/dir/file", b"data");
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    assert!(block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap_err().starts_with("ENOTEMPTY:"));
    assert!(upper.lookup(upper.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    block_on(fs.unlink(dir.ino, b"file", &Default::default())).unwrap();
    assert!(block_on(fs.rmdir(fs.root(), b"dir", &FuseRemoveOptions { expected: dir.stat.revision, ..Default::default() })).unwrap_err().starts_with("EAGAIN:"));
    let current = fs.getattr(dir.ino, None, &Default::default()).unwrap();
    block_on(fs.rmdir(fs.root(), b"dir", &FuseRemoveOptions { expected: current.revision, ..Default::default() })).unwrap();
    assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:")); fs.forget(dir.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rmdir_checks_lower_children_at_upper_commit_and_cancels_without_hiding() {
    for action in ["success", "race", "cancel"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        for layer in [lower.as_ref(), &upper.inner] {
            let dir = block_on(layer.mkdir(layer.root(), b"dir", Some(0o755), &Default::default())).unwrap(); layer.forget(dir.entry.ino, 1).unwrap();
        }
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRemoveOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, expected: dir.stat.revision, ..Default::default() };
        let mut pending = fs.rmdir(fs.root(), b"dir", &options); let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(dir.ino, 1).unwrap();
        if action == "race" { seed(lower.as_ref(), b"/dir/new", b"concurrent"); }
        if action == "cancel" { cancel.cancel(); } upper.gate.cancel();
        let result = block_on(pending);
        if action == "success" { result.unwrap(); assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:")); }
        else {
            assert!(result.unwrap_err().starts_with(if action == "race" { "EAGAIN:" } else { "ECANCELED:" }));
            let current = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap(); fs.forget(current.ino, 1).unwrap();
            if action == "race" { assert_eq!(block_on(read_fuse_file(&fs, b"/dir/new", &Default::default())).unwrap(), b"concurrent"); }
        }
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rmdir_matches_merged_permission_error_precedence() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let parent = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    let dir = block_on(lower.mkdir(parent.entry.ino, b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); seed(lower.as_ref(), b"/parent/dir/file", b"data");
    block_on(lower.setattr(parent.entry.ino, &FuseAttributes { mode: Some(0o555), ..Default::default() }, None, &Default::default())).unwrap(); lower.forget(parent.entry.ino, 1).unwrap();
    let sealed = block_on(lower.mkdir(lower.root(), b"sealed", Some(0o300), &Default::default())).unwrap(); lower.forget(sealed.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    assert!(block_on(fs.rmdir(parent.ino, b"dir", &Default::default())).unwrap_err().starts_with("ENOTEMPTY:"));
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    block_on(fs.rmdir(fs.root(), b"sealed", &Default::default())).unwrap();
    assert!(fs.lookup(fs.root(), b"sealed", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_lower_only_rmdir_rechecks_children_while_parent_copy_up_waits() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let parent = block_on(lower.mkdir(lower.root(), b"parent", Some(0o755), &Default::default())).unwrap();
    let dir = block_on(lower.mkdir(parent.entry.ino, b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); lower.forget(parent.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let options = FuseRemoveOptions::default(); let mut pending = fs.rmdir(parent.ino, b"dir", &options); let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(parent.ino, 1).unwrap();
    seed(lower.as_ref(), b"/parent/dir/new", b"concurrent"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/parent/dir/new", &Default::default())).unwrap(), b"concurrent"); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rmdir_inspects_unreadable_children_without_hiding_nonempty_layers() {
    for in_upper in [false, true] {
        for nonempty in [false, true] {
            let lower = Arc::new(MemoryVfs::new().fuse());
            let upper = Arc::new(MemoryVfs::new().fuse());
            let layer = if in_upper { &upper } else { &lower };
            let dir = block_on(layer.mkdir(layer.root(), b"dir", Some(0o700), &Default::default())).unwrap();
            if nonempty { seed(layer.as_ref(), b"/dir/child", b"kept"); }
            block_on(layer.setattr(dir.entry.ino, &FuseAttributes { mode: Some(0), ..Default::default() }, None, &Default::default())).unwrap();
            layer.forget(dir.entry.ino, 1).unwrap();
            let fs = OverlayFuse::new(lower, upper).unwrap();
            let result = block_on(fs.rmdir(fs.root(), b"dir", &Default::default()));
            if nonempty {
                assert!(result.unwrap_err().starts_with("ENOTEMPTY:"));
                let kept = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
                fs.forget(kept.ino, 1).unwrap();
            } else {
                result.unwrap();
                assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            }
            block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_rename_files_moves_retained_inode_and_hides_both_lower_names() {
    for in_upper in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/source", b"source"); seed(lower.as_ref(), b"/target", b"target");
        if in_upper { seed(upper.as_ref(), b"/source", b"source"); }
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap(); let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap(); let target = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
        let read = FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None };
        let source_fh = block_on(fs.open(source.ino, &read, &Default::default())).unwrap(); let target_fh = block_on(fs.open(target.ino, &read, &Default::default())).unwrap();
        block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default())).unwrap();
        assert!(fs.lookup(fs.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        let renamed = fs.lookup(fs.root(), b"target", &Default::default()).unwrap(); assert_eq!(renamed.ino, source.ino);
        assert_eq!(block_on(read_fuse_file(&fs, b"/target", &Default::default())).unwrap(), b"source");
        assert_eq!(fs.read(source.ino, source_fh, 0, 64, &Default::default()).unwrap(), b"source");
        assert_eq!(fs.read(target.ino, target_fh, 0, 64, &Default::default()).unwrap(), b"target");
        block_on(fs.unlink(fs.root(), b"target", &Default::default())).unwrap();
        assert!(fs.lookup(fs.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/source", &Default::default())).unwrap(), b"source");
        fs.release(source.ino, source_fh, &Default::default()).unwrap(); fs.release(target.ino, target_fh, &Default::default()).unwrap(); fs.forget(source.ino, 2).unwrap(); fs.forget(target.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rename_symlink_does_not_follow_it_and_preserves_alias_noops() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let link = block_on(lower.symlink(lower.root(), b"source", b"missing", &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper).unwrap();
    block_on(fs.rename(fs.root(), b"source", fs.root(), b"renamed", &Default::default())).unwrap();
    let named = fs.lookup(fs.root(), b"renamed", &Default::default()).unwrap(); assert_eq!(fs.readlink(named.ino, &Default::default()).unwrap(), b"missing");
    let alias = block_on(fs.link(named.ino, fs.root(), b"alias", &Default::default())).unwrap();
    block_on(fs.rename(fs.root(), b"renamed", fs.root(), b"alias", &Default::default())).unwrap();
    let unchanged = fs.lookup(fs.root(), b"renamed", &Default::default()).unwrap(); assert_eq!(unchanged.stat.metadata.nlink, Some(2)); fs.forget(unchanged.ino, 1).unwrap();
    assert!(block_on(fs.rename(fs.root(), b"renamed", fs.root(), b"alias", &FuseRenameOptions { no_replace: true, ..Default::default() })).unwrap_err().starts_with("EEXIST:"));
    fs.forget(named.ino, 1).unwrap(); fs.forget(alias.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn copied_lower_symlinks_keep_their_owning_layer_after_rename_and_hardlink() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let link = block_on(lower.symlink(lower.root(), b"source", b"missing", &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    block_on(fs.rename(fs.root(), b"source", fs.root(), b"renamed", &Default::default())).unwrap();
    let named = fs.lookup(fs.root(), b"renamed", &Default::default()).unwrap();
    let alias = block_on(fs.link(named.ino, fs.root(), b"alias", &Default::default())).unwrap();
    fs.forget(named.ino, 1).unwrap(); fs.forget(alias.ino, 1).unwrap();
    seed(upper.as_ref(), b"/missing", b"upper");
    for name in [b"/renamed".as_slice(), b"/alias".as_slice()] {
        assert!(block_on(read_fuse_file(&fs, name, &Default::default())).unwrap_err().starts_with("ENOENT:"));
    }
    seed(lower.as_ref(), b"/missing", b"lower");
    let retained = lower.lookup(lower.root(), b"source", &Default::default()).unwrap();
    lower.forget(retained.ino, 1).unwrap();
    assert_eq!(block_on(read_fuse_file(&fs, b"/renamed", &Default::default())).unwrap(), b"upper");
    block_on(fs.unlink(fs.root(), b"renamed", &Default::default())).unwrap();
    assert_eq!(block_on(read_fuse_file(&fs, b"/alias", &Default::default())).unwrap(), b"upper");
    block_on(lower.unlink(lower.root(), b"source", &Default::default())).unwrap();
    assert!(block_on(read_fuse_file(&fs, b"/alias", &Default::default())).unwrap_err().starts_with("ENOENT:"));
    block_on(fs.unlink(fs.root(), b"alias", &Default::default())).unwrap();
    assert!(lower.getattr(retained.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    block_on(fs.destroy()).unwrap();
}

#[test]
fn copied_lower_symlink_directory_moves_preserve_suffixes_and_revoke_sources() {
    for target in [b"file".as_slice(), b"dir", b".", b"..", b"/file"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        for name in [b"tree".as_slice(), b"else"] {
            let dir = block_on(lower.mkdir(lower.root(), name, Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
        }
        let tree = lower.lookup(lower.root(), b"tree", &Default::default()).unwrap();
        let dir = block_on(lower.mkdir(tree.ino, b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
        for path in [b"/file".as_slice(), b"/tree/file", b"/tree/dir/file"] { seed(lower.as_ref(), path, b"value"); }
        let link = block_on(lower.symlink(tree.ino, b"link", target, &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap(); lower.forget(tree.ino, 1).unwrap();
        let fs = OverlayFuse::new(lower.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap();
        for index in 0..32 {
            let (from, to) = if index % 2 == 0 { (b"tree".as_slice(), b"moved".as_slice()) } else { (b"moved".as_slice(), b"tree".as_slice()) };
            block_on(fs.rename(fs.root(), from, fs.root(), to, &Default::default())).unwrap();
            let suffix = if target.ends_with(b"file") { b"".as_slice() } else { b"/file".as_slice() };
            let operand = [b"/".as_slice(), to, b"/link", suffix].concat();
            assert_eq!(block_on(read_fuse_file(&fs, &operand, &Default::default())).unwrap(), b"value");
        }
        let named = fs.lookup(fs.root(), b"tree", &Default::default()).unwrap();
        let link = fs.lookup(named.ino, b"link", &Default::default()).unwrap();
        if target == b"file" {
            let other = fs.lookup(fs.root(), b"else", &Default::default()).unwrap();
            assert!(block_on(fs.link(link.ino, other.ino, b"alias", &Default::default())).unwrap_err().starts_with("ENOTSUP:"));
            assert!(fs.lookup(other.ino, b"alias", &Default::default()).unwrap_err().starts_with("ENOENT:")); fs.forget(other.ino, 1).unwrap();
        }
        fs.forget(link.ino, 1).unwrap(); fs.forget(named.ino, 1).unwrap();
        let source = lower.lookup(lower.root(), b"tree", &Default::default()).unwrap();
        block_on(lower.unlink(source.ino, b"link", &Default::default())).unwrap(); lower.forget(source.ino, 1).unwrap();
        let suffix = if target.ends_with(b"file") { b"".as_slice() } else { b"/file".as_slice() };
        assert!(block_on(read_fuse_file(&fs, &[b"/tree/link".as_slice(), suffix].concat(), &Default::default())).unwrap_err().starts_with("ENOENT:"));
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn copied_lower_symlinks_preserve_retained_scope_roots_and_refuse_escape() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let directory = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    for (name, target) in [(b"here".as_slice(), b".".as_slice()), (b"outside".as_slice(), b"..".as_slice())] {
        let link = block_on(lower.symlink(directory.entry.ino, name, target, &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap();
    }
    lower.forget(directory.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap();
    block_on(fs.rename(fs.root(), b"dir", fs.root(), b"moved", &Default::default())).unwrap();
    let root = fs.lookup(fs.root(), b"moved", &Default::default()).unwrap();
    let options = ResolveFusePathOptions { root: Some(root.ino), ..Default::default() };
    let mut resolved = resolve_fuse_path(&fs, b"/here", &options).unwrap();
    assert_eq!(resolved.entry.ino, root.ino); resolved.forget().unwrap();
    assert!(resolve_fuse_path(&fs, b"/outside", &options).err().unwrap().starts_with("EACCES:"));
    fs.forget(root.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn lower_symlink_hardlink_redirect_refusal_does_not_copy_the_source() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    for name in [b"a".as_slice(), b"b"] {
        let dir = block_on(lower.mkdir(lower.root(), name, Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    }
    seed(lower.as_ref(), b"/a/file", b"lower");
    let source = lower.lookup(lower.root(), b"a", &Default::default()).unwrap();
    let link = block_on(lower.symlink(source.ino, b"link", b"file", &Default::default())).unwrap(); lower.forget(link.ino, 1).unwrap(); lower.forget(source.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let from = fs.lookup(fs.root(), b"a", &Default::default()).unwrap(); let to = fs.lookup(fs.root(), b"b", &Default::default()).unwrap();
    let link = fs.lookup(from.ino, b"link", &Default::default()).unwrap();
    assert!(block_on(fs.link(link.ino, to.ino, b"alias", &Default::default())).unwrap_err().starts_with("ENOTSUP:"));
    for name in [b"a".as_slice(), b"b"] { assert!(upper.lookup(upper.root(), name, &Default::default()).unwrap_err().starts_with("ENOENT:")); }
    assert_eq!(block_on(read_fuse_file(&fs, b"/a/link", &Default::default())).unwrap(), b"lower");
    fs.forget(link.ino, 1).unwrap(); fs.forget(from.ino, 1).unwrap(); fs.forget(to.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rename_reparents_retained_source_and_retires_old_parent() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    for name in [b"from".as_slice(), b"to".as_slice()] { let dir = block_on(lower.mkdir(lower.root(), name, Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); }
    seed(lower.as_ref(), b"/from/file", b"data");
    let fs = OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap(); let from = fs.lookup(fs.root(), b"from", &Default::default()).unwrap(); let to = fs.lookup(fs.root(), b"to", &Default::default()).unwrap(); let file = fs.lookup(from.ino, b"file", &Default::default()).unwrap();
    fs.forget(from.ino, 1).unwrap();
    block_on(fs.rename(from.ino, b"file", to.ino, b"renamed", &Default::default())).unwrap();
    assert!(fs.getattr(from.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    fs.forget(to.ino, 1).unwrap(); assert!(fs.getattr(to.ino, None, &Default::default()).is_ok());
    let renamed = fs.lookup(to.ino, b"renamed", &Default::default()).unwrap(); assert_eq!(renamed.ino, file.ino); fs.forget(renamed.ino, 2).unwrap();
    assert!(fs.getattr(to.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/to/renamed", &Default::default())).unwrap(), b"data"); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rename_rechecks_bindings_and_cancellation_before_upper_commit() {
    for action in ["success", "lower_race", "lower_source_race", "upper_race", "source_race", "cancel", "destroy"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() }); seed(&upper.inner, b"/source", b"data");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRenameOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut pending = fs.rename(fs.root(), b"source", fs.root(), b"target", &options); let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(source.ino, 1).unwrap();
        if action == "lower_race" { seed(lower.as_ref(), b"/target", b"concurrent"); }
        if action == "lower_source_race" { seed(lower.as_ref(), b"/source", b"concurrent"); }
        if action == "upper_race" { seed(&upper.inner, b"/target", b"concurrent"); }
        if action == "source_race" { block_on(upper.inner.rename(upper.root(), b"source", upper.root(), b"old", &Default::default())).unwrap(); seed(&upper.inner, b"/source", b"concurrent"); }
        if action == "cancel" { cancel.cancel(); }
        let destruction = (action == "destroy").then(|| fs.destroy()); upper.gate.cancel();
        let result = block_on(pending);
        if action == "success" { result.unwrap(); assert_eq!(block_on(read_fuse_file(&fs, b"/target", &Default::default())).unwrap(), b"data"); }
        else {
            assert!(result.unwrap_err().starts_with(match action { "cancel" => "ECANCELED:", "destroy" => "EBADF:", _ => "EAGAIN:" }));
            assert_eq!(block_on(read_fuse_file(&upper.inner, b"/source", &Default::default())).unwrap(), if action == "source_race" { b"concurrent".as_slice() } else { b"data".as_slice() });
        }
        if let Some(destruction) = destruction { block_on(destruction).unwrap(); } block_on(fs.destroy()).unwrap();
    }
}


#[test]
fn overlay_lower_rename_failures_leave_no_copy_or_publication() {
    for (symbolic, guarded) in [(false, false), (false, true), (true, false), (true, true)] {
        for action in ["success", "source_race", "target_race", "upper_race", "cancel", "drop", "destroy"] {
            let lower = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
            let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
            if symbolic {
                let entry = block_on(lower.inner.symlink(lower.root(), b"source", b"missing", &Default::default())).unwrap(); lower.forget(entry.ino, 1).unwrap();
            } else { seed(&lower.inner, b"/source", b"data"); }
            seed(&upper.inner, b"/unrelated", b"available");
            let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
            let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
            let cancel = safe_bash_rust::CancellationToken::new();
            let entries = [
                FuseEntryBinding { parent: fs.root(), name: b"source".to_vec(), expected: source.stat.revision.clone() },
                FuseEntryBinding { parent: fs.root(), name: b"target".to_vec(), expected: None },
            ];
            let options = FuseRenameOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, entries: if guarded { &entries } else { &[] }, ..Default::default() }, ..Default::default() };
            let mut pending = fs.rename(fs.root(), b"source", fs.root(), b"target", &options);
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(pending.as_mut().poll(&mut cx).is_pending()); fs.forget(source.ino, 1).unwrap();
            let unrelated = fs.lookup(fs.root(), b"unrelated", &Default::default()).unwrap(); fs.forget(unrelated.ino, 1).unwrap();
            for name in [b"source".as_slice(), b"target"] { assert!(fs.lookup(fs.root(), name, &Default::default()).unwrap_err().starts_with("EAGAIN:")); }
            if action == "source_race" {
                block_on(lower.inner.rename(lower.root(), b"source", lower.root(), b"old", &Default::default())).unwrap();
                seed(&lower.inner, b"/source", b"concurrent");
            }
            if action == "target_race" { seed(&lower.inner, b"/target", b"concurrent"); }
            if action == "upper_race" { seed(&upper.inner, b"/target", b"concurrent"); }
            if action == "cancel" { cancel.cancel(); }
            let destruction = (action == "destroy").then(|| fs.destroy());
            lower.gate.cancel(); upper.gate.cancel();
            if action == "drop" { drop(pending); }
            else {
                let result = block_on(pending);
                if action == "success" { result.unwrap(); }
                else { assert!(result.unwrap_err().starts_with(match action { "cancel" => "ECANCELED:", "destroy" => "EBADF:", _ => "EAGAIN:" })); }
            }
            assert!(upper.lookup(upper.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            if action == "success" {
                let target = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
                if symbolic { assert_eq!(fs.readlink(target.ino, &Default::default()).unwrap(), b"missing"); }
                else { assert_eq!(block_on(read_fuse_file(&fs, b"/target", &Default::default())).unwrap(), b"data"); }
                fs.forget(target.ino, 1).unwrap();
            } else {
                if action == "upper_race" { assert_eq!(block_on(read_fuse_file(&upper.inner, b"/target", &Default::default())).unwrap(), b"concurrent"); }
                else { assert!(upper.lookup(upper.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:")); }
                if action != "destroy" {
                    if !symbolic || action == "source_race" {
                        seed(&lower.inner, b"/source", b"later");
                        assert_eq!(block_on(read_fuse_file(&fs, b"/source", &Default::default())).unwrap(), b"later");
                    }
                    if action == "target_race" { assert_eq!(block_on(read_fuse_file(&fs, b"/target", &Default::default())).unwrap(), b"concurrent"); }
                }
            }
            if let Some(destruction) = destruction { block_on(destruction).unwrap(); }
            block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_rename_refuses_boundary_crossing_before_effects() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let sandbox = Arc::new(MemoryVfs::new().fuse()); seed(sandbox.as_ref(), b"/file", b"data");
    let upper = Arc::new(MountFuse::new(vec![FuseMount { path: "/".into(), core: Arc::new(MemoryVfs::new().fuse()), read_only: false }, FuseMount { path: "/sandbox".into(), core: sandbox, read_only: false }]).unwrap());
    let lower = Arc::new(MemoryVfs::new().fuse()); let dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap(); let parent = fs.lookup(fs.root(), b"sandbox", &Default::default()).unwrap();
    assert!(block_on(fs.rename(parent.ino, b"file", fs.root(), b"escaped", &Default::default())).unwrap_err().starts_with("EXDEV:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/sandbox/file", &Default::default())).unwrap(), b"data");
    block_on(fs.rename(fs.root(), b"dir", fs.root(), b"renamed", &Default::default())).unwrap();
    let renamed = upper.lookup(upper.root(), b"renamed", &Default::default()).unwrap(); upper.forget(renamed.ino, 1).unwrap();
    for name in [b"dir".as_slice(), b"escaped"] { assert!(upper.lookup(upper.root(), name, &Default::default()).unwrap_err().starts_with("ENOENT:")); }
    fs.forget(parent.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}


struct ImplicitFs {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    implicit: std::sync::atomic::AtomicBool,
}
impl ImplicitFs {
    fn describe(&self, mut stat: FuseStat) -> FuseStat {
        if stat.metadata.kind == safe_bash_rust::vfs::VfsEntryKind::Directory { stat.implicit_directory = self.implicit.load(std::sync::atomic::Ordering::Relaxed); }
        stat
    }
}
impl FuseFileSystem for ImplicitFs {
    fn root(&self) -> FuseInode { self.inner.root() }
    fn destroy(&self) -> FuseFuture<'_, ()> { self.inner.destroy() }
    fn lookup(&self, parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        let mut entry = self.inner.lookup(parent, name, options)?; entry.stat = self.describe(entry.stat); Ok(entry)
    }
    fn getattr(&self, ino: FuseInode, fh: Option<FuseFileHandle>, options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>) -> Result<FuseStat, String> { self.inner.getattr(ino, fh, options).map(|stat| self.describe(stat)) }
    fn open<'a>(&'a self, ino: FuseInode, open: &'a FuseOpenOptions, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseFileHandle> { self.inner.open(ino, open, options) }
    fn mkdir<'a>(&'a self, parent: FuseInode, name: &'a [u8], mode: Option<u32>, options: &'a FuseMkdirOptions<'a>) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            if options.materialize && self.implicit.load(std::sync::atomic::Ordering::Relaxed) {
                self.inner.check_entries(&options.mutation)?;
                let entry = self.inner.lookup(parent, name, &options.mutation.operation)?;
                self.implicit.store(false, std::sync::atomic::Ordering::Relaxed);
                Ok(FuseDirectoryCreation { entry, cleanup: None, mode_restore: None })
            } else { self.inner.mkdir(parent, name, mode, options).await }
        })
    }
    delegate! {
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;

        observe(condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String>;
        check_entries(options: &FuseMutationOptions<'_>) -> Result<(), String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, maximum: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn overlay_materializes_lower_and_upper_implicit_directories_without_changing_identity() {
    for in_upper in [false, true] {
        let implicit = Arc::new(ImplicitFs { inner: MemoryVfs::new().fuse(), implicit: std::sync::atomic::AtomicBool::new(true) });
        let dir = block_on(implicit.inner.mkdir(implicit.root(), b"dir", Some(0o750), &Default::default())).unwrap(); implicit.forget(dir.entry.ino, 1).unwrap();
        seed(&implicit.inner, b"/dir/file", b"data");
        let other = Arc::new(MemoryVfs::new().fuse());
        let fs = if in_upper { OverlayFuse::new(other, implicit.clone()) } else { OverlayFuse::new(implicit.clone(), other) }.unwrap();
        let before = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap(); assert!(before.stat.implicit_directory);
        let materialized = block_on(fs.mkdir(fs.root(), b"dir", Some(0o700), &FuseMkdirOptions { materialize: true, ..Default::default() })).unwrap();
        assert_eq!(materialized.entry.ino, before.ino); assert!(!materialized.entry.stat.implicit_directory); assert_eq!(materialized.entry.stat.metadata.mode & 0o7777, 0o750);
        assert_ne!(materialized.entry.stat.revision, before.stat.revision);
        assert_eq!(block_on(read_fuse_file(&fs, b"/dir/file", &Default::default())).unwrap(), b"data");
        assert_eq!(implicit.implicit.load(std::sync::atomic::Ordering::Relaxed), !in_upper);
        let again = block_on(fs.mkdir(fs.root(), b"dir", Some(0o700), &FuseMkdirOptions { materialize: true, ..Default::default() })).unwrap();
        assert_eq!(again.entry.ino, before.ino); assert_eq!(again.entry.stat.revision, materialized.entry.stat.revision);
        fs.forget(before.ino, 3).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_implicit_materialization_checks_lower_binding_before_upper_effects() {
    let lower = Arc::new(ImplicitFs { inner: MemoryVfs::new().fuse(), implicit: std::sync::atomic::AtomicBool::new(true) });
    let dir = block_on(lower.inner.mkdir(lower.root(), b"dir", Some(0o750), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let options = FuseMkdirOptions { materialize: true, ..Default::default() }; let mut pending = fs.mkdir(fs.root(), b"dir", Some(0o700), &options);
    assert!(pending.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())).is_pending());
    seed(&lower.inner, b"/dir/new", b"concurrent"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert!(upper.lookup(upper.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/dir/new", &Default::default())).unwrap(), b"concurrent"); block_on(fs.destroy()).unwrap();
}


#[test]
fn overlay_upper_unlink_rechecks_lower_absence_before_skipping_whiteout() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() }); seed(&upper.inner, b"/file", b"upper");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap(); let options = FuseRemoveOptions::default(); let mut pending = fs.unlink(fs.root(), b"file", &options);
    assert!(pending.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())).is_pending());
    seed(lower.as_ref(), b"/file", b"concurrent"); upper.gate.cancel();
    assert!(block_on(pending).unwrap_err().starts_with("EAGAIN:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"upper");
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"concurrent"); block_on(fs.destroy()).unwrap();
}


#[test]
fn overlay_upper_only_removal_allows_later_lower_names() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse()); seed(upper.as_ref(), b"/source", b"upper");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default())).unwrap();
    block_on(fs.unlink(fs.root(), b"target", &Default::default())).unwrap();
    for name in [b"/source".as_slice(), b"/target"] {
        seed(lower.as_ref(), name, b"later"); assert_eq!(block_on(read_fuse_file(&fs, name, &Default::default())).unwrap(), b"later");
    }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rmdir_releases_hidden_children_when_lower_directory_disappears() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let lower_dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    seed(lower.as_ref(), b"/dir/child", b"old");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    block_on(fs.unlink(dir.ino, b"child", &Default::default())).unwrap();
    block_on(lower.unlink(lower_dir.entry.ino, b"child", &Default::default())).unwrap();
    block_on(lower.rmdir(lower.root(), b"dir", &Default::default())).unwrap();
    lower.forget(lower_dir.entry.ino, 1).unwrap();
    block_on(fs.rmdir(fs.root(), b"dir", &Default::default())).unwrap();
    fs.forget(dir.ino, 1).unwrap();
    let recreated = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap();
    lower.forget(recreated.entry.ino, 1).unwrap();
    seed(lower.as_ref(), b"/dir/child", b"new");
    assert_eq!(block_on(read_fuse_file(&fs, b"/dir/child", &Default::default())).unwrap(), b"new");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rename_upper_directory_keeps_retained_tree_and_hides_replaced_lower() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    let source = block_on(upper.mkdir(upper.root(), b"source", Some(0o750), &Default::default())).unwrap();
    upper.forget(source.entry.ino, 1).unwrap();
    seed(upper.as_ref(), b"/source/child", b"upper");
    let target = block_on(lower.mkdir(lower.root(), b"target", Some(0o755), &Default::default())).unwrap();
    lower.forget(target.entry.ino, 1).unwrap();
    seed(lower.as_ref(), b"/target/hidden", b"lower");
    let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
    let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    let child = fs.lookup(source.ino, b"child", &Default::default()).unwrap();
    let target = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
    block_on(fs.unlink(target.ino, b"hidden", &Default::default())).unwrap();
    block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default())).unwrap();
    let moved = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
    assert_eq!(moved.ino, source.ino);
    assert_eq!(moved.stat.metadata.mode & 0o7777, 0o750);
    let retained = fs.lookup(moved.ino, b"child", &Default::default()).unwrap();
    assert_eq!(retained.ino, child.ino);
    assert_eq!(block_on(read_fuse_file(&fs, b"/target/child", &Default::default())).unwrap(), b"upper");
    assert!(fs.lookup(moved.ino, b"hidden", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert!(fs.lookup(fs.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    for ino in [source.ino, child.ino, target.ino, moved.ino, retained.ino] { fs.forget(ino, 1).unwrap(); }
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rename_upper_directory_rejects_cycles_types_and_nonempty_targets() {
    let upper = Arc::new(MemoryVfs::new().fuse());
    for name in [b"source".as_slice(), b"target"] {
        let dir = block_on(upper.mkdir(upper.root(), name, Some(0o755), &Default::default())).unwrap();
        upper.forget(dir.entry.ino, 1).unwrap();
    }
    seed(upper.as_ref(), b"/target/child", b"kept");
    seed(upper.as_ref(), b"/file", b"file");
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper).unwrap();
    let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    for (parent, name, code) in [(source.ino, b"nested".as_slice(), "EINVAL:"), (fs.root(), b"file", "ENOTDIR:"), (fs.root(), b"target", "ENOTEMPTY:")] {
        assert!(block_on(fs.rename(fs.root(), b"source", parent, name, &Default::default())).unwrap_err().starts_with(code));
    }
    assert!(block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &FuseRenameOptions { no_replace: true, ..Default::default() })).unwrap_err().starts_with("EEXIST:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/target/child", &Default::default())).unwrap(), b"kept");
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"file");
    fs.forget(source.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_rename_upper_directory_rechecks_lower_children_and_cancellation_at_commit() {
    for action in ["success", "child", "cancel", "drop", "destroy"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let target = block_on(lower.mkdir(lower.root(), b"target", Some(0o755), &Default::default())).unwrap();
        lower.forget(target.entry.ino, 1).unwrap();
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        for name in [b"source".as_slice(), b"target"] {
            let dir = block_on(upper.inner.mkdir(upper.root(), name, Some(0o755), &Default::default())).unwrap();
            upper.forget(dir.entry.ino, 1).unwrap();
        }
        seed(&upper.inner, b"/source/child", b"kept");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRenameOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut pending = fs.rename(fs.root(), b"source", fs.root(), b"target", &options);
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        fs.forget(source.ino, 1).unwrap();
        if action == "child" { seed(lower.as_ref(), b"/target/new", b"concurrent"); }
        if action == "cancel" { cancel.cancel(); }
        let destruction = (action == "destroy").then(|| fs.destroy());
        upper.gate.cancel();
        if action == "drop" { drop(pending); } else {
            let result = block_on(pending);
            if action == "success" { result.unwrap(); }
            else { assert!(result.unwrap_err().starts_with(match action { "child" => "EAGAIN:", "cancel" => "ECANCELED:", _ => "EBADF:" })); }
        }
        let path = if action == "success" { b"/target/child".as_slice() } else { b"/source/child".as_slice() };
        assert_eq!(block_on(read_fuse_file(&upper.inner, path, &Default::default())).unwrap(), b"kept");
        if action == "child" { assert_eq!(block_on(read_fuse_file(&fs, b"/target/new", &Default::default())).unwrap(), b"concurrent"); }
        if let Some(destruction) = destruction { block_on(destruction).unwrap(); }
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_rename_materializes_merged_tree_without_resurrecting_hidden_children() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    for layer in [&lower, &upper] {
        let dir = block_on(layer.mkdir(layer.root(), b"source", Some(0o755), &Default::default())).unwrap();
        layer.forget(dir.entry.ino, 1).unwrap();
    }
    let parent = lower.lookup(lower.root(), b"source", &Default::default()).unwrap();
    let nested = block_on(lower.mkdir(parent.ino, b"nested", Some(0o755), &Default::default())).unwrap();
    lower.forget(nested.entry.ino, 1).unwrap(); lower.forget(parent.ino, 1).unwrap();
    seed(lower.as_ref(), b"/source/nested/file", b"lower");
    seed(lower.as_ref(), b"/source/deleted", b"hidden");
    seed(upper.as_ref(), b"/source/upper", b"upper");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
    let nested = fs.lookup(source.ino, b"nested", &Default::default()).unwrap();
    let child = fs.lookup(nested.ino, b"file", &Default::default()).unwrap();
    block_on(fs.unlink(source.ino, b"deleted", &Default::default())).unwrap();
    block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default())).unwrap();
    assert!(fs.lookup(fs.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    let target = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
    assert_eq!(target.ino, source.ino);
    assert_eq!(fs.lookup(target.ino, b"nested", &Default::default()).unwrap().ino, nested.ino);
    assert_eq!(fs.lookup(nested.ino, b"file", &Default::default()).unwrap().ino, child.ino);
    assert!(fs.lookup(target.ino, b"deleted", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/target/nested/file", &Default::default())).unwrap(), b"lower");
    assert_eq!(block_on(read_fuse_file(&fs, b"/target/upper", &Default::default())).unwrap(), b"upper");
    seed(lower.as_ref(), b"/source/nested/file", b"later");
    assert_eq!(block_on(read_fuse_file(&fs, b"/target/nested/file", &Default::default())).unwrap(), b"lower");
    fs.forget(child.ino, 2).unwrap(); fs.forget(nested.ino, 2).unwrap(); fs.forget(source.ino, 2).unwrap();
    block_on(fs.destroy()).unwrap();
}


#[test]
fn overlay_merged_rename_rolls_back_copies_and_preserves_concurrent_writers() {
    use std::task::{Context, Waker};
    for action in ["cancel", "drop", "destroy", "lower_write", "lower_child", "target", "upper_write"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        for layer in [lower.as_ref(), &upper.inner] {
            let dir = block_on(layer.mkdir(layer.root(), b"source", Some(0o755), &Default::default())).unwrap(); layer.forget(dir.entry.ino, 1).unwrap();
        }
        seed(lower.as_ref(), b"/source/file", b"original");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRenameOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut rename = fs.rename(fs.root(), b"source", fs.root(), b"target", &options);
        assert!(rename.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending(), "{action}");
        assert_eq!(block_on(read_fuse_file(&upper.inner, b"/source/file", &Default::default())).unwrap(), b"original");
        match action {
            "lower_write" => seed(lower.as_ref(), b"/source/file", b"concurrent"),
            "lower_child" => seed(lower.as_ref(), b"/source/new", b"concurrent"),
            "target" => { let dir = block_on(lower.mkdir(lower.root(), b"target", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); },
            "upper_write" => { seed(&upper.inner, b"/source/file", b"writer"); cancel.cancel(); },
            "cancel" => cancel.cancel(),
            _ => (),
        }
        upper.gate.cancel();
        if action == "drop" {
            drop(rename);
            // A subsequent mutation drains the interrupted copy journal.
            block_on(fs.symlink(fs.root(), b"after", b"missing", &Default::default())).unwrap();
        } else if action == "destroy" {
            let destroy = fs.destroy();
            assert!(block_on(rename).unwrap_err().starts_with("EBADF:"));
            block_on(destroy).unwrap();
        } else {
            let error = block_on(rename).unwrap_err();
            assert!(error.starts_with(if matches!(action, "cancel" | "upper_write") { "ECANCELED:" } else { "EAGAIN:" }), "{action}: {error}");
        }
        if action == "upper_write" {
            assert_eq!(block_on(read_fuse_file(&upper.inner, b"/source/file", &Default::default())).unwrap(), b"writer");
        } else {
            assert!(block_on(read_fuse_file(&upper.inner, b"/source/file", &Default::default())).unwrap_err().starts_with("ENOENT:"), "{action}");
        }
        assert!(upper.lookup(upper.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"), "{action}");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_lower_tree_copy_interruption_cleans_directories_and_retains_lower_data() {
    use std::task::{Context, Waker};
    for action in ["cancel", "drop", "destroy"] {
        let lower = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        let upper = Arc::new(MemoryVfs::new().fuse());
        let source = block_on(lower.inner.mkdir(lower.root(), b"source", Some(0o755), &Default::default())).unwrap();
        let nested = block_on(lower.inner.mkdir(source.entry.ino, b"nested", Some(0o755), &Default::default())).unwrap();
        lower.forget(nested.entry.ino, 1).unwrap(); lower.forget(source.entry.ino, 1).unwrap();
        seed(&lower.inner, b"/source/nested/file", b"original");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FuseRenameOptions { mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut rename = fs.rename(fs.root(), b"source", fs.root(), b"target", &options);
        assert!(rename.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending(), "{action}");
        if action == "drop" { drop(rename); }
        else if action == "cancel" { cancel.cancel(); assert!(block_on(rename).unwrap_err().starts_with("ECANCELED:")); }
        else { let destroy = fs.destroy(); assert!(block_on(rename).unwrap_err().starts_with("EBADF:")); block_on(destroy).unwrap(); }
        block_on(fs.destroy()).unwrap();
        assert!(upper.lookup(upper.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"), "{action}");
        assert!(upper.lookup(upper.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"), "{action}");
        assert_eq!(block_on(read_fuse_file(&lower.inner, b"/source/nested/file", &Default::default())).unwrap(), b"original");
    }
}

#[test]
fn overlay_rename_does_not_read_upper_only_subtrees() {
    for merged in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        let source = block_on(upper.mkdir(upper.root(), b"source", Some(0o755), &Default::default())).unwrap();
        let private = block_on(upper.mkdir(source.entry.ino, b"private", Some(0o000), &Default::default())).unwrap();
        upper.forget(private.entry.ino, 1).unwrap(); upper.forget(source.entry.ino, 1).unwrap();
        if merged { let dir = block_on(lower.mkdir(lower.root(), b"source", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap(); }
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default())).unwrap();
        let target = upper.lookup(upper.root(), b"target", &Default::default()).unwrap();
        let private = upper.lookup(target.ino, b"private", &Default::default()).unwrap();
        assert_eq!(private.stat.metadata.mode & 0o7777, 0);
        upper.forget(private.ino, 1).unwrap(); upper.forget(target.ino, 1).unwrap();
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn dropping_overlay_releases_borrowed_backing_lookups() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/lower", b"lower"); seed(upper.as_ref(), b"/upper", b"upper");
    let low = lower.lookup(lower.root(), b"lower", &Default::default()).unwrap();
    let high = upper.lookup(upper.root(), b"upper", &Default::default()).unwrap();
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    for name in [b"lower".as_slice(), b"upper"] {
        let entry = fs.lookup(fs.root(), name, &Default::default()).unwrap();
        block_on(fs.open(entry.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    }
    drop(fs);
    lower.forget(low.ino, 1).unwrap(); upper.forget(high.ino, 1).unwrap();
    assert!(lower.getattr(low.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    assert!(upper.getattr(high.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/lower", &Default::default())).unwrap(), b"lower");
    assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/upper", &Default::default())).unwrap(), b"upper");
}

#[test]
fn failed_interrupted_copy_cleanup_does_not_skip_teardown_or_next_mutation() {
    use std::task::{Context, Waker};
    for next_mutation in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
        for layer in [lower.as_ref(), &upper.inner] {
            let dir = block_on(layer.mkdir(layer.root(), b"source", Some(0o755), &Default::default())).unwrap(); layer.forget(dir.entry.ino, 1).unwrap();
        }
        seed(lower.as_ref(), b"/source/file", b"data");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let source = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
        let file = fs.lookup(source.ino, b"file", &Default::default()).unwrap();
        block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
        let high = upper.lookup(upper.root(), b"source", &Default::default()).unwrap();
        let low_parent = lower.lookup(lower.root(), b"source", &Default::default()).unwrap();
        let low = lower.lookup(low_parent.ino, b"file", &Default::default()).unwrap(); lower.forget(low_parent.ino, 1).unwrap();
        let options = FuseRenameOptions::default();
        let mut rename = fs.rename(fs.root(), b"source", fs.root(), b"target", &options);
        assert!(rename.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending());
        block_on(upper.inner.setattr(high.ino, &FuseAttributes { mode: Some(0o555), ..Default::default() }, None, &Default::default())).unwrap();
        drop(rename); upper.gate.cancel();
        if next_mutation { block_on(fs.symlink(fs.root(), b"next", b"missing", &Default::default())).unwrap(); }
        assert!(block_on(fs.destroy()).unwrap_err().starts_with("EACCES:"));
        upper.forget(high.ino, 1).unwrap(); lower.forget(low.ino, 1).unwrap();
        assert!(upper.getattr(high.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
        assert!(lower.getattr(low.ino, None, &Default::default()).unwrap_err().starts_with("EBADF:"));
    }
}


#[test]
fn overlay_owned_file_cleanup_hides_lower_and_survives_dropped_view() {
    for drop_view in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"lower");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let created = block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { own_cleanup: true, ..Default::default() })).unwrap();
        fs.write(created.entry.ino, created.fh, 0, b"owned", &Default::default()).unwrap();
        let cleanup = created.cleanup.unwrap();
        fs.check_tree_cleanup(&cleanup, created.entry.ino, &Default::default()).unwrap();
        fs.release(created.entry.ino, created.fh, &Default::default()).unwrap(); fs.forget(created.entry.ino, 1).unwrap();
        if drop_view { drop(fs); block_on(cleanup.remove(&Default::default())).unwrap(); }
        else {
            block_on(cleanup.remove(&Default::default())).unwrap();
            assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            block_on(cleanup.remove(&Default::default())).unwrap();
            block_on(fs.destroy()).unwrap();
        }
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"lower");
    }
}

#[test]
fn overlay_cleanup_settlement_and_borrowed_destruction() {
    for action in ["close", "cancel", "replace", "destroy"] {
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let file = block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { own_cleanup: true, ..Default::default() })).unwrap();
        fs.write(file.entry.ino, file.fh, 0, b"owned", &Default::default()).unwrap();
        let lease = file.cleanup.unwrap(); fs.release(file.entry.ino, file.fh, &Default::default()).unwrap(); fs.forget(file.entry.ino, 1).unwrap();
        if action == "close" { block_on(lease.close()).unwrap(); assert!(block_on(lease.remove(&Default::default())).unwrap_err().starts_with("EBADF:")); }
        if action == "cancel" {
            let cancel = safe_bash_rust::CancellationToken::new(); cancel.cancel();
            assert!(block_on(lease.remove(&FuseCleanupOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() })).unwrap_err().starts_with("ECANCELED:"));
        }
        if action == "replace" {
            seed(upper.as_ref(), b"/other", b"foreign");
            block_on(upper.rename(upper.root(), b"other", upper.root(), b"file", &Default::default())).unwrap();
            assert!(block_on(lease.remove(&Default::default())).unwrap_err().starts_with("EAGAIN:"));
        }
        drop(lease);
        block_on(fs.destroy()).unwrap();
        assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/file", &Default::default())).unwrap(), if action == "replace" { b"foreign".as_slice() } else { b"owned" });
        block_on(upper.destroy()).unwrap();
    }
}

#[test]
fn overlay_owns_directory_and_publication_cleanup() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let directory = block_on(fs.mkdir(fs.root(), b"owned", Some(0o755), &FuseMkdirOptions { own_cleanup: true, ..Default::default() })).unwrap();
    seed(&fs, b"/owned/child", b"child");
    fs.forget(directory.entry.ino, 1).unwrap();
    block_on(directory.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert!(fs.lookup(fs.root(), b"owned", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    let closes = std::cell::Cell::new(0); let mut bytes = Some(b"owned".to_vec());
    let published = block_on(fs.publish(fs.root(), b"published", Box::new(OverlaySource { next: Box::new(|| Ok(bytes.take())), closes: &closes }), &FusePublicationOptions { own_cleanup: true, ..Default::default() })).unwrap();
    fs.check_tree_cleanup(published.cleanup.as_ref().unwrap(), published.entry.ino, &Default::default()).unwrap();
    fs.forget(published.entry.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
    assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/published", &Default::default())).unwrap(), b"owned");
    block_on(published.cleanup.unwrap().remove(&Default::default())).unwrap();
    assert!(upper.lookup(upper.root(), b"published", &Default::default()).unwrap_err().starts_with("ENOENT:"));
}

#[test]
fn overlay_prepares_cleanup_for_a_merged_directory() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    let dir = block_on(lower.mkdir(lower.root(), b"dir", Some(0o755), &Default::default())).unwrap(); lower.forget(dir.entry.ino, 1).unwrap();
    seed(lower.as_ref(), b"/dir/file", b"lower");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let dir = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let lease = block_on(fs.prepare_tree_cleanup(fs.root(), b"dir", dir.ino, &Default::default())).unwrap();
    fs.check_tree_cleanup(&lease, dir.ino, &Default::default()).unwrap(); fs.forget(dir.ino, 1).unwrap();
    block_on(lease.remove(&Default::default())).unwrap();
    assert!(fs.lookup(fs.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert!(upper.lookup(upper.root(), b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/dir/file", &Default::default())).unwrap(), b"lower");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_cleanup_refuses_a_renamed_entry_after_its_old_parent_is_forgotten() {
    let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let parent = block_on(fs.mkdir(fs.root(), b"work", Some(0o755), &Default::default())).unwrap();
    let file = block_on(fs.create(parent.entry.ino, b"file", &FuseCreateOptions { own_cleanup: true, ..Default::default() })).unwrap();
    fs.write(file.entry.ino, file.fh, 0, b"owned", &Default::default()).unwrap();
    fs.release(file.entry.ino, file.fh, &Default::default()).unwrap(); fs.forget(file.entry.ino, 1).unwrap();
    block_on(fs.rename(parent.entry.ino, b"file", fs.root(), b"moved", &Default::default())).unwrap();
    fs.forget(parent.entry.ino, 1).unwrap();
    assert!(block_on(file.cleanup.unwrap().remove(&Default::default())).unwrap_err().starts_with("EAGAIN:"));
    assert_eq!(block_on(read_fuse_file(&fs, b"/moved", &Default::default())).unwrap(), b"owned");
    block_on(fs.symlink(fs.root(), b"after", b"missing", &Default::default())).unwrap();
    block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_directory_restoration_survives_view_drop_and_preserves_foreign_mode() {
    for action in ["restore", "drop", "destroy", "foreign"] {
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let dir = block_on(fs.mkdir(fs.root(), b"dir", Some(0o700), &FuseMkdirOptions { restore_mode: Some(0o555), ..Default::default() })).unwrap();
        let restore = dir.mode_restore.unwrap();
        fs.forget(dir.entry.ino, 1).unwrap();
        let backing = upper.lookup(upper.root(), b"dir", &Default::default()).unwrap();
        if action == "foreign" {
            block_on(upper.setattr(backing.ino, &FuseAttributes { mode: Some(0o600), ..Default::default() }, None, &Default::default())).unwrap();
            assert!(block_on(restore.restore()).unwrap_err().starts_with("EAGAIN:"));
            block_on(fs.destroy()).unwrap();
        } else if action == "drop" { drop(fs); block_on(restore.restore()).unwrap(); }
        else if action == "destroy" { drop(restore); block_on(fs.destroy()).unwrap(); }
        else { block_on(restore.restore()).unwrap(); block_on(restore.restore()).unwrap(); block_on(fs.destroy()).unwrap(); }
        assert_eq!(upper.getattr(backing.ino, None, &Default::default()).unwrap().metadata.mode & 0o7777, if action == "foreign" { 0o600 } else { 0o555 });
        upper.forget(backing.ino, 1).unwrap();
    }
}

#[test]
fn overlay_restoration_retains_ancestor_guards_and_caller_cleanup() {
    for replace in [false, true] {
        let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let parent = block_on(fs.mkdir(fs.root(), b"work", Some(0o755), &Default::default())).unwrap();
        let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"work".to_vec(), ino: parent.entry.ino }];
        let dir = block_on(fs.mkdir(parent.entry.ino, b"dir", Some(0o700), &FuseMkdirOptions { mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() }, restore_mode: Some(0o555), own_cleanup: !replace, ..Default::default() })).unwrap();
        fs.forget(dir.entry.ino, 1).unwrap(); fs.forget(parent.entry.ino, 1).unwrap();
        if replace {
            block_on(upper.rename(upper.root(), b"work", upper.root(), b"moved", &Default::default())).unwrap();
            let replacement = block_on(upper.mkdir(upper.root(), b"work", Some(0o755), &Default::default())).unwrap(); upper.forget(replacement.entry.ino, 1).unwrap();
            assert!(block_on(dir.mode_restore.unwrap().restore()).unwrap_err().starts_with("EAGAIN:"));
            block_on(fs.destroy()).unwrap();
        } else {
            block_on(fs.destroy()).unwrap();
            block_on(dir.mode_restore.unwrap().restore()).unwrap();
            let work = upper.lookup(upper.root(), b"work", &Default::default()).unwrap();
            let retained = upper.lookup(work.ino, b"dir", &Default::default()).unwrap();
            assert_eq!(retained.stat.metadata.mode & 0o7777, 0o555);
            upper.forget(retained.ino, 1).unwrap();
            block_on(dir.cleanup.unwrap().remove(&Default::default())).unwrap();
            assert!(upper.lookup(work.ino, b"dir", &Default::default()).unwrap_err().starts_with("ENOENT:")); upper.forget(work.ino, 1).unwrap();
        }
    }
}


#[test]
fn unsupported_restoration_does_not_copy_lower_parent_chain() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    for name in [b"parent".as_slice(), b"unrelated"] {
        let entry = block_on(lower.mkdir(lower.root(), name, Some(0o755), &Default::default())).unwrap();
        lower.forget(entry.entry.ino, 1).unwrap();
    }
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let parent = fs.lookup(fs.root(), b"parent", &Default::default()).unwrap();
    let unrelated = fs.lookup(fs.root(), b"unrelated", &Default::default()).unwrap();
    let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"unrelated".to_vec(), ino: unrelated.ino }];
    let error = block_on(fs.mkdir(parent.ino, b"child", Some(0o700), &FuseMkdirOptions {
        mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() },
        restore_mode: Some(0o555), ..Default::default()
    })).unwrap_err();
    assert!(error.starts_with("ENOTSUP:"), "{error}");
    assert!(upper.lookup(upper.root(), b"parent", &Default::default()).unwrap_err().starts_with("ENOENT:"));
    let ancestors = [FuseAncestorBinding { parent: fs.root(), name: b"parent".to_vec(), ino: parent.ino }];
    let child = block_on(fs.mkdir(parent.ino, b"child", Some(0o700), &FuseMkdirOptions {
        mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() },
        restore_mode: Some(0o555), ..Default::default()
    })).unwrap();
    block_on(child.mode_restore.unwrap().restore()).unwrap();
    assert_eq!(fs.getattr(child.entry.ino, None, &Default::default()).unwrap().metadata.mode & 0o7777, 0o555);
    fs.forget(child.entry.ino, 1).unwrap();
    fs.forget(parent.ino, 1).unwrap(); fs.forget(unrelated.ino, 1).unwrap();
    block_on(fs.destroy()).unwrap();
}


#[test]
fn overlay_destroy_preserves_caller_cleanup_until_explicit_settlement() {
    for remove in [false, true] {
        let storage = MemoryVfs::new();
        let upper = Arc::new(storage.fuse());
        let fs = OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), upper.clone()).unwrap();
        let file = block_on(fs.create(fs.root(), b"file", &FuseCreateOptions { own_cleanup: true, ..Default::default() })).unwrap();
        fs.write(file.entry.ino, file.fh, 0, b"owned", &Default::default()).unwrap();
        let lease = file.cleanup.unwrap();
        fs.release(file.entry.ino, file.fh, &Default::default()).unwrap(); fs.forget(file.entry.ino, 1).unwrap();
        block_on(fs.destroy()).unwrap();
        assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/file", &Default::default())).unwrap(), b"owned");
        if remove {
            block_on(lease.remove(&Default::default())).unwrap();
            assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        } else {
            block_on(lease.close()).unwrap();
        }
        block_on(upper.destroy()).unwrap();
        if !remove { assert_eq!(block_on(read_fuse_file(&storage.fuse(), b"/file", &Default::default())).unwrap(), b"owned"); }
    }
}


#[test]
fn overlay_renames_upper_special_entries_without_reading_payload() {
    use safe_bash_rust::vfs::VfsEntryKind;
    for (kind, mode) in [(VfsEntryKind::Character, 0o020000), (VfsEntryKind::Fifo, 0o010000), (VfsEntryKind::Socket, 0o140000)] {
        for in_upper in [false, true] {
            let mut provider = CallbackFs::new(MemoryVfs::new().fuse());
            seed(&provider.inner, b"/source", b"payload");
            provider.special = Some((kind, mode));
            for event in ["opened", "read", "published"] { provider.on(event, || panic!("rename accessed a special-file payload")); }
            let provider = Arc::new(provider);
            let other = Arc::new(MemoryVfs::new().fuse());
            let fs = if in_upper { OverlayFuse::new(other.clone(), provider.clone()) } else { OverlayFuse::new(provider.clone(), other.clone()) }.unwrap();
            let before = fs.lookup(fs.root(), b"source", &Default::default()).unwrap();
            let renamed = block_on(fs.rename(fs.root(), b"source", fs.root(), b"target", &Default::default()));
            if in_upper {
                renamed.unwrap();
                let after = fs.lookup(fs.root(), b"target", &Default::default()).unwrap();
                assert_eq!(after.ino, before.ino); assert_eq!(after.stat.metadata.kind, kind);
                assert_eq!(after.stat.metadata.mode & 0o170000, mode);
                assert!(fs.lookup(fs.root(), b"source", &Default::default()).unwrap_err().starts_with("ENOENT:"));
                fs.forget(after.ino, 1).unwrap();
            } else {
                assert!(renamed.unwrap_err().starts_with("ENOTSUP:"));
                assert!(other.lookup(other.root(), b"target", &Default::default()).unwrap_err().starts_with("ENOENT:"));
            }
            fs.forget(before.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_cleanup_of_upper_only_entry_allows_later_lower_names() {
    for directory in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
        let (ino, cleanup) = if directory {
            let entry = block_on(fs.mkdir(fs.root(), b"owned", Some(0o755), &FuseMkdirOptions { own_cleanup: true, ..Default::default() })).unwrap();
            (entry.entry.ino, entry.cleanup.unwrap())
        } else {
            let entry = block_on(fs.create(fs.root(), b"owned", &FuseCreateOptions { own_cleanup: true, ..Default::default() })).unwrap();
            fs.release(entry.entry.ino, entry.fh, &Default::default()).unwrap();
            (entry.entry.ino, entry.cleanup.unwrap())
        };
        fs.forget(ino, 1).unwrap(); block_on(cleanup.remove(&Default::default())).unwrap();
        seed(lower.as_ref(), b"/owned", b"later");
        assert_eq!(block_on(read_fuse_file(&fs, b"/owned", &Default::default())).unwrap(), b"later");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_cleanup_and_unlink_keep_markers_without_lower_atomic_observations() {
    for cleanup in [false, true] {
        let lower = Arc::new(CallbackFs::new(MemoryVfs::new().fuse()));
        let upper = Arc::new(MemoryVfs::new().fuse());
        if cleanup {
            let dir = block_on(upper.mkdir(upper.root(), b"file", Some(0o755), &Default::default())).unwrap(); upper.forget(dir.entry.ino, 1).unwrap();
        } else { seed(upper.as_ref(), b"/file", b"upper"); }
        let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
        if cleanup {
            let dir = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
            let lease = block_on(fs.prepare_tree_cleanup(fs.root(), b"file", dir.ino, &Default::default())).unwrap(); fs.forget(dir.ino, 1).unwrap();
            block_on(lease.remove(&Default::default())).unwrap();
        } else { block_on(fs.unlink(fs.root(), b"file", &Default::default())).unwrap(); }
        seed(lower.as_ref(), b"/file", b"later");
        assert!(fs.lookup(fs.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"later");
        block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_lower_identity_publication_keeps_identity_and_cleans_failed_copies() {
    for action in ["success", "failure", "lower-change", "upper-change", "scratch-failure"] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let closes = std::cell::Cell::new(0); let mut emitted = false;
        let source = OverlaySource { closes: &closes, next: Box::new(|| {
            if emitted { return Ok(None); } emitted = true;
            if action == "lower-change" { seed(lower.as_ref(), b"/file", b"foreign"); }
            if action == "upper-change" { seed(upper.as_ref(), b"/file", b"foreign"); }
            if action == "scratch-failure" { seed(&fs, b"/scratch", b"scratch"); }
            if matches!(action, "failure" | "scratch-failure") { return Err("producer failed".into()); }
            Ok(Some(b"replacement".to_vec()))
        }) };
        let result = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() }));
        if action == "success" {
            let published = result.unwrap(); assert_eq!(published.entry.ino, file.ino); fs.forget(published.entry.ino, 1).unwrap();
        } else {
            let error = result.unwrap_err();
            assert!(if matches!(action, "lower-change" | "upper-change") { error.starts_with("EAGAIN:") } else { error == "producer failed" }, "{action}: {error}");
        }
        assert_eq!(closes.get(), 1);
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), match action { "success" => b"replacement".as_slice(), "lower-change" | "upper-change" => b"foreign", _ => b"original" }, "{action}");
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), if action == "lower-change" { b"foreign".as_slice() } else { b"original" });
        if matches!(action, "failure" | "lower-change" | "scratch-failure") { assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:")); }
        if action == "scratch-failure" { assert_eq!(block_on(read_fuse_file(&fs, b"/scratch", &Default::default())).unwrap(), b"scratch"); }
        fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn lower_identity_publication_rejects_open_or_shared_lower_before_consuming() {
    for shared in [false, true] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original");
        if shared {
            let file = lower.lookup(lower.root(), b"file", &Default::default()).unwrap();
            let linked = block_on(lower.link(file.ino, lower.root(), b"alias", &Default::default())).unwrap();
            lower.forget(file.ino, 1).unwrap(); lower.forget(linked.ino, 1).unwrap();
        }
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let fh = if !shared { Some(block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap()) } else { None };
        let closes = std::cell::Cell::new(0);
        let source = OverlaySource { closes: &closes, next: Box::new(|| panic!("unsupported identity publication consumed input")) };
        let error = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() })).unwrap_err();
        assert!(error.starts_with("ENOTSUP:"));
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        if let Some(fh) = fh { assert_eq!(fs.read(file.ino, fh, 0, 64, &Default::default()).unwrap(), b"original"); fs.release(file.ino, fh, &Default::default()).unwrap(); }
        fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn pending_lower_identity_publication_keeps_copies_until_cancel_drop_or_destroy() {
    use std::task::{Context, Poll, Waker};
    struct Pending;
    impl FuseByteSource for Pending {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> { Poll::Pending }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> { Poll::Ready(Ok(())) }
    }
    for action in ["cancel", "drop", "destroy"] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let options = FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, mutation: FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() }, ..Default::default() };
        let mut pending = fs.publish(fs.root(), b"file", Box::new(Pending), &options);
        assert!(pending.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending());
        seed(&fs, b"/scratch", b"scratch");
        assert_eq!(block_on(read_fuse_file(upper.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
        if action == "cancel" {
            cancel.cancel(); assert!(block_on(pending).unwrap_err().starts_with("ECANCELED:"));
        } else {
            drop(pending);
            if action == "destroy" { block_on(fs.destroy()).unwrap(); }
            else { seed(&fs, b"/after", b"after"); }
        }
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"original");
        if action != "destroy" { fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap(); }
    }
}


#[test]
fn failed_identity_publication_preserves_a_concurrently_opened_writer() {
    let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"original");
    let fs = OverlayFuse::new(lower, upper).unwrap();
    let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
    let writer = std::cell::Cell::new(None); let closes = std::cell::Cell::new(0);
    let source = OverlaySource { closes: &closes, next: Box::new(|| {
        writer.set(Some(block_on(fs.open(file.ino, &FuseOpenOptions { access: FuseAccess::Write, synchronization: None, write_operation: Some(FuseWriteOperation::Write), special: None }, &Default::default())).unwrap()));
        Err("producer failed".into())
    }) };
    let error = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() })).unwrap_err();
    assert_eq!(error, "producer failed");
    let fh = writer.get().unwrap(); fs.write(file.ino, fh, 0, b"written!", &Default::default()).unwrap(); fs.release(file.ino, fh, &Default::default()).unwrap();
    assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"written!");
    fs.forget(file.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn publication_cannot_adopt_another_attempts_abandoned_copies() {
    use std::task::{Context, Poll, Waker};
    struct Pending;
    impl FuseByteSource for Pending {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> { Poll::Pending }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> { Poll::Ready(Ok(())) }
    }
    let lower = Arc::new(MemoryVfs::new().fuse());
    let mut backing = CallbackFs::new(MemoryVfs::new().fuse()); backing.delegate_unlink = true;
    let upper = Arc::new(backing);
    for path in [b"/a".as_slice(), b"/b"] { seed(lower.as_ref(), path, b"original"); }
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let ready = std::sync::Barrier::new(2);
    let dropping = Arc::new(std::sync::Barrier::new(2)); let dropped = Arc::new(std::sync::Barrier::new(2));
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let file = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
            let options = FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() };
            let mut future = fs.publish(fs.root(), b"a", Box::new(Pending), &options);
            assert!(future.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending()); ready.wait(); dropping.wait();
            drop(future); dropped.wait(); fs.forget(file.ino, 1).unwrap();
        });
        ready.wait();
        let (dropping, dropped) = (dropping.clone(), dropped.clone());
        upper.on("published", move || { dropping.wait(); dropped.wait(); });
        let file = fs.lookup(fs.root(), b"b", &Default::default()).unwrap();
        let closes = std::cell::Cell::new(0); let mut bytes = Some(b"new".to_vec());
        let source = OverlaySource { closes: &closes, next: Box::new(|| Ok(bytes.take())) };
        let published = block_on(fs.publish(fs.root(), b"b", Box::new(source), &FusePublicationOptions { expected: file.stat.revision, preserve_identity: true, ..Default::default() })).unwrap();
        fs.forget(file.ino, 1).unwrap(); fs.forget(published.entry.ino, 1).unwrap();
    });
    seed(&fs, b"/drain", b"drain");
    assert!(upper.lookup(upper.root(), b"a", &Default::default()).is_err(), "another publication kept the abandoned copy");
    assert_eq!(block_on(read_fuse_file(&fs, b"/b", &Default::default())).unwrap(), b"new");
    block_on(fs.destroy()).unwrap();
}

#[test]
fn dropped_publication_during_another_rollback_cannot_replace_its_journal_entry() {
    use std::task::{Context, Poll, Waker};
    struct Pending;
    impl FuseByteSource for Pending {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> { Poll::Pending }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> { Poll::Ready(Ok(())) }
    }
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(GatedFs { inner: MemoryVfs::new().fuse(), gate: safe_bash_rust::CancellationToken::new() });
    for path in [b"/a".as_slice(), b"/b"] { seed(lower.as_ref(), path, b"original"); }
    let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
    let a = fs.lookup(fs.root(), b"a", &Default::default()).unwrap(); let b = fs.lookup(fs.root(), b"b", &Default::default()).unwrap();
    let a_options = FusePublicationOptions { expected: a.stat.revision, preserve_identity: true, ..Default::default() };
    let b_options = FusePublicationOptions { expected: b.stat.revision, preserve_identity: true, ..Default::default() };
    let mut a_future = fs.publish(fs.root(), b"a", Box::new(Pending), &a_options);
    let mut b_future = fs.publish(fs.root(), b"b", Box::new(Pending), &b_options);
    let mut cx = Context::from_waker(Waker::noop());
    assert!(a_future.as_mut().poll(&mut cx).is_pending()); assert!(b_future.as_mut().poll(&mut cx).is_pending());
    drop(a_future);
    let options = FuseMutationOptions::default();
    let mut next = fs.symlink(fs.root(), b"link", b"a", &options);
    assert!(next.as_mut().poll(&mut cx).is_pending());
    drop(b_future); upper.gate.cancel();
    let link = block_on(next).unwrap(); fs.forget(link.ino, 1).unwrap();
    seed(&fs, b"/drain", b"drain");
    for name in [b"a".as_slice(), b"b"] { assert!(upper.lookup(upper.root(), name, &Default::default()).unwrap_err().starts_with("ENOENT:")); }
    fs.forget(a.ino, 1).unwrap(); fs.forget(b.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
}

#[test]
fn overlay_backup_publication_atomically_replaces_each_layer_combination() {
    for source_upper in [false, true] {
        for backup_layer in ["absent", "lower", "upper"] {
            let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
            seed(if source_upper { upper.as_ref() } else { lower.as_ref() }, b"/file", b"original");
            if backup_layer != "absent" { seed(if backup_layer == "upper" { upper.as_ref() } else { lower.as_ref() }, b"/backup", b"old-backup"); }
            let fs = OverlayFuse::new(lower.clone(), upper).unwrap();
            let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
            let backup = if backup_layer == "absent" { None } else { Some(fs.lookup(fs.root(), b"backup", &Default::default()).unwrap()) };
            let closes = std::cell::Cell::new(0); let mut bytes = Some(b"replacement".to_vec());
            let source = OverlaySource { closes: &closes, next: Box::new(|| Ok(bytes.take())) };
            let result = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions {
                expected: file.stat.revision, backup: Some(FusePublicationBackup { rename: false, mutation: Default::default(), parent: fs.root(), name: b"backup".to_vec(), expected: backup.as_ref().and_then(|entry| entry.stat.revision.clone()) }), ..Default::default()
            })).unwrap();
            assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"replacement");
            assert_eq!(block_on(read_fuse_file(&fs, b"/backup", &Default::default())).unwrap(), b"original");
            if !source_upper { assert_eq!(block_on(read_fuse_file(lower.as_ref(), b"/file", &Default::default())).unwrap(), b"original"); }
            assert_eq!(closes.get(), 1); fs.forget(result.entry.ino, 1).unwrap(); fs.forget(file.ino, 1).unwrap();
            if let Some(backup) = backup { fs.forget(backup.ino, 1).unwrap(); }
            block_on(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn overlay_backup_publication_preserves_files_on_failure_and_conflict() {
    for action in ["producer", "lower-backup", "upper-backup", "new-backup", "primary"] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original");
        if action != "new-backup" { seed(if action == "upper-backup" { upper.as_ref() } else { lower.as_ref() }, b"/backup", b"old-backup"); }
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap();
        let backup = fs.lookup(fs.root(), b"backup", &Default::default()).ok();
        let closes = std::cell::Cell::new(0); let mut first = true;
        let source = OverlaySource { closes: &closes, next: Box::new(|| {
            if !first { return Ok(None); } first = false;
            match action {
                "producer" => return Err("producer failed".into()),
                "lower-backup" => seed(lower.as_ref(), b"/backup", b"foreign"),
                "upper-backup" => seed(upper.as_ref(), b"/backup", b"foreign"),
                "new-backup" => seed(&fs, b"/backup", b"foreign"),
                "primary" => seed(&fs, b"/file", b"foreign"),
                _ => unreachable!(),
            }
            Ok(Some(b"replacement".to_vec()))
        }) };
        let result = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions {
            expected: file.stat.revision, backup: Some(FusePublicationBackup { rename: false, mutation: Default::default(), parent: fs.root(), name: b"backup".to_vec(), expected: backup.as_ref().and_then(|entry| entry.stat.revision.clone()) }), ..Default::default()
        }));
        let error = result.unwrap_err();
        assert!(error.starts_with(if action == "producer" { "producer failed" } else if action == "new-backup" { "EEXIST:" } else { "EAGAIN:" }), "{action}: {error}");
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), if action == "primary" { b"foreign".as_slice() } else { b"original" });
        assert_eq!(block_on(read_fuse_file(&fs, b"/backup", &Default::default())).unwrap(), if matches!(action, "producer" | "primary") { b"old-backup".as_slice() } else { b"foreign" });
        assert_eq!(closes.get(), 1);
        if action != "primary" { assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:")); }
        fs.forget(file.ino, 1).unwrap(); if let Some(backup) = backup { fs.forget(backup.ino, 1).unwrap(); } block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_backup_publication_cancellation_and_drop_remove_only_provisional_copies() {
    use std::task::{Context, Poll, Waker};
    struct Pending;
    impl FuseByteSource for Pending {
        fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> { Poll::Pending }
        fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> { Poll::Ready(Ok(())) }
    }
    for action in ["cancel", "backup-cancel", "drop"] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original"); seed(upper.as_ref(), b"/backup", b"old-backup");
        let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap(); let backup = fs.lookup(fs.root(), b"backup", &Default::default()).unwrap();
        let cancel = safe_bash_rust::CancellationToken::new();
        let mutation = || FuseMutationOptions { operation: FuseOptions { cancel: Some(&cancel), ..Default::default() }, ..Default::default() };
        let options = FusePublicationOptions {
            expected: file.stat.revision, mutation: if action == "backup-cancel" { Default::default() } else { mutation() },
            backup: Some(FusePublicationBackup { rename: false, mutation: if action == "backup-cancel" { mutation() } else { Default::default() }, parent: fs.root(), name: b"backup".to_vec(), expected: backup.stat.revision }), ..Default::default()
        };
        let mut pending = fs.publish(fs.root(), b"file", Box::new(Pending), &options); let mut cx = Context::from_waker(Waker::noop());
        assert!(pending.as_mut().poll(&mut cx).is_pending());
        seed(&fs, b"/scratch", b"scratch");
        if action == "drop" { drop(pending); seed(&fs, b"/after", b"after"); } else {
            cancel.cancel();
            assert!(matches!(pending.as_mut().poll(&mut cx), Poll::Ready(Err(reason)) if reason.starts_with("ECANCELED:")), "{action}"); drop(pending);
        }
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        assert_eq!(block_on(read_fuse_file(&fs, b"/file", &Default::default())).unwrap(), b"original");
        assert_eq!(block_on(read_fuse_file(&fs, b"/backup", &Default::default())).unwrap(), b"old-backup");
        assert_eq!(block_on(read_fuse_file(&fs, b"/scratch", &Default::default())).unwrap(), b"scratch");
        fs.forget(file.ino, 1).unwrap(); fs.forget(backup.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_backup_publication_refuses_invalid_targets_before_consumption() {
    for action in ["same-name", "wrong-parent-receipt", "cross-parent-rename", "identity", "missing-source", "stale-backup", "directory"] {
        let lower = Arc::new(MemoryVfs::new().fuse()); let upper = Arc::new(MemoryVfs::new().fuse());
        seed(lower.as_ref(), b"/file", b"original"); seed(lower.as_ref(), b"/backup", b"old-backup");
        let fs = OverlayFuse::new(lower, upper.clone()).unwrap();
        let file = fs.lookup(fs.root(), b"file", &Default::default()).unwrap(); let backup = fs.lookup(fs.root(), b"backup", &Default::default()).unwrap();
        let dir = block_on(fs.mkdir(fs.root(), b"dir", Some(0o755), &Default::default())).unwrap();
        let closes = std::cell::Cell::new(0);
        let source = OverlaySource { closes: &closes, next: Box::new(|| panic!("input must not be consumed: {action}")) };
        let error = block_on(fs.publish(fs.root(), b"file", Box::new(source), &FusePublicationOptions {
            expected: if action == "missing-source" { None } else { file.stat.revision.clone() }, preserve_identity: action == "identity",
            backup: Some(FusePublicationBackup { rename: action == "cross-parent-rename",
                mutation: Default::default(), parent: if matches!(action, "wrong-parent-receipt" | "cross-parent-rename") { dir.entry.ino } else { fs.root() },
                name: match action { "same-name" => b"file".to_vec(), "directory" => b"dir".to_vec(), _ => b"backup".to_vec() },
                expected: if action == "stale-backup" { file.stat.revision } else { backup.stat.revision },
            }), ..Default::default()
        })).unwrap_err();
        let code = match action { "cross-parent-rename" => "ENOTSUP:", "wrong-parent-receipt" | "stale-backup" => "EAGAIN:", "directory" => "EISDIR:", _ => "EINVAL:" };
        assert!(error.starts_with(code), "{action}: {error}");
        assert!(upper.lookup(upper.root(), b"file", &Default::default()).unwrap_err().starts_with("ENOENT:"));
        fs.forget(dir.entry.ino, 1).unwrap(); fs.forget(file.ino, 1).unwrap(); fs.forget(backup.ino, 1).unwrap(); block_on(fs.destroy()).unwrap();
    }
}

#[test]
fn overlay_confirms_followed_suffixes_and_keeps_raw_dangling_links() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    for layer in [&lower, &upper] {
        let directory = block_on(layer.mkdir(layer.root(), b"dir", Some(0o755), &Default::default())).unwrap();
        layer.forget(directory.entry.ino, 1).unwrap();
        seed(layer.as_ref(), b"/dir/shared", b"ok");
    }
    seed(lower.as_ref(), b"/dir/only-lower", b"lower");
    for (target, name) in [(b"dir".as_slice(), b"link".as_slice()), (b"absent", b"dangling")] {
        let entry = block_on(upper.symlink(upper.root(), name, target, &Default::default())).unwrap();
        upper.forget(entry.ino, 1).unwrap();
    }
    let directory = upper.lookup(upper.root(), b"dir", &Default::default()).unwrap();
    let absolute = block_on(upper.symlink(directory.ino, b"absolute", b"/dir/shared", &Default::default())).unwrap();
    upper.forget(absolute.ino, 1).unwrap();
    upper.forget(directory.ino, 1).unwrap();
    let fs = OverlayFuse::new(lower, upper).unwrap();
    let directory = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
    let link = fs.lookup(directory.ino, b"absolute", &Default::default()).unwrap();
    fs.confirm_follow(&FuseFollowConfirmation {
        root: directory.ino, link: FuseAncestorBinding { parent: directory.ino, name: b"absolute".to_vec(), ino: link.ino },
        operand: b"/absolute".to_vec(), canonical: b"/shared".to_vec(), confined: true,
        follow_final: true, allow_missing: false, absolute_prefix: Some(b"/dir".to_vec()),
    }, &Default::default()).unwrap();
    fs.forget(link.ino, 1).unwrap();
    fs.forget(directory.ino, 1).unwrap();
    let link = fs.lookup(fs.root(), b"dangling", &Default::default()).unwrap();
    assert_eq!(fs.readlink(link.ino, &Default::default()).unwrap(), b"absent");
    fs.forget(link.ino, 1).unwrap();
    assert_eq!(block_on(read_fuse_file(&fs, b"/link/shared", &Default::default())).unwrap(), b"ok");
    assert!(matches!(resolve_fuse_path(&fs, b"/link/only-lower", &Default::default()), Err(error) if error.starts_with("ENOENT:")));
    let mut missing = resolve_fuse_publication_target(&fs, b"/link/new", &ResolveFusePathOptions {
        follow_final: false, ..Default::default()
    }).unwrap();
    assert!(missing.entry.is_none());
    assert_eq!(missing.canonical_path, b"/dir/new");
    missing.forget().unwrap();
}


#[test]
fn guarded_getattr_preserves_lower_handle_after_copy_up_and_checks_merged_directory() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let upper = Arc::new(MemoryVfs::new().fuse());
    seed(lower.as_ref(), b"/file", b"lower");
    let fs = OverlayFuse::new(lower.clone(), upper.clone()).unwrap();
    let mut input = block_on(open_fuse_file(&fs, b"/file", &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &Default::default())).unwrap();
    let ino = input.path.entry.ino;
    let guard = FuseGetattrOptions {
        expected: fs.getattr(ino, Some(input.fh), &Default::default()).unwrap().revision,
        ..Default::default()
    };
    seed(&fs, b"/file", b"upper");
    assert!(fs.getattr(ino, Some(input.fh), &guard).is_ok());
    assert!(fs.getattr(ino, None, &guard).unwrap_err().starts_with("EAGAIN:"));
    let root_guard = FuseGetattrOptions {
        expected: fs.getattr(fs.root(), None, &Default::default()).unwrap().revision,
        ..Default::default()
    };
    assert!(fs.getattr(fs.root(), None, &root_guard).is_ok());
    seed(lower.as_ref(), b"/added", b"new");
    assert!(fs.getattr(fs.root(), None, &root_guard).unwrap_err().starts_with("EAGAIN:"));
    input.release(&Default::default()).unwrap();
    block_on(fs.destroy()).unwrap();
    block_on(lower.destroy()).unwrap();
    block_on(upper.destroy()).unwrap();
}
