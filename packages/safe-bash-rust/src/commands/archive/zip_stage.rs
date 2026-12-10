use super::*;

// An anonymous staging file owns its descriptor and lookup until the batch has
// consumed it. Closing a source is part of publication, so close failures abort
// the batch instead of being discarded after it commits.
pub(super) struct Stage<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    file: Option<FuseCreatedEntry>,
    position: u64,
    size: u64,
    revision: Option<FuseRevision>,
}

impl<'a> Stage<'a> {
    pub(super) fn create(
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
        parent: FuseInode,
        bytes: &[u8],
    ) -> Result<Self, String> {
        budget.tick_fs_op()?;
        let operation = FuseOptions {
            cancel: Some(&budget.cancel_token),
            ..Default::default()
        };
        let file = run_fuse_future(fs.create_anonymous(parent, 0o600, &operation))?;
        let stage = Self {
            fs,
            budget,
            file: Some(file),
            position: 0,
            size: bytes.len() as u64,
            revision: None,
        };
        let file = stage.file.as_ref().unwrap();
        let mutation = FuseMutationOptions {
            operation,
            ..Default::default()
        };
        let mut offset = 0;
        while offset < bytes.len() {
            budget.tick_fs_op()?;
            let chunk = &bytes[offset..bytes.len().min(offset + 65536)];
            let count = fs.write(file.entry.ino, file.fh, offset as u64, chunk, &mutation)?;
            if count == 0 || count > chunk.len() {
                return Err("EIO: invalid ZIP stage write count".into());
            }
            offset += count;
        }
        Ok(stage)
    }

    pub(super) fn checker(&mut self) -> Result<(FuseInode, FuseFileHandle, FuseRevision), String> {
        self.budget.tick_fs_op()?;
        let file = self.file.as_ref().ok_or("EBADF: closed ZIP stage")?;
        let stat = self.fs.getattr(file.entry.ino, Some(file.fh), &FuseGetattrOptions {
            operation: FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() },
            expected: None,
        })?;
        if stat.metadata.kind != crate::vfs::VfsEntryKind::File || stat.metadata.size != self.size {
            return Err("EIO: invalid ZIP stage size".into());
        }
        let revision = stat.revision.ok_or("ENOTSUP: ZIP stage revision unavailable")?;
        self.revision = Some(revision.clone());
        Ok((file.entry.ino, file.fh, revision))
    }

    pub(super) fn close(&mut self) -> Result<(), String> {
        let Some(file) = self.file.take() else {
            return Ok(());
        };
        let release = self
            .fs
            .release(file.entry.ino, file.fh, &Default::default());
        let forget = self.fs.forget(file.entry.ino, 1);
        release.and(forget)
    }
}

impl Drop for Stage<'_> {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

impl FuseByteSource for Stage<'_> {
    fn poll_next(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
        let result = (|| {
            let file = self.file.as_ref().ok_or("EBADF: closed ZIP stage")?;
            let operation = FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() };
            if let Some(revision) = &self.revision {
                self.budget.tick_fs_op()?;
                self.fs.getattr(file.entry.ino, Some(file.fh), &FuseGetattrOptions {
                    operation: operation.clone(), expected: Some(revision.clone()),
                })?;
            }
            if self.position == self.size { return Ok(None); }
            self.budget.tick_fs_op()?;
            let maximum = (self.size - self.position).min(65536) as usize;
            let chunk = self.fs.read(
                file.entry.ino,
                file.fh,
                self.position,
                maximum,
                &operation,
            )?;
            if let Some(revision) = &self.revision {
                self.budget.tick_fs_op()?;
                self.fs.getattr(file.entry.ino, Some(file.fh), &FuseGetattrOptions {
                    operation, expected: Some(revision.clone()),
                })?;
            }
            if chunk.is_empty() || chunk.len() > maximum {
                return Err("EIO: incomplete ZIP stage read".into());
            }
            self.position += chunk.len() as u64;
            Ok(Some(chunk))
        })();
        std::task::Poll::Ready(result.transpose())
    }

    fn poll_close(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), String>> {
        std::task::Poll::Ready(self.close())
    }
}
