use super::*;
use crate::CancellationToken;

/// Owns an independently acquired handle and the entire retained lookup walk.
/// Explicit release reports cleanup failures; Drop retires acquisitions on every
/// early return. The displayed path is never used to recover authority.
pub struct OpenedFuseFile<'a> {
    pub path: ResolvedFusePath<'a>,
    pub fh: FuseFileHandle,
    pub creation: FuseCreation,
    pub cleanup: Option<std::sync::Arc<dyn FuseTreeCleanup>>,
    pub(super) fs: &'a dyn FuseFileSystem,
    pub(super) completion: Option<Result<(), String>>,
    pub(super) discard_on_drop: bool,
}

impl OpenedFuseFile<'_> {
    /// Give an owning descriptor the open handle. Its independent inode pin
    /// survives releasing the path traversal, including after unlink or rename.
    pub(crate) fn into_handle(mut self) -> Result<(FuseInode, FuseFileHandle), String> {
        if self.completion.is_some() {
            return Err("EBADF: file already released".into());
        }
        let ino = self.path.entry.ino;
        let lookups = self.path.forget();
        self.completion = Some(Ok(()));
        match lookups {
            Ok(()) => Ok((ino, self.fh)),
            Err(error) => combine_cleanup(Err(error), self.fs.release(ino, self.fh, &FuseReleaseOptions { discard: true })),
        }
    }

    pub fn release(&mut self, options: &FuseReleaseOptions) -> Result<(), String> {
        if let Some(result) = &self.completion {
            return result.clone();
        }
        let result = self.fs.release(self.path.entry.ino, self.fh, options);
        let lookups = self.path.forget();
        let result = combine_cleanup(result, lookups);
        self.completion = Some(result.clone());
        result
    }
}

impl Drop for OpenedFuseFile<'_> {
    fn drop(&mut self) {
        if self.completion.is_none() {
            let options = FuseReleaseOptions { discard: self.discard_on_drop };
            let _ = self.release(&options);
        }
    }
}

pub(crate) fn combine_cleanup<T>(
    result: Result<T, String>,
    cleanup: Result<(), String>,
) -> Result<T, String> {
    match (result, cleanup) {
        (Ok(value), Ok(())) => Ok(value),
        (Ok(_), Err(error)) | (Err(error), Ok(())) => Err(error),
        (Err(error), Err(cleanup)) => Err(format!("{error}; file cleanup failed: {cleanup}")),
    }
}

/// Open existing inode authority. Namespace creation is a separate create or
/// publication operation; this function never re-resolves a displayed path.
pub async fn open_fuse_file<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    open: &FuseOpenOptions,
    options: &ResolveFusePathOptions<'_>,
) -> Result<OpenedFuseFile<'a>, String> {
    let path = resolve_fuse_path(fs, path, options)?;
    open_resolved(fs, path, open, &options.operation)
        .await
        .map_err(|error| options.operation.check().err().unwrap_or(error))
}

pub(crate) async fn open_resolved<'a>(
    fs: &'a dyn FuseFileSystem,
    mut path: ResolvedFusePath<'a>,
    open: &FuseOpenOptions,
    controls: &FuseOptions<'_>,
) -> Result<OpenedFuseFile<'a>, String> {
    let open = FuseOpenOptions {
        synchronization: open.synchronization,
        write_operation: open.write_operation,
        access: open.access,
        special: open.special.or_else(|| {
            (path.entry.stat.metadata.mode & 0o170000 == 0o020000)
                .then_some(FuseSpecialType::Character)
        }),
    };
    let opening = (async {
        controls.check()?;
        if path.entry.stat.metadata.kind == VfsEntryKind::Symlink {
            return Err("ELOOP: cannot open an unfollowed symlink".into());
        }
        if open.synchronization.is_some() && !fs.supports_fsync() {
            return Err("ENOTSUP: synchronization unavailable".into());
        }
        fs.open(path.entry.ino, &open, &FuseMutationOptions { operation: controls.clone(), ..Default::default() }).await
    })
    .await;
    let fh = match opening {
        Ok(fh) => fh,
        Err(error) => {
            return combine_cleanup(Err(error), path.forget());
        }
    };
    finish_open(fs, path, fh, controls)
}

