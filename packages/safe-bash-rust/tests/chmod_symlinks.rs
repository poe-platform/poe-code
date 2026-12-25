use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryFuse, MemoryVfs, Shell, ShellOptions, VfsEntryKind};
use std::sync::Arc;

#[test]
fn chmod_selects_the_link_or_its_referent() {
    for (option, target_mode, link_mode) in [
        ("", 0o600, 0o777),
        ("-h", 0o644, 0o600),
        ("--no-dereference", 0o644, 0o600),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf KEEP >target; chmod 644 target; ln -s target link; ln -s absent dangling; touch plain").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let result = shell
            .exec(&format!("chmod {option} 600 link plain"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{option}"
        );
        assert!(!result.used_typescript_bridge);
        for (path, mode) in [
            (b"/target".as_slice(), target_mode),
            (b"/link", link_mode),
            (b"/plain", 0o600),
        ] {
            assert_eq!(
                stat_fuse_path(
                    fs.as_ref(),
                    path,
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .unwrap()
                .metadata
                .mode
                    & 0o7777,
                mode,
                "{option}: {path:?}"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default())).unwrap(),
            b"KEEP"
        );
        let result = shell.exec(&format!("chmod {option} 600 dangling")).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(option.is_empty()),
            "{option}: {result:?}"
        );
        assert!(stat_fuse_path(fs.as_ref(), b"/absent", &Default::default()).is_err());
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn recursive_no_dereference_preserves_directory_modes_while_honoring_traversal() {
    for (flags, top, nested) in [
        ("-Rh", true, false),
        ("-RLh", true, true),
        ("-RPh", false, false),
        ("-RhL", true, true),
        ("-RhP", false, false),
    ] {
        for operand in ["link", "tree"] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let setup = shell.exec("mkdir tree outside; touch outside/file tree/plain; chmod 755 tree outside; chmod 644 outside/file tree/plain; ln -s outside link; ln -s ../outside tree/nested; ln -s absent tree/dangling").unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let result = shell.exec(&format!("chmod {flags} 700 {operand}")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{flags} {operand}"
            );
            assert!(!result.used_typescript_bridge);
            for (path, changed, original) in [
                ("/outside", false, 0o755),
                (
                    "/outside/file",
                    if operand == "link" { top } else { nested },
                    0o644,
                ),
                ("/link", operand == "link", 0o777),
                ("/tree", operand == "tree", 0o755),
                ("/tree/plain", operand == "tree", 0o644),
                ("/tree/nested", operand == "tree", 0o777),
                ("/tree/dangling", operand == "tree", 0o777),
            ] {
                assert_eq!(
                    stat_fuse_path(
                        fs.as_ref(),
                        path.as_bytes(),
                        &ResolveFusePathOptions {
                            follow_final: false,
                            ..Default::default()
                        }
                    )
                    .unwrap()
                    .metadata
                    .mode
                        & 0o7777,
                    if changed { 0o700 } else { original },
                    "{flags} {operand}: {path}"
                );
            }
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

// Model a backend such as Linux that refuses symlink mode mutations, plus
// a permission failure that chmod must not swallow as unsupported metadata.
struct LinkModeError {
    inner: MemoryFuse,
    error: &'static str,
}

impl FuseFileSystem for LinkModeError {
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        self.inner.file_info(ino, fh, options)
    }
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        self.inner.seek_end(ino, fh, options)
    }
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        self.inner.probe_read(ino, fh, options)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.inner.read(ino, fh, offset, size, options)
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        self.inner.write(ino, fh, offset, bytes, options)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        self.inner.append(ino, fh, bytes, options)
    }
    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.inner.release(ino, fh, options)
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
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
        self.inner.readdir(ino, dh, offset, max_entries, options)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(ino, dh)
    }
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        self.inner.lookup(parent, name, options)
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.inner.forget(ino, count)
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.inner.access(ino, mask, options)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        self.inner.getattr(ino, fh, options)
    }
    fn setattr<'a>(
        &'a self,
        ino: FuseInode,
        changes: &'a FuseAttributes,
        fh: Option<FuseFileHandle>,
        options: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move {
            if self
                .inner
                .getattr(ino, None, &Default::default())?
                .metadata
                .kind
                == VfsEntryKind::Symlink
            {
                return Err(self.error.into());
            }
            self.inner.setattr(ino, changes, fh, options).await
        })
    }
}

#[test]
fn unsupported_link_modes_succeed_but_other_errors_fail_without_changing_the_target() {
    for (error, status) in [
        ("ENOTSUP: symlink modes unavailable", 0),
        ("EACCES: permission denied", 1),
    ] {
        let fs = Arc::new(LinkModeError {
            inner: MemoryVfs::new().fuse(),
            error,
        });
        for path in [b"/target".as_slice(), b"/plain"] {
            run_fuse_future(write_fuse_file(
                &fs.inner,
                path,
                b"KEEP",
                &OpenFuseOutputOptions {
                    mode: Some(0o644),
                    ..Default::default()
                },
            ))
            .unwrap();
        }
        run_fuse_future(symlink_fuse_path(
            &fs.inner,
            b"target",
            b"/link",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.use_provided_devices();
        let result = shell.exec("chmod -hv 600 link plain").unwrap();
        assert_eq!(result.exit_code, status, "{result:?}");
        assert!(!result.used_typescript_bridge);
        if status == 0 {
            assert_eq!(result.stderr, "");
            assert!(
                result
                    .stdout
                    .starts_with("neither symbolic link 'link' nor referent has been changed\n")
            );
        } else {
            assert!(result.stderr.contains(error));
        }
        for (path, mode) in [
            (b"/target".as_slice(), 0o644),
            (b"/link", 0o777),
            (b"/plain", 0o600),
        ] {
            assert_eq!(
                stat_fuse_path(
                    &fs.inner,
                    path,
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .unwrap()
                .metadata
                .mode
                    & 0o7777,
                mode
            );
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
