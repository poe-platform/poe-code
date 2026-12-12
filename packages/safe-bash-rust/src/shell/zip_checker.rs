use crate::vfs::fuse::*;
use crate::vfs::mount::{FuseLeafMount, FuseMount, MountFuse};
use crate::vfs::{FileStat, VfsEntryKind};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub(crate) const ZIP_CHECKER_FD: u32 = 2147483647;

/// A dedicated ZIP checker reader. The archive owns the anonymous stage and
/// remains suspended until the checker and its leases have drained.
pub(crate) struct ZipCheckerDescriptor {
    fs: Arc<dyn FuseFileSystem>,
    ino: FuseInode,
    fh: FuseFileHandle,
    revision: FuseRevision,
    root: FuseInode,
    handles: Mutex<HashSet<u64>>,
    next_handle: AtomicU64,
    closed: AtomicBool,
    position: AtomicU64,
}

impl ZipCheckerDescriptor {
    pub(crate) fn mount(
        fs: &Arc<dyn FuseFileSystem>,
        ino: FuseInode,
        fh: FuseFileHandle,
        revision: &FuseRevision,
    ) -> Result<(Arc<dyn FuseFileSystem>, Arc<Self>), String> {
        let descriptor = Arc::new(Self {
            fs: fs.clone(),
            ino,
            fh,
            revision: revision.clone(),
            root: FuseInode {
                scope: next_fuse_scope(),
                id: 0,
            },
            handles: Mutex::default(),
            next_handle: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            position: AtomicU64::new(0),
        });
        descriptor.stat(&Default::default())?;
        let mounted = MountFuse::with_leaves(
            vec![FuseMount {
                path: "/".into(),
                core: fs.clone(),
                read_only: false,
            }],
            vec![FuseLeafMount {
                mount: FuseMount {
                    path: format!("/dev/fd/{ZIP_CHECKER_FD}"),
                    core: descriptor.clone(),
                    read_only: true,
                },
                parent: descriptor.root,
                name: ZIP_CHECKER_FD.to_string().into_bytes(),
            }],
        )?;
        Ok((Arc::new(mounted), descriptor))
    }

    #[cfg(any(test, feature = "shell-wasm"))]
    pub(crate) fn position(&self) -> u64 {
        self.position.load(Ordering::Acquire)
    }

    #[cfg(any(test, feature = "shell-wasm"))]
    pub(crate) fn set_position(&self, position: u64) {
        self.position.store(position, Ordering::Release);
    }

