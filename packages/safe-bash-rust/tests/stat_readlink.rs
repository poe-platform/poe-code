use safe_bash_rust::vfs::MemoryFuse;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, symlink_fuse_path, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

struct ReadlinkFs {
    inner: MemoryFuse,
    error: Option<&'static str>,
    reads: AtomicUsize,
}

macro_rules! forward {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
        fn $name(&self, $($arg: $ty),*) -> $ret {
            self.inner.$name($($arg),*)
        }
    )*};
}

impl FuseFileSystem for ReadlinkFs {
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }

    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.reads.fetch_add(1, Ordering::Relaxed);
        if let Some(error) = self.error {
            return Err(format!("{error}: stat-link-{error}"));
        }
        self.inner.readlink(ino, options)
    }

    forward! {
        root() -> FuseInode;
        destroy() -> FuseFuture<'_, ()>;
        lookup(ino: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
        forget(ino: FuseInode, count: u64) -> Result<(), String>;
        access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
        getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
        file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
        seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
        probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
        read(ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
        write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
        append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
        release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
        opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
        readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
        releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
    }
}

#[test]
fn stat_preserves_symlink_read_errors_and_operand_handling() {
    for error in [None, Some("EIO"), Some("EFBIG")] {
        let inner = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &inner,
            b"/target",
            b"ABC",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &inner,
            b"target",
            b"/link",
            &Default::default(),
        ))
        .unwrap();
        let fs = Arc::new(ReadlinkFs {
            inner,
            error,
            reads: AtomicUsize::new(0),
        });
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (command, stdout) in [
            ("stat -c '%n' link", "link\n"),
            ("stat -c '%N' target", "'target'\n"),
            ("stat -f '%Y' target", "\n"),
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, stdout);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(fs.reads.load(Ordering::Relaxed), 0);
        for (command, stdout) in [
            ("stat -c '%N' link", "'link' -> 'target'\n"),
            ("stat -f '%Y' link", "target\n"),
            ("stat -L -c '%N' link", "'link'\n"),
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, i32::from(error.is_some()), "{result:?}");
            assert_eq!(result.stdout, if error.is_some() { "" } else { stdout });
            if let Some(error) = error {
                assert!(
                    result
                        .stderr
                        .starts_with(&format!("stat: {error}: stat-link-{error}")),
                    "{result:?}"
                );
                let syscall = if command.starts_with("stat -L") {
                    "stat"
                } else {
                    "readlink"
                };
                assert!(
                    result.stderr.contains(&format!("{syscall} '/link'")),
                    "{result:?}"
                );
            } else {
                assert_eq!(result.stderr, "");
            }
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(fs.reads.load(Ordering::Relaxed), 3);
        let result = shell.exec("stat -c '%N' target link target").unwrap();
        assert_eq!(result.exit_code, i32::from(error.is_some()), "{result:?}");
        assert_eq!(
            result.stdout,
            match error {
                Some("EFBIG") => "'target'\n",
                Some(_) => "'target'\n'target'\n",
                None => "'target'\n'link' -> 'target'\n'target'\n",
            }
        );
        if let Some(error) = error {
            assert_eq!(
                result.stderr,
                format!("stat: {error}: stat-link-{error}, readlink '/link'\n")
            );
        } else {
            assert_eq!(result.stderr, "");
        }
        assert!(!result.used_typescript_bridge);
    }
}
