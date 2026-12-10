use super::*;
use crate::vfs::fuse::{
    FuseAccess, FuseByteSource, FuseEntry, FuseFileHandle, FuseFuture, FuseInode, FuseOpenOptions,
    FuseOptions, FuseRevision,
};
use std::task::{Context, Poll, ready};

pub(super) fn open_copy_source<'a>(
    fs: &'a dyn FuseFileSystem,
    entry: &FuseEntry,
    budget: &'a ExecutionBudget,
) -> Result<Box<dyn FuseByteSource + 'a>, String> {
    let size = entry.stat.metadata.size;
    if size > budget.limits.max_input_bytes as u64 {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes", budget.limits.max_input_bytes,
        )));
    }
    if entry.stat.metadata.mode & 0o400 == 0 {
        return Err("EACCES: permission denied, openReadFile".into());
    }
    let revision = entry.stat.revision.clone().ok_or("ENOTSUP: copy requires a versioned source")?;
    let ino = entry.ino;
    let opening = Box::pin(async move {
        budget.tick_fs_op()?;
        let mutation = FuseMutationOptions {
            operation: FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() },
            ..Default::default()
        };
        fs.open(ino, &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &mutation).await
    });
    Ok(Box::new(CopySource {
        fs, budget, ino, revision, size, offset: 0, opening: Some(opening), handle: None,
    }))
}

struct CopySource<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    ino: FuseInode,
    revision: FuseRevision,
    size: u64,
    offset: u64,
    opening: Option<FuseFuture<'a, FuseFileHandle>>,
    handle: Option<FuseFileHandle>,
}

impl CopySource<'_> {
    fn close(&mut self) -> Result<(), String> {
        self.opening = None;
        self.handle.take().map_or(Ok(()), |fh| self.fs.release(self.ino, fh, &Default::default()))
    }
}

impl Drop for CopySource<'_> {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

impl FuseByteSource for CopySource<'_> {
    fn poll_next(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        let controls = FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() };
        if let Some(opening) = self.opening.as_mut() {
            let opened = ready!(opening.as_mut().poll(cx));
            self.opening = None;
            let fh = match opened {
                Ok(fh) => fh,
                Err(error) => return Poll::Ready(Some(Err(error))),
            };
            self.handle = Some(fh);
            let observed = self.fs.getattr(self.ino, Some(fh), &controls);
            if !matches!(&observed, Ok(stat) if stat.revision.as_ref() == Some(&self.revision)) {
                let error = observed.err().unwrap_or_else(|| "EAGAIN: copy source changed before reading".into());
                return Poll::Ready(Some(combine_cleanup(Err(error), self.close())));
            }
        }
        let Some(fh) = self.handle else { return Poll::Ready(None); };
        let read = (|| -> Result<Option<Vec<u8>>, String> {
            self.budget.tick_fs_op()?;
            let remaining = self.size - self.offset;
            let maximum = remaining.saturating_add(1).min(65_536) as usize;
            let bytes = self.fs.read(self.ino, fh, self.offset, maximum, &controls)?;
            if bytes.len() > maximum { return Err("EIO: oversized retained copy read".into()); }
            if bytes.len() as u64 > remaining { return Err("EAGAIN: copy source grew".into()); }
            if !bytes.is_empty() {
                self.offset += bytes.len() as u64;
                return Ok(Some(bytes));
            }
            let stat = self.fs.getattr(self.ino, Some(fh), &controls)?;
            if self.offset != self.size || stat.revision.as_ref() != Some(&self.revision) {
                return Err("EAGAIN: copy source changed during reading".into());
            }
            Ok(None)
        })();
        match read {
            Ok(Some(bytes)) => Poll::Ready(Some(Ok(bytes))),
            result => Poll::Ready(combine_cleanup(result, self.close()).transpose()),
        }
    }

    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        Poll::Ready(self.close())
    }
}
