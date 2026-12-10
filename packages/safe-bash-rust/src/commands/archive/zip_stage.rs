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
        if self.position == self.size {
            return std::task::Poll::Ready(None);
        }
        let result = (|| {
            self.budget.tick_fs_op()?;
            let file = self.file.as_ref().ok_or("EBADF: closed ZIP stage")?;
            let maximum = (self.size - self.position).min(65536) as usize;
            let chunk = self.fs.read(
                file.entry.ino,
                file.fh,
                self.position,
                maximum,
                &FuseOptions {
                    cancel: Some(&self.budget.cancel_token),
                    ..Default::default()
                },
            )?;
            if chunk.is_empty() || chunk.len() > maximum {
                return Err("EIO: incomplete ZIP stage read".into());
            }
            self.position += chunk.len() as u64;
            Ok(chunk)
        })();
        std::task::Poll::Ready(Some(result))
    }

    fn poll_close(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), String>> {
        std::task::Poll::Ready(self.close())
    }
}
