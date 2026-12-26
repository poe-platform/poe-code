use crate::vfs::fuse::*;
use crate::{
    BackendMode, CancellationToken, MemoryFuse, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};

struct CountingFs {
    inner: MemoryFuse,
    enumerations: AtomicUsize,
    item_lookups: AtomicUsize,
    opened: AtomicUsize,
    released: AtomicUsize,
    cancel_read: Mutex<Option<CancellationToken>>,
    failure: Mutex<Option<(&'static str, &'static str)>>,
}

macro_rules! forward {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
    )*};
}

impl FuseFileSystem for CountingFs {
    forward! {
        root() -> FuseInode;
        destroy() -> FuseFuture<'_, ()>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn lookup(
        &self,
        ino: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        if name.starts_with(b"item-") {
            self.item_lookups.fetch_add(1, Ordering::Relaxed);
            if let Some(("lookup", code)) = *self.failure.lock().unwrap() {
                return Err(format!("{code}: injected df lookup failure"));
            }
        }
        self.inner.lookup(ino, name, options)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        let handle = self.inner.opendir(ino, options)?;
        self.opened.fetch_add(1, Ordering::Relaxed);
        Ok(handle)
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        maximum: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        self.enumerations.fetch_add(1, Ordering::Relaxed);
        if let Some(("readdir", code)) = *self.failure.lock().unwrap() {
            return Err(format!("{code}: injected df readdir failure"));
        }
        let result = self.inner.readdir(ino, dh, offset, maximum, options);
        if let Some(token) = self.cancel_read.lock().unwrap().take() {
            token.cancel();
        }
        result
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(ino, dh)?;
        self.released.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
}

fn fixture() -> (Arc<CountingFs>, Shell) {
    let storage = MemoryVfs::new();
    storage.set_devices(crate::vfs::memory::Devices::None);
    let options = ShellOptions {
        cwd: Some("/".into()),
        mode: BackendMode::NativeOnly,
        env: [("LC_ALL".into(), "C".into())].into(),
    };
    let mut setup = Shell::new(Arc::new(storage.fuse()), options.clone());
    let result = setup.exec("mkdir /workspace /tmp /proc; printf x > /workspace/item-0; printf x > /workspace/item-1; printf x > /workspace/item-2").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let fs = Arc::new(CountingFs {
        inner: storage.fuse(),
        enumerations: 0.into(),
        item_lookups: 0.into(),
        opened: 0.into(),
        released: 0.into(),
        cancel_read: Mutex::new(None),
        failure: Mutex::new(None),
    });
    let shell = Shell::new(fs.clone(), options);
    (fs, shell)
}

#[test]
fn static_columns_skip_usage_and_all_profiles_preserve_output() {
    let (fs, mut shell) = fixture();
    // Complete pre-change outputs shared with the Rust/WASM route.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/df-output.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let command = case["command"].as_str().unwrap();
        fs.enumerations.store(0, Ordering::Relaxed);
        fs.item_lookups.store(0, Ordering::Relaxed);
        let result = shell.exec(command).unwrap();
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{command}");
        assert_eq!(result.stderr, case["stderr"].as_str().unwrap(), "{command}");
        assert_eq!(
            result.exit_code as i64,
            case["exitCode"].as_i64().unwrap(),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            fs.opened.load(Ordering::Relaxed),
            fs.released.load(Ordering::Relaxed),
            "{command}"
        );
        if case["usage"].as_bool().unwrap() {
            assert!(fs.enumerations.load(Ordering::Relaxed) > 0, "{command}");
            assert!(fs.item_lookups.load(Ordering::Relaxed) >= 3, "{command}");
        } else {
            assert_eq!(fs.enumerations.load(Ordering::Relaxed), 0, "{command}");
            if !command.contains("item-") {
                assert_eq!(fs.item_lookups.load(Ordering::Relaxed), 0, "{command}");
            }
        }
    }
}