pub(crate) fn finish_open<'a>(
    fs: &'a dyn FuseFileSystem,
    path: ResolvedFusePath<'a>,
    fh: FuseFileHandle,
    controls: &FuseOptions<'_>,
) -> Result<OpenedFuseFile<'a>, String> {
    let mut file = OpenedFuseFile {
        path,
        fh,
        creation: FuseCreation::Opened,
        cleanup: None,
        fs,
        completion: None,
        discard_on_drop: true,
    };
    let observing = (|| {
        controls.check()?;
        let stat = fs.getattr(file.path.entry.ino, Some(fh), &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
        controls.check()?;
        file.path.entry.stat = stat;
        Ok(())
    })();
    if let Err(error) = observing {
        return combine_cleanup(Err(error), file.release(&FuseReleaseOptions { discard: true }));
    }
    file.discard_on_drop = false;
    Ok(file)
}

#[derive(Default)]
pub struct FuseReadOptions<'a> {
    pub resolution: ResolveFusePathOptions<'a>,
    /// Positioned range for incremental reads and collection. A range does not
    /// replace max_bytes when collecting an unknown or device stream.
    pub start: u64,
    pub end_exclusive: Option<u64>,
    /// Explicit read size; otherwise use the retained seekable file's bounded
    /// transfer hint, with 64 KiB as the default for other inputs.
    pub chunk_size: Option<usize>,
    pub max_bytes: Option<usize>,
    /// Require noatime support on the acquired handle before any content read.
    pub noatime: bool,
}

/// Incremental reads own their handle until EOF, close, error or Drop. Each next
/// reads only as needed for the next chunk, including any sequential prefix;
/// no next output chunk is requested in advance.
pub struct FuseReadStream<'a> {
    file: OpenedFuseFile<'a>,
    /// Full length observed on an admitted seekable regular-file handle.
    pub(crate) regular_file_size: Option<u64>,
    cancel: Option<CancellationToken>,
    check: Option<&'a dyn Fn() -> Result<(), String>>,
    removal: Option<std::sync::Arc<FuseRemovalContext>>,
    position: u64,
    start: u64,
    end: u64,
    chunk_size: usize,
    max_bytes: Option<usize>,
    total: usize,
    needs_bound: bool,
    done: bool,
}

impl FuseReadStream<'_> {
    /// Metadata observed on the retained file handle when it was opened.
    pub fn stat(&self) -> &FuseStat {
        &self.file.path.entry.stat
    }

    /// Stop at the regular file size observed on this handle at open.
    pub fn limit_to_open_size(&mut self) {
        let stat = &self.file.path.entry.stat.metadata;
        if stat.kind == VfsEntryKind::File && stat.mode & 0o170000 == 0o100000 {
            self.end = self.end.min(stat.size as u64);
        }
    }

    pub fn close(&mut self) -> Result<(), String> {
        self.done = true;
        self.file.release(&Default::default())
    }
}

impl Iterator for FuseReadStream<'_> {
    type Item = Result<Vec<u8>, String>;
    fn next(&mut self) -> Option<Self::Item> {
        self.next_bounded(self.chunk_size)
    }
}

