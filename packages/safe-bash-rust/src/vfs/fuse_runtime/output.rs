use super::io::{combine_cleanup, open_resolved};
use super::*;

#[derive(Clone)]
pub struct OpenFuseOutputOptions<'a> {
    /// Required payload capability; absent for metadata-only acquisition.
    pub write_operation: Option<FuseWriteOperation>,
    pub resolution: ResolveFusePathOptions<'a>,
    pub flag: FuseCreateFlag,
    pub access: FuseAccess,
    pub mode: Option<u32>,
    /// Runtime output cleanup is restricted to exclusive creation.
    pub own_cleanup: bool,
    /// Synchronize data and metadata after the ordinary output flush.
    pub sync: bool,
}

impl Default for OpenFuseOutputOptions<'_> {
    fn default() -> Self {
        Self {
            write_operation: None,
            resolution: ResolveFusePathOptions::default(),
            flag: FuseCreateFlag::Write,
            access: FuseAccess::Write,
            mode: None,
            own_cleanup: false,
            sync: false,
        }
    }
}

/// Resolve once, creating a missing final component or opening the retained
/// existing inode. Exclusive opens never follow the final symlink.
pub async fn open_fuse_output<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &OpenFuseOutputOptions<'_>,
) -> Result<OpenedFuseFile<'a>, String> {
    open_fuse_output_checked(fs, path, options, |_, _| Ok(options.mode)).await
}

/// Validate the retained target before opening, truncating, or creating the output.
pub async fn open_fuse_output_checked<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &OpenFuseOutputOptions<'_>,
    check: impl Fn(FuseInode, Option<&FuseEntry>) -> Result<Option<u32>, String>,
) -> Result<OpenedFuseFile<'a>, String> {
    let controls = &options.resolution.operation;
    controls.check()?;
    if options.mode.is_some_and(|mode| mode > 0o7777) {
        return Err("EINVAL: invalid output mode".into());
    }
    let exclusive = matches!(
        options.flag,
        FuseCreateFlag::WriteExclusive | FuseCreateFlag::AppendExclusive
    );
    if options.own_cleanup && !exclusive
        || options.flag == FuseCreateFlag::Write && options.access == FuseAccess::Read
    {
        return Err("EINVAL: invalid output acquisition options".into());
    }
    if options.sync && !fs.supports_fsync() {
        return Err("ENOTSUP: synchronization unavailable".into());
    }
    let resolution = ResolveFusePathOptions {
        operation: controls.clone(),
        follow_final: !exclusive && options.resolution.follow_final,
        max_symlinks: options.resolution.max_symlinks,
        path_limits: options.resolution.path_limits,
        root: options.resolution.root,
    };
    let target = match walk_fuse_path(fs, path, &resolution, WalkMode::Target)
        .map_err(|error| controls.check().err().unwrap_or(error))?
    {
        Resolution::Missing(_) => unreachable!(),
        Resolution::Target(target) => target,
        Resolution::Path(mut path) => {
            if exclusive {
                return combine_cleanup(Err("EEXIST: output entry exists".into()), path.forget());
            }
            if let Err(error) = check(path.entry.ino, Some(&path.entry)) {
                return combine_cleanup(Err(error), path.forget());
            }
            return open_resolved(
                fs,
                path,
                &FuseOpenOptions {
                    synchronization: options.sync.then_some(FuseSynchronization::All),
                    access: options.access,
                    write_operation: options.write_operation,
                    special: None,
                },
                controls,
            )
            .await
            .map_err(|error| controls.check().err().unwrap_or(error));
        }
    };
    let FusePublicationTarget {
        parent,
        name,
        canonical_path,
        entry,
        mut ancestors,
        mut references,
    } = target;
    if let Some(entry) = entry {
        if exclusive {
            return combine_cleanup(
                Err("EEXIST: output entry exists".into()),
                references.forget(),
            );
        }
        if let Err(error) = check(entry.ino, Some(&entry)) {
            return combine_cleanup(Err(error), references.forget());
        }
        let path = ResolvedFusePath {
            entry,
            canonical_path,
            ancestors,
            references,
        };
        let mut file = open_resolved(
            fs,
            path,
            &FuseOpenOptions {
                synchronization: options.sync.then_some(FuseSynchronization::All),
                access: options.access,
                write_operation: options.write_operation,
                special: None,
            },
            controls,
        )
        .await
        .map_err(|error| controls.check().err().unwrap_or(error))?;
        if options.flag == FuseCreateFlag::Write
            && file.path.entry.stat.metadata.mode & 0o170000 == 0o100000
        {
            file.discard_on_drop = true;
            let truncating = (async {
                controls.check()?;
                let conditional = match fs.file_info(file.path.entry.ino, file.fh, controls) {
                    Ok(info) => info.publication == Some(FusePublicationMode::Conditional),
                    Err(reason) if reason.starts_with("ENOTSUP:") => false,
                    Err(reason) => return Err(reason),
                };
                controls.check()?;
                let stat = fs.setattr(
                    file.path.entry.ino,
                    &FuseAttributes {
                        size: Some(0),
                        ..Default::default()
                    },
                    Some(file.fh),
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: controls.clone(),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )
                .await?;
                // Payload writes publish truncation with their bytes at the final flush.
                let stat = if conditional && options.write_operation != Some(FuseWriteOperation::Write) {
                    controls.check()?;
                    fs.flush(file.path.entry.ino, file.fh, controls)?;
                    controls.check()?;
                    fs.getattr(file.path.entry.ino, Some(file.fh), &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
                } else {
                    stat
                };
                controls.check()?;
                Ok(stat)
            })
            .await;
            match truncating {
                Ok(stat) => {
                    file.path.entry.stat = stat;
                    file.creation = FuseCreation::Truncated;
                    file.discard_on_drop = false;
                }
                Err(error) => {
                    return combine_cleanup(Err(error), file.release(&FuseReleaseOptions { discard: true }))
                        .map_err(|error| controls.check().err().unwrap_or(error));
                }
            }
        }
        return Ok(file);
    }
    let mode = match check(parent, None) {
        Ok(mode) => mode,
        Err(error) => return combine_cleanup(Err(error), references.forget()),
    };
    let creating = fs
        .create(
            parent,
            &name,
            &FuseCreateOptions {
                synchronization: options.sync.then_some(FuseSynchronization::All),
                write_operation: options.write_operation,
                mutation: FuseMutationOptions {
                    operation: controls.clone(),
                    ..Default::default()
                },
                flag: options.flag,
                access: options.access,
                mode,
                own_cleanup: options.own_cleanup,
                ..Default::default()
            },
        )
        .await;
    let created = match creating {
        Ok(created) => created,
        Err(error) => {
            return combine_cleanup(Err(error), references.forget())
                .map_err(|error| controls.check().err().unwrap_or(error));
        }
    };
    references.owned.push(created.entry.ino);
    ancestors.push(FuseAncestorBinding {
        parent,
        name,
        ino: created.entry.ino,
    });
    let mut file = OpenedFuseFile {
        path: ResolvedFusePath {
            entry: created.entry,
            canonical_path,
            ancestors,
            references,
        },
        fh: created.fh,
        creation: created.creation,
        cleanup: created.cleanup,
        fs,
        completion: None,
        discard_on_drop: true,
    };
    if let Err(error) = controls.check() {
        let result = if let Some(cleanup) = &file.cleanup {
            combine_cleanup(Err(error), cleanup.remove(&Default::default()).await)
        } else {
            Err(error)
        };
        return combine_cleanup(result, file.release(&FuseReleaseOptions { discard: true }));
    }
    file.discard_on_drop = false;
    Ok(file)
}

