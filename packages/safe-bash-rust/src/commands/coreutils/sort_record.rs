use super::{ExecutionBudget, FuseFileSystem, stream_file_error};
use crate::vfs::VfsEntryKind;
use std::{borrow::Cow, cmp::Ordering, rc::Rc};

pub(super) const PAGE: usize = 16 * 1024;

pub(super) struct Scratch<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    file: crate::vfs::fuse::FuseCreatedEntry,
}

impl Drop for Scratch<'_> {
    fn drop(&mut self) {
        let _ = self
            .fs
            .release(self.file.entry.ino, self.file.fh, &Default::default());
        let _ = self.fs.forget(self.file.entry.ino, 1);
    }
}

impl Scratch<'_> {
    pub(super) fn write(&self, mut offset: u64, mut bytes: &[u8]) -> Result<(), String> {
        let operation = crate::vfs::fuse::FuseOptions {
            cancel: Some(&self.budget.cancel_token),
            ..Default::default()
        };
        let mutation = crate::vfs::fuse::FuseMutationOptions {
            operation,
            ..Default::default()
        };
        while !bytes.is_empty() {
            self.budget.tick_fs_op()?;
            let chunk = &bytes[..bytes.len().min(PAGE)];
            let n = self
                .fs
                .write(self.file.entry.ino, self.file.fh, offset, chunk, &mutation)?;
            if n == 0 || n > chunk.len() {
                return Err("EIO: invalid sort scratch write count".into());
            }
            offset = offset
                .checked_add(n as u64)
                .ok_or("EFBIG: sort scratch offset overflow")?;
            bytes = &bytes[n..];
        }
        Ok(())
    }

    pub(super) fn read(&self, offset: u64, size: usize) -> Result<Vec<u8>, String> {
        let operation = crate::vfs::fuse::FuseOptions {
            cancel: Some(&self.budget.cancel_token),
            ..Default::default()
        };
        let mut bytes = Vec::new();
        while bytes.len() < size {
            self.budget.tick_fs_op()?;
            let wanted = (size - bytes.len()).min(PAGE);
            let pos = offset
                .checked_add(bytes.len() as u64)
                .ok_or("EFBIG: sort scratch offset overflow")?;
            let chunk = self
                .fs
                .read(self.file.entry.ino, self.file.fh, pos, wanted, &operation)?;
            if chunk.is_empty() || chunk.len() > wanted {
                return Err("EIO: incomplete sort scratch read".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
}

pub(super) fn scratch<'a>(
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    path: &str,
) -> Result<Rc<Scratch<'a>>, String> {
    let options = budget.fuse_path_options(path)?;
    let mut parent = crate::vfs::fuse_runtime::resolve_fuse_path(
        fs,
        &crate::vfs::stream_string_to_bytes(path),
        &options,
    )
    .map_err(|e| stream_file_error(e, "stat", path))?;
    if parent.entry.stat.metadata.kind != VfsEntryKind::Directory {
        return Err(format!("ENOTDIR: not a directory '{path}'"));
    }
    let file = crate::vfs::fuse_runtime::run_fuse_future(fs.create_anonymous(
        parent.entry.ino,
        0o600,
        &options.operation,
    ))?;
    let scratch = Rc::new(Scratch { fs, budget, file });
    parent.forget()?;
    Ok(scratch)
}

pub(super) enum Record<'a> {
    Bytes(Vec<u8>),
    Stored {
        file: Rc<Scratch<'a>>,
        offset: usize,
        length: usize,
    },
}

impl Default for Record<'_> {
    fn default() -> Self {
        Self::Bytes(Vec::new())
    }
}

impl<'a> Record<'a> {
    pub(super) fn len(&self) -> usize {
        match self {
            Self::Bytes(b) => b.len(),
            Self::Stored { length, .. } => *length,
        }
    }