impl FuseReadStream<'_> {
    /// Let an admitting collector lower this read's bound without reopening.
    pub(crate) fn next_bounded(&mut self, maximum: usize) -> Option<Result<Vec<u8>, String>> {
        assert!(maximum > 0);
        if self.done {
            return None;
        }
        let reading = (|| loop {
            let controls = FuseOptions {
                cancel: self.cancel.as_ref(),
                check: self.check,
                removal: self.removal.clone(),
            };
            if self.position >= self.end {
                return Ok(Vec::new());
            }
            controls.check()?;
            let mut maximum = (self.chunk_size.min(maximum) as u64).min(self.end - self.position) as usize;
            let discarding = self.position < self.start;
            if discarding {
                maximum = (maximum as u64).min(self.start - self.position) as usize;
            } else {
                if self.needs_bound {
                    maximum = maximum.min(1);
                }
                if let Some(limit) = self.max_bytes {
                    maximum = maximum.min(limit.saturating_sub(self.total).saturating_add(1));
                }
            }
            let chunk = self.file.fs.read(
                self.file.path.entry.ino,
                self.file.fh,
                self.position,
                maximum,
                &controls,
            )?;
            controls.check()?;
            if chunk.len() > maximum {
                return Err("EIO: provider exceeded requested read size".into());
            }
            if discarding {
                self.position += chunk.len() as u64;
                if chunk.is_empty() {
                    return Ok(chunk);
                }
                continue;
            }
            if !chunk.is_empty() && self.needs_bound {
                return Err("EFBIG: whole-stream input requires a finite byte bound".into());
            }
            if self
                .max_bytes
                .is_some_and(|limit| chunk.len() > limit.saturating_sub(self.total))
            {
                return Err("EFBIG: read byte limit exceeded".into());
            }
            self.total = self
                .total
                .checked_add(chunk.len())
                .ok_or("EFBIG: read length overflow")?;
            self.position += chunk.len() as u64;
            return Ok(chunk);
        })();
        match reading {
            Ok(chunk) if !chunk.is_empty() => Some(Ok(chunk)),
            Ok(_) => self.close().err().map(Err),
            Err(error) => Some(combine_cleanup(Err(error), self.close())),
        }
    }
}

fn read_end(options: &FuseReadOptions<'_>) -> Result<u64, String> {
    options.resolution.operation.check()?;
    let end = options.end_exclusive.unwrap_or(i64::MAX as u64);
    validate_offset(options.start)?;
    validate_offset(end)?;
    if end < options.start || options.chunk_size == Some(0) {
        return Err("EINVAL: invalid read range or chunk size".into());
    }
    Ok(end)
}

async fn read_chunks<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &FuseReadOptions<'a>,
    whole_file: bool,
) -> Result<FuseReadStream<'a>, String> {
    let end = read_end(options)?;
    let resolved = resolve_fuse_path(fs, path, &options.resolution)?;
    read_resolved(fs, resolved, options, whole_file, end).await
}

pub(crate) async fn read_resolved_fuse_file_stream<'a>(
    fs: &'a dyn FuseFileSystem,
    mut resolved: ResolvedFusePath<'a>,
    options: &FuseReadOptions<'a>,
) -> Result<FuseReadStream<'a>, String> {
    let end = match read_end(options) {
        Ok(end) => end,
        Err(error) => return combine_cleanup(Err(error), resolved.forget()),
    };
    read_resolved(fs, resolved, options, false, end).await
}

