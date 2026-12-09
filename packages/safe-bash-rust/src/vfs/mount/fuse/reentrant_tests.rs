use super::*;
use crate::SafeBashFs;

type Callback = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
struct CallbackFuse {
    inner: crate::vfs::memory::MemoryFuse,
    callback: Mutex<Option<Callback>>,
}
impl CallbackFuse {
    fn call(&self, operation: &str) -> Result<(), String> {
        let callback = self.callback.lock().unwrap().clone();
        callback.map_or(Ok(()), |callback| callback(operation))
    }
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
    fn release(&self, ino: FuseInode, fh: FuseFileHandle) -> Result<(), String> {
        self.call("release")?;
        self.inner.release(ino, fh)?;
        self.call("released")
    }
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    forward! {
        lookup(parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseOptions<'_>) -> Result<FuseStat, String>;
        open(ino: FuseInode, open: &FuseOpenOptions, options: &FuseOptions<'_>) -> Result<FuseFileHandle, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseOptions<'_>) -> Result<FuseAppendResult, String>;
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
    storage.mkdir_all("/dir").unwrap();
    storage.write_file("/dir/file", b"data").unwrap();
    storage.symlink("target", "/dir/link").unwrap();
    let core = Arc::new(CallbackFuse {
        inner: storage.fuse(),
        callback: Mutex::new(None),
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
    fn restore(&self) -> Result<(), String> {
        panic!("backing restore panicked")
    }
}
#[test]
fn panicking_destruction_settles_later_destroyers() {
    let (fs, _) = fixture();
    let _lease = fs.own_restore(1, Arc::new(PanicRestore));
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
                fs.open(
                    dir.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                )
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
            "release" => fs.release(dir.ino, fh.unwrap()).unwrap(),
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
                fs.open(
                    entry.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                )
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
            fs.release(entry.ino, fh).unwrap();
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
        let fh = fs
            .open(
                entry.ino,
                &FuseOpenOptions {
                    access: FuseAccess::ReadWrite,
                    synchronization: None,
                    write_operation: None,
                    special: None,
                },
                &Default::default(),
            )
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
            fs.release(entry.ino, fh).unwrap();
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
            "getattr" => fs.getattr(entry.ino, Some(fh), &options).map(|_| ()),
            "file_info" => fs.file_info(entry.ino, fh, &options).map(|_| ()),
            "seek_end" => fs.seek_end(entry.ino, fh, &options).map(|_| ()),
            "probe_read" => fs.probe_read(entry.ino, fh, &options).map(|_| ()),
            "read" => fs
                .read(entry.ino, fh, 0, 4, &options)
                .map(|bytes| assert_eq!(bytes, b"data")),
            "write" => fs
                .write(entry.ino, fh, 0, b"x", &options)
                .map(|count| assert_eq!(count, 1)),
            "append" => fs
                .append(entry.ino, fh, b"x", &options)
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
        match operation {
            "open" => fs
                .open(
                    entry.ino,
                    &FuseOpenOptions {
                        access: FuseAccess::Read,
                        synchronization: None,
                        write_operation: None,
                        special: None,
                    },
                    &Default::default(),
                )
                .map(|_| ()),
            "opendir" => fs.opendir(entry.ino, &Default::default()).map(|_| ()),
            _ => fs
                .readdir(entry.ino, dh.unwrap(), 0, 10, &Default::default())
                .map(|page| assert!(page.entries.iter().any(|entry| entry.name == b"file"))),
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
fn failed_deferred_release_still_retires_other_queued_handles() {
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
        let first = fs.open(entry.ino, &options, &Default::default()).unwrap();
        let second = fs.open(entry.ino, &options, &Default::default()).unwrap();
        let released = Arc::new(AtomicUsize::new(0));
        let count = released.clone();
        let weak = Arc::downgrade(&fs);
        *core.callback.lock().unwrap() = Some(Arc::new(move |operation| {
            match operation {
                "read" => {
                    let fs = weak.upgrade().unwrap();
                    fs.release(entry.ino, first).unwrap();
                    fs.release(entry.ino, second).unwrap();
                    fs.forget(entry.ino, 1).unwrap();
                }
                "released" if count.fetch_add(1, Ordering::Relaxed) == 0 => {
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
            "unattempted backing handles must survive a cleanup failure"
        );
    }
}