    pub(super) fn append(
        &mut self,
        chunk: &[u8],
        inline_limit: usize,
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
        directory: &str,
    ) -> Result<(), String> {
        let end = self
            .len()
            .checked_add(chunk.len())
            .ok_or("EFBIG: sort record too large")?;
        if let Self::Bytes(bytes) = self {
            if end <= inline_limit {
                bytes.extend_from_slice(chunk);
                return Ok(());
            }
            let file = scratch(fs, budget, directory)?;
            file.write(0, bytes)?;
            *self = Self::Stored {
                file,
                offset: 0,
                length: bytes.len(),
            };
        }
        let Self::Stored { file, length, .. } = self else {
            unreachable!()
        };
        for part in chunk.chunks(PAGE) {
            file.write(*length as u64, part)?;
            *length += part.len();
        }
        Ok(())
    }

    pub(super) fn read(&self, start: usize, size: usize) -> Result<Cow<'_, [u8]>, String> {
        match self {
            Self::Bytes(b) => Ok(Cow::Borrowed(&b[start..start + size])),
            Self::Stored { file, offset, .. } => {
                let data = file.read((*offset as u64) + start as u64, size)?;
                if data.len() != size {
                    return Err("EIO: incomplete sort record".into());
                }
                Ok(Cow::Owned(data))
            }
        }
    }

    pub(super) fn read_range(&self, start: usize, size: usize) -> Result<Cow<'_, [u8]>, String> {
        if matches!(self, Self::Bytes(_)) || size <= PAGE {
            return self.read(start, size);
        }
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(size)
            .map_err(|_| "EFBIG: sort record too large")?;
        for i in (0..size).step_by(PAGE) {
            bytes.extend_from_slice(&self.read(start + i, PAGE.min(size - i))?);
        }
        Ok(Cow::Owned(bytes))
    }

    pub(super) fn chunks(
        &self,
        mut use_chunk: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<(), String> {
        for offset in (0..self.len()).step_by(PAGE) {
            use_chunk(&self.read(offset, PAGE.min(self.len() - offset))?)?;
        }
        Ok(())
    }

    pub(super) fn byte_order(&self, other: &Self) -> Result<Ordering, String> {
        let length = self.len().min(other.len());
        for offset in (0..length).step_by(PAGE) {
            let size = PAGE.min(length - offset);
            let order = self.read(offset, size)?.cmp(&other.read(offset, size)?);
            if !order.is_eq() {
                return Ok(order);
            }
        }
        Ok(self.len().cmp(&other.len()))
    }
}

// The slice comparator cannot return scratch I/O errors. Merge owned records
// explicitly when comparisons can require filesystem reads.
pub(super) fn sort_batch(
    batch: &mut [Record],
    byte_order: Option<bool>,
    compare: &impl Fn(&Record, &Record) -> Result<Ordering, String>,
) -> Result<(), String> {
    if let Some(reverse) = byte_order
        && batch.iter().all(|r| matches!(r, Record::Bytes(_)))
    {
        batch.sort_by(|a, b| match (a, b) {
            (Record::Bytes(a), Record::Bytes(b)) => {
                if reverse {
                    b.cmp(a)
                } else {
                    a.cmp(b)
                }
            }
            _ => unreachable!(),
        });
        return Ok(());
    }
    let mut work = Vec::with_capacity(batch.len());
    let mut width = 1;
    while width < batch.len() {
        for pair in batch.chunks_mut(width.saturating_mul(2)) {
            let (left, right) = pair.split_at_mut(width.min(pair.len()));
            let mut left = left.iter_mut().peekable();
            let mut right = right.iter_mut().peekable();
            while let (Some(a), Some(b)) = (left.peek(), right.peek()) {
                let first = if compare(a, b)?.is_le() {
                    left.next()
                } else {
                    right.next()
                };
                work.push(std::mem::take(first.unwrap()));
            }
            work.extend(left.chain(right).map(std::mem::take));
        }
        for (target, record) in batch.iter_mut().zip(work.drain(..)) {
            *target = record;
        }
        width = width.saturating_mul(2);
    }
    Ok(())
}
