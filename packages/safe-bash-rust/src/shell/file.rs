use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::OpenedFuseFile;
use std::cell::Cell;
use std::sync::Arc;

/// One open file description shared by duplicated descriptors and forked pipelines.
pub struct ShellFile {
    pub(crate) fs: Arc<dyn FuseFileSystem>,
    pub(crate) ino: FuseInode,
    pub(crate) fh: FuseFileHandle,
    pub(crate) info: FuseFileInfo,
    pub(crate) regular: bool,
    closed: Cell<bool>,
    failed: Cell<bool>,
}

impl ShellFile {
    pub(crate) fn acquire(
        fs: &Arc<dyn FuseFileSystem>,
        mut opened: OpenedFuseFile<'_>,
        options: &FuseOptions<'_>,
    ) -> Result<Self, String> {
        let metadata = &opened.path.entry.stat.metadata;
        let regular = metadata.kind == crate::vfs::VfsEntryKind::File
            && metadata.mode & 0o170000 == 0o100000;
        let info = match fs.file_info(opened.path.entry.ino, opened.fh, options).and_then(|info| options.check().map(|()| info)) {
            Ok(info) => info,
            Err(error) => return crate::vfs::fuse_runtime::combine_cleanup(Err(error), opened.release(&FuseReleaseOptions { discard: true })),
        };
        let (ino, fh) = opened.into_handle()?;
        Ok(Self {
            fs: fs.clone(),
            ino,
            fh,
            info,
            regular,
            closed: Cell::new(false),
            failed: Cell::new(false),
        })
    }

    pub(crate) fn write(
        &self,
        bytes: &[u8],
        mut offset: Option<&mut u64>,
        options: &FuseMutationOptions<'_>,
    ) -> Result<(), String> {
        let result = (|| {
            let mut remaining = bytes;
            while !remaining.is_empty() {
                options.operation.check()?;
                let count = if let Some(position) = offset.as_deref() {
                    self.fs
                        .write(self.ino, self.fh, *position, remaining, options)?
                } else {
                    self.fs.append(self.ino, self.fh, remaining, options)?.count
                };
                if count == 0 || count > remaining.len() {
                    return Err("EIO: invalid descriptor write count".into());
                }
                if let Some(position) = offset.as_deref_mut() {
                    *position = position
                        .checked_add(count as u64)
                        .ok_or("EFBIG: output offset overflow")?;
                }
                remaining = &remaining[count..];
            }
            Ok(())
        })();
        if result.is_err() {
            self.failed.set(true);
        }
        result
    }

    pub(crate) fn close_reader(self) -> Result<(), String> {
        self.closed.set(true);
        self.fs.release(self.ino, self.fh, &Default::default())
    }

    pub(crate) fn finish(&self, options: &FuseOptions<'_>, discard: bool) -> Result<(), String> {
        if self.closed.replace(true) {
            return Ok(());
        }
        let discard = discard || self.failed.get();
        let result = if discard {
            Ok(())
        } else {
            self.fs.flush(self.ino, self.fh, options)
        };
        let release = self.fs.release(
            self.ino,
            self.fh,
            &FuseReleaseOptions {
                discard: discard || result.is_err(),
            },
        );
        match (result, release) {
            (Ok(()), release) => release,
            (Err(error), Ok(())) => Err(error),
            (Err(error), Err(release)) => {
                Err(format!("{error}; descriptor release failed: {release}"))
            }
        }
    }
}

impl Drop for ShellFile {
    fn drop(&mut self) {
        if !self.closed.get() {
            let _ = self
                .fs
                .release(self.ino, self.fh, &FuseReleaseOptions { discard: true });
        }
    }
}

impl std::fmt::Debug for ShellFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ShellFile")
            .field("ino", &self.ino)
            .field("fh", &self.fh)
            .finish()
    }
}

impl PartialEq for ShellFile {
    fn eq(&self, other: &Self) -> bool {
        std::ptr::eq(self, other)
    }
}

impl Eq for ShellFile {}