async fn read_resolved<'a>(
    fs: &'a dyn FuseFileSystem,
    mut resolved: ResolvedFusePath<'a>,
    options: &FuseReadOptions<'a>,
    whole_file: bool,
    end: u64,
) -> Result<FuseReadStream<'a>, String> {
    let controls = &options.resolution.operation;
    if let Err(error) = controls.check() {
        return combine_cleanup(Err(error), resolved.forget());
    }
    if resolved.entry.stat.metadata.kind == VfsEntryKind::Symlink {
        return combine_cleanup(Err("ELOOP: cannot open an unfollowed symlink".into()), resolved.forget());
    }
    let regular = resolved.entry.stat.metadata.kind == VfsEntryKind::File
        && resolved.entry.stat.metadata.mode & 0o170000 == 0o100000;
    let mut ranged = false;
    let opening = if regular {
        Some(async {
            if !whole_file {
                match fs.open_read_range(resolved.entry.ino, options.start, options.end_exclusive, controls).await {
                    Ok(fh) => {
                        ranged = true;
                        return Ok(fh);
                    }
                    Err(error) if error.starts_with("ENOTSUP:") => {},
                    Err(error) => return Err(error),
                }
                controls.check()?;
            }
            fs.open_snapshot(resolved.entry.ino, controls).await
        }.await)
    } else { None };
    let mut file = match opening {
        Some(Ok(fh)) => finish_open(fs, resolved, fh, controls)?,
        Some(Err(error)) if !error.starts_with("ENOTSUP:") => {
            return combine_cleanup(Err(error), resolved.forget());
        }
        _ => open_resolved(
            fs,
            resolved,
            &FuseOpenOptions {
                synchronization: None,
                access: FuseAccess::Read,
                write_operation: None,
                special: None,
            },
            controls,
        ).await?,
    };
    let admission = (|| {
        controls.check()?;
        if options.noatime {
            fs.set_noatime(file.path.entry.ino, file.fh, controls)?;
            controls.check()?;
        }
        let info = match fs.file_info(file.path.entry.ino, file.fh, controls) {
            Ok(info) => Some(info),
            Err(error) if error.starts_with("ENOTSUP:") => None,
            Err(error) => return Err(error),
        };
        controls.check()?;
        let regular = file.path.entry.stat.metadata.kind == VfsEntryKind::File
            && file.path.entry.stat.metadata.mode & 0o170000 == 0o100000;
        let discard_prefix = options.start != 0 && !ranged && !info.is_some_and(|info| info.seekable);
        if discard_prefix && !(regular && info.is_some_and(|info| info.whole_file)) {
            return Err("ESPIPE: stream does not support positioned reads".into());
        }
        let selected_size = if whole_file {
            file.path.entry.stat.metadata.size
        } else {
            file.path.entry.stat.metadata.size.min(end).saturating_sub(options.start)
        };
        if info.is_some_and(|info| info.seekable || whole_file && info.whole_file)
            && options.max_bytes.is_some_and(|limit| selected_size > limit as u64)
        {
            return Err("EFBIG: file exceeds read byte limit".into());
        }
        let chunk_size = options.chunk_size.unwrap_or_else(|| {
            if regular && info.is_some_and(|info| info.seekable) {
                file.path.entry.stat.metadata.preferred_io_block_size
                    .unwrap_or(65536).clamp(65536, 8 * 1024 * 1024) as usize
            } else { 65536 }
        });
        Ok((whole_file
            && options.max_bytes.is_none()
            && (!regular || !info.is_some_and(|info| info.seekable || info.whole_file)), discard_prefix, chunk_size,
            (regular && info.is_some_and(|info| info.seekable))
                .then_some(file.path.entry.stat.metadata.size)))
    })();
    let (needs_bound, discard_prefix, chunk_size, regular_file_size) = match admission {
        Ok(admission) => admission,
        Err(error) => {
            return combine_cleanup(Err(controls.check().err().unwrap_or(error)), file.release(&FuseReleaseOptions { discard: true }));
        }
    };
    Ok(FuseReadStream {
        file,
        regular_file_size,
        cancel: controls.cancel.cloned(),
        check: controls.check,
        removal: controls.removal.clone(),
        position: if discard_prefix && options.start < end { 0 } else { options.start },
        start: options.start,
        end,
        chunk_size,
        max_bytes: options.max_bytes,
        total: 0,
        needs_bound,
        done: false,
    })
}

pub async fn read_fuse_file_stream<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &FuseReadOptions<'a>,
) -> Result<FuseReadStream<'a>, String> {
    read_chunks(fs, path, options, false).await
}

pub async fn read_fuse_file(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    options: &FuseReadOptions<'_>,
) -> Result<Vec<u8>, String> {
    let stream = read_chunks(fs, path, options, true).await?;
    let mut data = Vec::new();
    for chunk in stream {
        let chunk = chunk?;
        data.try_reserve(chunk.len())
            .map_err(|_| "ENOSPC: insufficient memory for file collection")?;
        data.extend_from_slice(&chunk);
    }
    // Do not retain geometric collection capacity while consumers decode the file.
    data.shrink_to_fit();
    Ok(data)
}