#[test]
fn cancellation_and_owning_limits_still_apply_and_close_directories() {
    let (fs, mut shell) = fixture();
    let cancelled = CancellationToken::default();
    cancelled.cancel();
    assert!(
        shell
            .exec_cancellable("df --output=source /", Default::default(), cancelled)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(fs.enumerations.load(Ordering::Relaxed), 0);

    let token = CancellationToken::default();
    *fs.cancel_read.lock().unwrap() = Some(token.clone());
    assert!(
        shell
            .exec_cancellable("df --output=used /", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    assert!(fs.opened.load(Ordering::Relaxed) > 0);
    assert_eq!(
        fs.opened.load(Ordering::Relaxed),
        fs.released.load(Ordering::Relaxed)
    );

    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    assert_eq!(
        shell.exec("df --output=source /").unwrap().stdout,
        "Filesystem\nsandbox-vfs\n"
    );
    for command in ["df --output=used /", "df --output=source /workspace/item-0"] {
        assert!(
            shell
                .exec(command)
                .unwrap_err()
                .contains("maxFileSystemOperations")
        );
        assert_eq!(
            fs.opened.load(Ordering::Relaxed),
            fs.released.load(Ordering::Relaxed)
        );
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("df --output=source /")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    assert_eq!(
        shell.exec("df -B1 --output=used /").unwrap().stdout,
        " Used\n 8195\n"
    );
    assert_eq!(
        fs.opened.load(Ordering::Relaxed),
        fs.released.load(Ordering::Relaxed)
    );
}

#[test]
fn usage_failures_stop_traversal_without_partial_output() {
    for operation in ["readdir", "lookup"] {
        for code in ["EFBIG", "EIO", "ECANCELED", "ENOENT"] {
            let (fs, mut shell) = fixture();
            *fs.failure.lock().unwrap() = Some((operation, code));
            let result = shell.exec("df --output=used /").unwrap();
            assert_eq!(result.exit_code, 1, "{operation} {code}");
            assert_eq!(result.stdout, "", "{operation} {code}");
            assert_eq!(
                result.stderr,
                format!("df: {code}: injected df {operation} failure\n")
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                fs.enumerations.load(Ordering::Relaxed),
                if operation == "readdir" { 1 } else { 2 }
            );
            assert_eq!(
                fs.item_lookups.load(Ordering::Relaxed),
                usize::from(operation == "lookup")
            );
            assert_eq!(
                fs.opened.load(Ordering::Relaxed),
                fs.released.load(Ordering::Relaxed)
            );
        }
    }
}

#[test]
fn missing_synthetic_tmp_retains_its_empty_mount_counters() {
    let (fs, mut shell) = fixture();
    crate::vfs::fuse_runtime::run_fuse_future(crate::vfs::fuse_runtime::rmdir_fuse_path(
        &fs.inner,
        b"/tmp",
        None,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("df -B1 --output=used,iused").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, " Used IUsed\n 8195     5\n 4096     1\n");
    assert_eq!(
        fs.opened.load(Ordering::Relaxed),
        fs.released.load(Ordering::Relaxed)
    );
}

#[test]
fn existing_tmp_mount_does_not_hide_enumeration_errors() {
    for code in ["EFBIG", "EIO", "ECANCELED", "ENOENT"] {
        let (fs, _) = fixture();
        *fs.failure.lock().unwrap() = Some(("readdir", code));
        let result = super::compute_df_vfs_usage(
            "/tmp",
            &["/", "/tmp", "/proc"],
            fs.as_ref(),
            &super::ExecutionBudget::default(),
        );
        assert_eq!(result, Err(format!("{code}: injected df readdir failure")));
        assert_eq!(fs.enumerations.load(Ordering::Relaxed), 1);
        assert_eq!(
            fs.opened.load(Ordering::Relaxed),
            fs.released.load(Ordering::Relaxed)
        );
    }
}

#[test]
fn usage_directory_memory_limit_is_reported_and_closes_handles() {
    let (fs, _) = fixture();
    let budget = super::ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 1,
            ..Default::default()
        },
        None,
    );
    let result = super::cmd_df(
        &["--output=used".into(), "/".into()],
        "/",
        &Default::default(),
        fs.as_ref(),
        &budget,
    );
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "df: EFBIG: directory limit exceeded\n");
    assert_eq!(fs.enumerations.load(Ordering::Relaxed), 1);
    assert_eq!(
        fs.opened.load(Ordering::Relaxed),
        fs.released.load(Ordering::Relaxed)
    );
}