/// A retained output for callers that push chunks, including commands that
/// write one input chunk to several destinations before requesting another.
pub(crate) struct FuseOutputStream<'fs, 'operation> {
    file: OpenedFuseFile<'fs>,
    options: OpenFuseOutputOptions<'operation>,
    offset: u64,
    failure: Option<String>,
}

impl<'fs, 'operation> FuseOutputStream<'fs, 'operation> {
    pub(crate) async fn open(
        fs: &'fs dyn FuseFileSystem,
        path: &[u8],
        options: OpenFuseOutputOptions<'operation>,
    ) -> Result<Self, String> {
        Self::open_for_payload(fs, path, options, None).await
    }

    async fn open_for_payload(
        fs: &'fs dyn FuseFileSystem,
        path: &[u8],
        mut options: OpenFuseOutputOptions<'operation>,
        length: Option<u64>,
    ) -> Result<Self, String> {
        if options.access == FuseAccess::Read {
            return Err("EINVAL: output requires write access".into());
        }
        options.write_operation = Some(match options.flag {
            FuseCreateFlag::Append | FuseCreateFlag::AppendExclusive => FuseWriteOperation::Append,
            FuseCreateFlag::Write | FuseCreateFlag::WriteExclusive => FuseWriteOperation::Write,
        });
        let file = if options.write_operation == Some(FuseWriteOperation::Append) && let Some(bytes) = length {
            open_fuse_output_checked(fs, path, &options, |ino, entry| {
                if entry.is_some_and(|entry| entry.stat.metadata.mode & 0o170000 != 0o100000) {
                    return Ok(options.mode);
                }
                fs.access(
                    ino,
                    if entry.is_some() { 2 } else { 3 },
                    &FuseAccessOptions {
                        operation: options.resolution.operation.clone(),
                        synchronization: options.sync.then_some(FuseSynchronization::All),
                        write_operation: options.write_operation,
                        append_bytes: Some(bytes),
                    },
                ).map(|()| options.mode)
            }).await?
        } else {
            open_fuse_output(fs, path, &options).await?
        };
        Ok(Self::from_opened(file, options, 0))
    }

