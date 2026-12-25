use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, stat_fuse_path, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

fn preserves_dates(fs: Arc<dyn FuseFileSystem>) {
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"hello\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = shell(fs.clone());
    assert_eq!(
        shell
            .exec("touch -a -d @1.123456789 /a; touch -m -d @2.987654321 /a")
            .unwrap()
            .exit_code,
        0
    );
    let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    for args in [
        "-bp a",
        "-b --preserve-date a",
        "--preserve-date -bi a",
        "-bp -P bytes=5 a",
    ] {
        let result = shell.exec(&format!("file {args}")).unwrap();
        // Recorded file/libmagic 5.45 output, without invoking host tools in CI.
        let expected = if args.contains("-bi") {
            "text/plain; charset=us-ascii\n"
        } else if args.contains("bytes=5") {
            "ASCII text, with no line terminators\n"
        } else {
            "ASCII text\n"
        };
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
        let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
        assert_eq!(after.atime_ns, before.atime_ns, "{args}");
        assert_eq!(after.mtime_ns, before.mtime_ns, "{args}");
    }
    assert_eq!(shell.exec("file -b a").unwrap().exit_code, 0);
    let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    assert_ne!(
        after.atime_ns, before.atime_ns,
        "ordinary reads must exercise atime updates"
    );
    assert_eq!(after.mtime_ns, before.mtime_ns);
}

#[test]
fn file_preserves_memory_dates() {
    preserves_dates(Arc::new(MemoryVfs::new().fuse()));
}

#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[test]
fn file_preserves_real_dates() {
    let root = std::env::current_dir()
        .unwrap()
        .join(format!(".file-preserve-date-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(root.clone());
    preserves_dates(Arc::new(
        safe_bash_rust::vfs::real::RealFuse::open(&root, &Default::default()).unwrap(),
    ));
}

use std::sync::atomic::{AtomicUsize, Ordering};

struct UnsupportedFs {
    inner: safe_bash_rust::MemoryFuse,
    reads: AtomicUsize,
    opens: AtomicUsize,
    releases: AtomicUsize,
    lookups: AtomicUsize,
    forgets: AtomicUsize,
}

macro_rules! delegate {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}

impl FuseFileSystem for UnsupportedFs {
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
            self.opens.fetch_add(1, Ordering::SeqCst);
            Ok(fh)
        })
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let entry = self.inner.lookup(parent, name, options)?;
        self.lookups.fetch_add(1, Ordering::SeqCst);
        Ok(entry)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.forgets.fetch_add(count as usize, Ordering::SeqCst);
        self.inner.forget(ino, count)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.inner.read(ino, fh, offset, size, options)
    }
    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.releases.fetch_add(1, Ordering::SeqCst);
        self.inner.release(ino, fh, options)
    }
    delegate! {
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn file_refuses_missing_noatime_before_reading_and_releases_handles() {
    let inner = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &inner,
        b"/a",
        b"hello\n",
        &Default::default(),
    ))
    .unwrap();
    let fs = Arc::new(UnsupportedFs {
        inner,
        reads: 0.into(),
        opens: 0.into(),
        releases: 0.into(),
        lookups: 0.into(),
        forgets: 0.into(),
    });
    let mut shell = shell(fs.clone());
    let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    let result = shell.exec("file -bp a").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("noatime"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.reads.load(Ordering::SeqCst), 0);
    assert_eq!(fs.opens.load(Ordering::SeqCst), 1);
    assert_eq!(fs.releases.load(Ordering::SeqCst), 1);
    let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    assert_eq!(
        (after.atime_ns, after.mtime_ns),
        (before.atime_ns, before.mtime_ns)
    );
    assert_eq!(
        fs.lookups.load(Ordering::SeqCst),
        fs.forgets.load(Ordering::SeqCst)
    );
}

#[test]
fn file_preserves_dates_through_mounted_overlay_handles() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    use safe_bash_rust::vfs::overlay::OverlayFuse;
    let overlay = OverlayFuse::new(
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(MemoryVfs::new().fuse()),
    )
    .unwrap();
    let mount = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: Arc::new(overlay),
        read_only: false,
    }])
    .unwrap();
    preserves_dates(Arc::new(mount));
}

#[test]
fn noatime_is_per_handle_and_rejects_released_handles() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"hello\n", &Default::default())).unwrap();
    let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    run_fuse_future(fs.setattr(
        entry.ino,
        &FuseAttributes {
            atime_ns: Some(1),
            mtime_ns: Some(2),
            ..Default::default()
        },
        None,
        &Default::default(),
    ))
    .unwrap();
    let open = FuseOpenOptions {
        access: FuseAccess::Read,
        special: None,
        synchronization: None,
        write_operation: None,
    };
    let preserved = run_fuse_future(fs.open(entry.ino, &open, &Default::default())).unwrap();
    let ordinary = run_fuse_future(fs.open(entry.ino, &open, &Default::default())).unwrap();
    fs.set_noatime(entry.ino, preserved, &Default::default())
        .unwrap();
    assert_eq!(
        fs.read(entry.ino, preserved, 0, 6, &Default::default())
            .unwrap(),
        b"hello\n"
    );
    let stat = fs.getattr(entry.ino, None, &Default::default()).unwrap();
    assert_eq!((stat.atime_ns, stat.mtime_ns), (Some(1), Some(2)));
    fs.read(entry.ino, ordinary, 0, 6, &Default::default())
        .unwrap();
    assert_ne!(
        fs.getattr(entry.ino, None, &Default::default())
            .unwrap()
            .atime_ns,
        Some(1)
    );
    fs.release(entry.ino, preserved, &Default::default())
        .unwrap();
    assert!(
        fs.set_noatime(entry.ino, preserved, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    fs.release(entry.ino, ordinary, &Default::default())
        .unwrap();
    fs.forget(entry.ino, 1).unwrap();
}

#[test]
fn file_preserve_date_keeps_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = shell(fs.clone());
    shell.exec("printf 'hello\\n' >a; touch -d @1 a").unwrap();
    let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error_message = match shell.exec("file -bp a") {
            Err(error) => error,
            Ok(result) => {
                assert_eq!(result.exit_code, 1);
                result.stderr
            }
        };
        assert!(error_message.contains(error), "{error_message}");
    }
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("file -bp a", ExecOptions::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    assert_eq!(
        (after.atime_ns, after.mtime_ns),
        (before.atime_ns, before.mtime_ns)
    );
    assert_eq!(shell.exec("file -bp a").unwrap().stdout, "ASCII text\n");
}

#[test]
fn file_preserves_followed_targets_and_listed_files() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = shell(fs.clone());
    assert_eq!(
        shell
            .exec("printf 'hello\\n' >a; ln -s a link; printf 'a\\n' >names; touch -d @1 a")
            .unwrap()
            .exit_code,
        0
    );
    let before = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
    for (command, expected) in [
        ("file -bpL link", "ASCII text\n"),
        ("file -bp link", "symbolic link to a\n"),
        ("file -bp -f names", "ASCII text\n"),
        ("printf 'hello\\n' | file -bp -", "ASCII text\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let after = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
        assert_eq!(
            (after.atime_ns, after.mtime_ns),
            (before.atime_ns, before.mtime_ns)
        );
    }
}
