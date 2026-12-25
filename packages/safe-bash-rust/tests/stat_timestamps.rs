use safe_bash_rust::vfs::fuse_runtime::stat_fuse_path;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn stat_displays_exact_inode_nanoseconds() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU stat results, including both sides of the epoch and a second boundary.
    for (epoch, ns, calendar) in [
        ("0.000000001", 1, "1970-01-01 00:00:00.000000001 +0000"),
        ("-0.000000001", -1, "1969-12-31 23:59:59.999999999 +0000"),
        (
            "1704164645.000000001",
            1_704_164_645_000_000_001,
            "2024-01-02 03:04:05.000000001 +0000",
        ),
        (
            "1704164645.123456789",
            1_704_164_645_123_456_789,
            "2024-01-02 03:04:05.123456789 +0000",
        ),
        (
            "1704164645.123456000",
            1_704_164_645_123_456_000,
            "2024-01-02 03:04:05.123456000 +0000",
        ),
        (
            "1704164645.123000000",
            1_704_164_645_123_000_000,
            "2024-01-02 03:04:05.123000000 +0000",
        ),
        (
            "1704164645.999999999",
            1_704_164_645_999_999_999,
            "2024-01-02 03:04:05.999999999 +0000",
        ),
        (
            "-1704164645.123456789",
            -1_704_164_645_123_456_789,
            "1915-12-31 20:55:54.876543211 +0000",
        ),
    ] {
        let result = shell.exec(&format!("touch -d @{epoch} /a")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let raw = stat_fuse_path(fs.as_ref(), b"/a", &Default::default()).unwrap();
        assert_eq!(raw.mtime_ns, Some(ns));
        assert_eq!(raw.atime_ns, Some(ns));
        let result = shell.exec("stat --printf='%.9Y|%y|%.9X|%x' /a").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            result.stdout,
            format!("{epoch}|{calendar}|{epoch}|{calendar}")
        );
    }
}

#[test]
fn stat_timestamp_precision_padding_and_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (epoch, format, expected) in [
        (
            "1704164645.123456789",
            "%Y|%.3Y|%.12Y|%.Y",
            "1704164645|1704164645.123|1704164645.123456789000|1704164645.123456789",
        ),
        (
            "1704164645.123456789",
            "%025.9Y|%+25.9Y|%-25.9Y",
            "000001704164645.123456789|    +1704164645.123456789|1704164645.123456789     ",
        ),
        (
            "-1704164645.123456789",
            "%Y|%.3Y|%.12Y",
            "-1704164646|-1704164645.123|-1704164645.123456789000",
        ),
        ("-0.000000001", "%Y|%.3Y|%.12Y", "-1|-1.000|-0.000000001000"),
        ("-1.000000001", "%Y|%.3Y|%.9Y", "-2|-2.000|-1.000000001"),
    ] {
        let result = shell
            .exec(&format!(
                "touch -d @{epoch} /a; stat --printf='{format}' /a"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected);
    }
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    for format in ["%65.9Y", "%.65Y", "%64.9Yx"] {
        let result = shell.exec(&format!("stat --printf='{format}' /a")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("EFBIG"), "{result:?}");
        assert_eq!(result.stdout, "");
    }
}

use safe_bash_rust::vfs::fuse::*;

// Only root metadata is needed to exercise provider-supplied ctime and birthtime.
struct TimestampFs(FuseStat);
macro_rules! unexpected {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret {
            let _ = ($($arg,)*);
            panic!("unexpected {}", stringify!($name));
        }
    )*};
}
impl FuseFileSystem for TimestampFs {
    fn root(&self) -> FuseInode {
        FuseInode { scope: 1, id: 1 }
    }
    fn getattr(
        &self,
        _: FuseInode,
        _: Option<FuseFileHandle>,
        _: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        Ok(self.0.clone())
    }
    fn access(&self, _: FuseInode, _: u32, _: &FuseAccessOptions<'_>) -> Result<(), String> {
        Ok(())
    }
    fn forget(&self, _: FuseInode, _: u64) -> Result<(), String> {
        Ok(())
    }
    fn open<'a>(
        &'a self,
        _: FuseInode,
        _: &'a FuseOpenOptions,
        _: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        panic!("unexpected open")
    }
    unexpected! {
        destroy() -> FuseFuture<'_, ()>;
        lookup(ino: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn stat_uses_exact_change_and_birth_times_and_preserves_unavailable_times() {
    let mut stat = stat_fuse_path(&MemoryVfs::new().fuse(), b"/", &Default::default()).unwrap();
    stat.ctime_ns = Some(1_704_164_645_123_456_789);
    stat.birthtime_ns = Some(-1_704_164_645_123_456_789);
    stat.metadata.ctime_ms = Some(1_704_164_645_123.456_8);
    stat.metadata.birthtime_ms = Some(-1_704_164_645_123.456_8);
    let mut fs = TimestampFs(stat);
    let run = |fs: &TimestampFs, format: &str| {
        safe_bash_rust::commands::fs::try_run_fs_command(
            "stat",
            &["--printf".into(), format.into(), "/".into()],
            "",
            "/",
            &Default::default(),
            fs,
        )
        .unwrap()
    };
    let result = run(&fs, "%.9Z|%z|%.9W|%w");
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "1704164645.123456789|2024-01-02 03:04:05.123456789 +0000|-1704164645.123456789|1915-12-31 20:55:54.876543211 +0000"
    );
    fs.0.ctime_ns = None;
    fs.0.birthtime_ns = None;
    fs.0.metadata.ctime_ms = None;
    fs.0.metadata.birthtime_ms = None;
    assert_eq!(run(&fs, "%w").stdout, "-");
    for format in ["%z", "%Z", "%W"] {
        let result = run(&fs, format);
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("ENOTSUP"), "{result:?}");
    }
}