    pub(crate) fn from_opened(
        mut file: OpenedFuseFile<'fs>,
        options: OpenFuseOutputOptions<'operation>,
        offset: u64,
    ) -> Self {
        file.discard_on_drop = true;
        Self { file, options, offset, failure: None }
    }

    pub(crate) fn file(&self) -> &OpenedFuseFile<'fs> {
        &self.file
    }

    pub(crate) fn push(&mut self, bytes: &[u8]) -> Result<(), String> {
        if let Some(error) = &self.failure {
            return Err(error.clone());
        }
        let result = write_output_chunk(&self.file, bytes, &mut self.offset, &self.options);
        if let Err(error) = &result {
            self.failure = Some(error.clone());
        }
        result
    }

    /// Advance over a sparse record without replacing bytes already in the file.
    pub(crate) fn seek_forward(&mut self, count: usize) -> Result<bool, String> {
        if let Some(error) = &self.failure {
            return Err(error.clone());
        }
        let controls = &self.options.resolution.operation;
        controls.check()?;
        let info = self.file.fs.file_info(self.file.path.entry.ino, self.file.fh, controls)?;
        if !info.seekable || self.options.write_operation == Some(FuseWriteOperation::Append) && !info.append_position {
            return Ok(false);
        }
        self.offset = self.offset.checked_add(count as u64).ok_or("EFBIG: output offset overflow")?;
        Ok(true)
    }

    /// Materialize a trailing hole using the retained handle, without shortening a tail.
    pub(crate) fn extend_to_position(&mut self) -> Result<(), String> {
        if self.file.path.entry.stat.metadata.mode & 0o170000 != 0o100000 {
            return Ok(());
        }
        let controls = &self.options.resolution.operation;
        controls.check()?;
        let fs = self.file.fs;
        let ino = self.file.path.entry.ino;
        let fh = self.file.fh;
        if fs.seek_end(ino, fh, controls)? < self.offset {
            run_fuse_future(fs.setattr(ino, &FuseAttributes { size: Some(self.offset), ..Default::default() }, Some(fh),
                &FuseSetattrOptions { mutation: FuseMutationOptions { operation: controls.clone(), ..Default::default() }, ..Default::default() }))?;
        }
        Ok(())
    }

    pub(crate) fn flush(&mut self) -> Result<(), String> {
        if let Some(error) = &self.failure {
            return Err(error.clone());
        }
        let controls = &self.options.resolution.operation;
        let result = controls.check().and_then(|()| {
            self.file.fs.flush(self.file.path.entry.ino, self.file.fh, controls)
        });
        if let Err(error) = &result {
            self.failure = Some(error.clone());
        }
        result
    }

    pub(crate) async fn finish(mut self, result: Result<(), String>) -> Result<(), String> {
        let result = self.failure.take().map_or(result, Err);
        finish_output(&mut self.file, self.offset, result, &self.options).await
    }
}

/// Non-atomic file writes may expose settled prefixes. Conditional all-or-nothing
/// replacement belongs to publish. Provider writes use the retained regular
/// file's transfer hint, bounded to 64 KiB–8 MiB; other outputs use 64 KiB.
pub async fn write_fuse_file(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    bytes: &[u8],
    options: &OpenFuseOutputOptions<'_>,
) -> Result<(), String> {
    let mut output = FuseOutputStream::open_for_payload(fs, path, options.clone(), Some(bytes.len() as u64)).await?;
    let result = output.push(bytes);
    output.finish(result).await
}