    fn check(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<(), String> {
        options.check()?;
        if self.closed.load(Ordering::Acquire) || ino != self.root && ino != self.ino {
            return Err("EBADF: ZIP checker descriptor retired".into());
        }
        Ok(())
    }

    fn handle(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        self.check(ino, options)?;
        if ino != self.ino
            || fh.scope != self.root.scope
            || !self.handles.lock().unwrap().contains(&fh.id)
        {
            return Err("EBADF: invalid ZIP checker handle".into());
        }
        Ok(())
    }

    fn stat(&self, options: &FuseOptions<'_>) -> Result<FuseStat, String> {
        self.check(self.ino, options)?;
        self.fs.getattr(
            self.ino,
            Some(self.fh),
            &FuseGetattrOptions {
                operation: options.clone(),
                expected: Some(self.revision.clone()),
            },
        )
    }

    fn directory_stat(&self) -> FuseStat {
        FuseStat::new(
            self.root.scope,
            FileStat {
                kind: VfsEntryKind::Directory,
                mode: 0o40555,
                size: 0,
                atime_ms: 0.,
                mtime_ms: 0.,
                ctime_ms: Some(0.),
                birthtime_ms: None,
                revision: None,
                nlink: Some(2),
                uid: Some(0),
                gid: Some(0),
                io_block_size: None,
                preferred_io_block_size: None,
                filesystem_type: None,
                allocated_bytes: None,
                identity: None,
            },
        )
    }
}

impl FuseFileSystem for ZipCheckerDescriptor {
    fn root(&self) -> FuseInode {
        self.root
    }

    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.closed.store(true, Ordering::Release);
        self.handles.lock().unwrap().clear();
        Box::pin(async { Ok(()) })
    }

    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        self.check(parent, options)?;
        if parent != self.root {
            return Err("ENOTDIR: ZIP checker file".into());
        }
        if name != ZIP_CHECKER_FD.to_string().as_bytes() {
            return Err("ENOENT: unknown ZIP checker descriptor".into());
        }
        Ok(FuseEntry {
            ino: self.ino,
            stat: self.stat(options)?,
            boundary: None,
        })
    }

    fn forget(&self, ino: FuseInode, _count: u64) -> Result<(), String> {
        // These lookup references borrow the archive's retained stage.
        if ino != self.root && ino != self.ino {
            return Err("EBADF: invalid ZIP checker inode".into());
        }
        Ok(())
    }

    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.check(ino, &options.operation)?;
        if mask & 2 != 0 || ino == self.ino && mask & 1 != 0 {
            return Err("EACCES: read-only ZIP checker descriptor".into());
        }
        if options.synchronization.is_some()
            || options.write_operation.is_some()
            || options.append_bytes.is_some()
        {
            return Err("ENOTSUP: ZIP checker write admission".into());
        }
        if ino == self.ino {
            self.stat(&options.operation)?;
        }
        Ok(())
    }

    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        self.check(ino, &options.operation)?;
        if let Some(fh) = fh {
            self.handle(ino, fh, &options.operation)?;
        }
        if ino == self.root {
            if options.expected.is_some() {
                return Err("ESTALE: ZIP checker directory revision unavailable".into());
            }
            return Ok(self.directory_stat());
        }
        let stat = self.stat(&options.operation)?;
        if let Some(expected) = &options.expected {
            return self.fs.getattr(
                self.ino,
                Some(self.fh),
                &FuseGetattrOptions {
                    operation: options.operation.clone(),
                    expected: Some(expected.clone()),
                },
            );
        }
        Ok(stat)
    }

    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            self.check(ino, &options.operation)?;
            if ino != self.ino {
                return Err("EISDIR: ZIP checker directory".into());
            }
            if open.access != FuseAccess::Read {
                return Err("EACCES: read-only ZIP checker descriptor".into());
            }
            if open.synchronization.is_some()
                || open.write_operation.is_some()
                || open.special.is_some()
            {
                return Err("ENOTSUP: ZIP checker open capability".into());
            }
            self.stat(&options.operation)?;
            #[allow(deprecated, reason = "try_update requires Rust 1.95; MSRV is 1.88")]
            let id = self
                .next_handle
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
                .map_err(|_| "ENOSPC: ZIP checker handle capacity".to_string())?;
            self.handles.lock().unwrap().insert(id);
            Ok(FuseFileHandle {
                scope: self.root.scope,
                id,
            })
        })
    }

    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        self.handle(ino, fh, options)?;
        self.stat(options)?;
        self.fs.file_info(self.ino, self.fh, options)
    }

    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        self.handle(ino, fh, options)?;
        self.stat(options)?;
        let end = self.fs.seek_end(self.ino, self.fh, options)?;
        self.stat(options)?;
        Ok(end)
    }

    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        self.handle(ino, fh, options)?;
        self.stat(options)?;
        self.fs.probe_read(self.ino, self.fh, options)
    }

    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.handle(ino, fh, options)?;
        self.stat(options)?;
        let bytes = self.fs.read(self.ino, self.fh, offset, size, options)?;
        if bytes.len() > size {
            return Err("EIO: ZIP checker returned too many bytes".into());
        }
        let position = offset
            .checked_add(bytes.len() as u64)
            .ok_or("EFBIG: ZIP checker offset overflow")?;
        self.stat(options)?;
        self.position.store(position, Ordering::Release);
        Ok(bytes)
    }

    fn write(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        _offset: u64,
        _bytes: &[u8],
        _options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        Err("EBADF: read-only ZIP checker descriptor".into())
    }

    fn append(
        &self,
        _ino: FuseInode,
        _fh: FuseFileHandle,
        _bytes: &[u8],
        _options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        Err("EBADF: read-only ZIP checker descriptor".into())
    }

    fn flush(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        self.handle(ino, fh, options)
    }

    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        _options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        if ino != self.ino
            || fh.scope != self.root.scope
            || !self.handles.lock().unwrap().remove(&fh.id)
        {
            return Err("EBADF: invalid ZIP checker handle".into());
        }
        Ok(())
    }

    fn readlink(&self, _ino: FuseInode, _options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        Err("EINVAL: ZIP checker is not a symlink".into())
    }

    fn opendir(
        &self,
        _ino: FuseInode,
        _options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        Err("ENOTSUP: ZIP checker directory enumeration unavailable".into())
    }

    fn readdir(
        &self,
        _ino: FuseInode,
        _dh: FuseDirectoryHandle,
        _offset: u64,
        _max_entries: usize,
        _options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        Err("ENOTSUP: ZIP checker directory enumeration unavailable".into())
    }

    fn releasedir(&self, _ino: FuseInode, _dh: FuseDirectoryHandle) -> Result<(), String> {
        Err("EBADF: ZIP checker directory handle unavailable".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::fuse_runtime::{open_fuse_file, run_fuse_future};

    #[test]
    fn zip_checker_native_unzip_reads_the_anonymous_descriptor() {
        let storage = crate::MemoryVfs::new();
        crate::shell::fixtures::seed_file(&storage, "/input", b"abc").unwrap();
        let mut shell = crate::Shell::new(
            Arc::new(storage.fuse()),
            crate::ShellOptions {
                cwd: Some("/".into()),
                ..Default::default()
            },
        );
        let result = shell
            .exec("zip -q -T /out.zip /input && unzip -p /out.zip input")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "abc");
    }

    #[test]
    fn zip_checker_scope_is_read_only_and_preserves_anonymous_owner() {
        let storage = crate::MemoryVfs::new();
        let fs: Arc<dyn FuseFileSystem> = Arc::new(storage.fuse());
        let stage =
            run_fuse_future(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
        assert_eq!(
            fs.write(stage.entry.ino, stage.fh, 0, b"abc", &Default::default())
                .unwrap(),
            3
        );
        let revision = fs
            .getattr(stage.entry.ino, Some(stage.fh), &Default::default())
            .unwrap()
            .revision
            .unwrap();
        let (view, descriptor) =
            ZipCheckerDescriptor::mount(&fs, stage.entry.ino, stage.fh, &revision).unwrap();
        let open = FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let mut first = run_fuse_future(open_fuse_file(
            view.as_ref(),
            b"/dev/fd/2147483647",
            &open,
            &Default::default(),
        ))
        .unwrap();
        let mut second = run_fuse_future(open_fuse_file(
            view.as_ref(),
            b"/dev/fd/2147483647",
            &open,
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            view.read(first.path.entry.ino, first.fh, 0, 1, &Default::default())
                .unwrap(),
            b"a"
        );
        assert_eq!(descriptor.position(), 1);
        assert_eq!(
            view.read(second.path.entry.ino, second.fh, 1, 1, &Default::default())
                .unwrap(),
            b"b"
        );
        assert_eq!(descriptor.position(), 2);
        // Callback handoff is restricted to this dedicated reader.
        descriptor.set_position(0);
        assert_eq!(descriptor.position(), 0);
        assert!(
            view.write(first.path.entry.ino, first.fh, 0, b"x", &Default::default())
                .is_err()
        );
        first.release(&Default::default()).unwrap();
        second.release(&Default::default()).unwrap();
        run_fuse_future(view.destroy()).unwrap();
        // Retiring the checker must not close the archive's stage or its filesystem.
        assert_eq!(
            fs.read(stage.entry.ino, stage.fh, 0, 3, &Default::default())
                .unwrap(),
            b"abc"
        );
        fs.release(stage.entry.ino, stage.fh, &Default::default())
            .unwrap();
        fs.forget(stage.entry.ino, 1).unwrap();
        fs.getattr(fs.root(), None, &Default::default()).unwrap();
    }

    #[test]
    fn zip_checker_rechecks_the_sealed_revision_before_reading() {
        let storage = crate::MemoryVfs::new();
        let fs: Arc<dyn FuseFileSystem> = Arc::new(storage.fuse());
        let stage =
            run_fuse_future(fs.create_anonymous(fs.root(), 0o600, &Default::default())).unwrap();
        fs.write(stage.entry.ino, stage.fh, 0, b"abc", &Default::default())
            .unwrap();
        let revision = fs
            .getattr(stage.entry.ino, Some(stage.fh), &Default::default())
            .unwrap()
            .revision
            .unwrap();
        let (view, descriptor) =
            ZipCheckerDescriptor::mount(&fs, stage.entry.ino, stage.fh, &revision).unwrap();
        let open = FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let mut reader = run_fuse_future(open_fuse_file(
            view.as_ref(),
            b"/dev/fd/2147483647",
            &open,
            &Default::default(),
        ))
        .unwrap();
        fs.write(stage.entry.ino, stage.fh, 0, b"x", &Default::default())
            .unwrap();
        let error = view
            .read(reader.path.entry.ino, reader.fh, 0, 3, &Default::default())
            .unwrap_err();
        assert_eq!(error, "EAGAIN: retained revision changed");
        assert_eq!(descriptor.position(), 0);
        assert_eq!(
            fs.read(stage.entry.ino, stage.fh, 0, 3, &Default::default())
                .unwrap(),
            b"xbc"
        );
        reader.release(&Default::default()).unwrap();
        run_fuse_future(view.destroy()).unwrap();
        fs.release(stage.entry.ino, stage.fh, &Default::default())
            .unwrap();
        fs.forget(stage.entry.ino, 1).unwrap();
    }
}