fn write_output_chunk(
    file: &OpenedFuseFile<'_>,
    bytes: &[u8],
    offset: &mut u64,
    options: &OpenFuseOutputOptions<'_>,
) -> Result<(), String> {
    let controls = &options.resolution.operation;
    let append = matches!(
        options.flag,
        FuseCreateFlag::Append | FuseCreateFlag::AppendExclusive
    );
    let metadata = &file.path.entry.stat.metadata;
    let chunk_size = if metadata.kind == VfsEntryKind::File && metadata.mode & 0o170000 == 0o100000 {
        metadata.preferred_io_block_size.unwrap_or(65536).clamp(65536, 8 * 1024 * 1024) as usize
    } else { 65536 };
    let mut position = 0usize;
    while position < bytes.len() {
        controls.check()?;
        let chunk = &bytes[position..bytes.len().min(position.saturating_add(chunk_size))];
        let (count, position_after_append) = if append {
            let result = file.fs
                .append(file.path.entry.ino, file.fh, chunk, &FuseMutationOptions { operation: controls.clone(), ..Default::default() })?;
            (result.count, result.position)
        } else {
            (file.fs
                .write(file.path.entry.ino, file.fh, *offset, chunk, &FuseMutationOptions { operation: controls.clone(), ..Default::default() })?, None)
        };
        if count == 0 || count > chunk.len() {
            return Err("EIO: invalid output write count".into());
        }
        *offset = match position_after_append {
            Some(position) => position,
            None => offset.checked_add(count as u64).ok_or("EFBIG: output offset overflow")?,
        };
        position += count;
    }
    Ok(())
}

async fn finish_output(
    file: &mut OpenedFuseFile<'_>,
    offset: u64,
    result: Result<(), String>,
    options: &OpenFuseOutputOptions<'_>,
) -> Result<(), String> {
    let fs = file.fs;
    let controls = &options.resolution.operation;
    let result = result.and_then(|()| {
        controls.check()?;
        fs.flush(file.path.entry.ino, file.fh, controls)?;
        if options.sync {
            controls.check()?;
            fs.fsync(file.path.entry.ino, file.fh, false, controls)?;
        }
        Ok(())
    });
    if file.cleanup.is_none()
        && offset == 0
        && file.creation == FuseCreation::Created
        && result
            .as_ref()
            .is_err_and(|error| error.starts_with("ENOSPC:"))
        && let Some(expected) = &file.path.entry.stat.revision
        && let Some(binding) = file.path.ancestors.last()
    {
        // A failed first write owns only the unchanged empty creation. Foreign
        // content or replacement invalidates this receipt and must survive.
        let _ = fs
            .unlink(
                binding.parent,
                &binding.name,
                &FuseRemoveOptions {
                    expected: Some(expected.clone()),
                    ..Default::default()
                },
            )
            .await;
    }
    let result = if let Some(cleanup) = &file.cleanup {
        let retiring = if result.is_ok() {
            cleanup.close().await
        } else {
            cleanup.remove(&Default::default()).await
        };
        combine_cleanup(result, retiring)
    } else {
        result
    };
    let release = file.release(&FuseReleaseOptions { discard: result.is_err() });
    combine_cleanup(result, release)
}

/// Ordinary streaming output applies backpressure per chunk and retains the
/// original file through every write. Cancellation stops a pending producer;
/// committed prefixes remain unless this operation owns exclusive cleanup.
/// Failed or dropped writes discard any payload still private to the handle.
pub fn write_fuse_file_stream<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &'a [u8],
    source: Box<dyn FuseByteSource + 'a>,
    options: &'a OpenFuseOutputOptions<'a>,
) -> FuseFuture<'a, ()> {
    Box::pin(async move {
        let mut output = FuseOutputStream::open(fs, path, options.clone()).await?;
        // Retire source resources before the handle if this future is dropped.
        let mut source = source;
        let mut cancel = options
            .resolution
            .operation
            .cancel
            .map(|token| Box::pin(token.cancelled()));
        let result: Result<(), String> = async {
            loop {
                let chunk = std::future::poll_fn(|cx| {
                    if let Err(error) = options.resolution.operation.check() {
                        return std::task::Poll::Ready(Err(error));
                    }
                    if cancel
                        .as_mut()
                        .is_some_and(|future| future.as_mut().poll(cx).is_ready())
                    {
                        return std::task::Poll::Ready(Err(String::from(
                            "ECANCELED: output cancelled",
                        )));
                    }
                    source.poll_next(cx).map(Ok)
                })
                .await?;
                let Some(chunk) = chunk else { break };
                output.push(&chunk?)?;
            }
            Ok(())
        }
        .await;
        let cleanup = std::future::poll_fn(|cx| {
            let closing = source.poll_close(cx);
            if let Err(error) = options.resolution.operation.check() {
                return std::task::Poll::Ready(Err(error));
            }
            if cancel
                .as_mut()
                .is_some_and(|future| future.as_mut().poll(cx).is_ready())
            {
                return std::task::Poll::Ready(Err("ECANCELED: output cancelled".into()));
            }
            closing
        })
        .await;
        let result = result.and(cleanup);
        drop(source);
        output.finish(result).await
    })
}
