use crate::ExecutionBudget;
use crate::vfs::fuse::{FuseFileSystem, FuseOptions};
use crate::vfs::fuse_runtime::{
    FuseReadOptions, OpenedFuseFile, combine_cleanup, finish_open, read_resolved_fuse_file_stream,
    resolve_fuse_path, run_fuse_future,
};
use crate::vfs::{ChunkReader, VfsEntryKind, stream_string_to_bytes};
use std::collections::VecDeque;

/// Select a suffix only on a stable, seekable handle. Fallback keeps the same
/// resolved inode, even if its pathname changes while probing capabilities.
pub(super) fn open_input<'a>(
    path: &str,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    count: u64,
    delimiter: Option<u8>,
) -> Result<(ChunkReader<'a>, bool), String> {
    let options = FuseReadOptions {
        resolution: budget.fuse_path_options(path)?,
        chunk_size: Some(65536),
        ..Default::default()
    };
    let controls = &options.resolution.operation;
    let opening = (|| {
        let mut resolved =
            resolve_fuse_path(fs, &stream_string_to_bytes(path), &options.resolution)?;
        let stat = &resolved.entry.stat.metadata;
        if stat.kind == VfsEntryKind::File && stat.mode & 0o170000 == 0o100000 {
            controls.check()?;
            match run_fuse_future(fs.open_snapshot(resolved.entry.ino, controls)) {
                Ok(fh) => {
                    let admission = (|| {
                        controls.check()?;
                        let info = fs.file_info(resolved.entry.ino, fh, controls);
                        controls.check()?;
                        match info {
                            Ok(info) => Ok(info.seekable),
                            Err(error) if error.starts_with("ENOTSUP:") => Ok(false),
                            Err(error) => Err(error),
                        }
                    })();
                    if matches!(admission, Ok(true)) {
                        return finish_open(fs, resolved, fh, controls).map(Ok);
                    }
                    let release = fs.release(resolved.entry.ino, fh, &Default::default());
                    if let Err(error) = combine_cleanup(admission, release) {
                        return combine_cleanup(Err(error), resolved.forget());
                    }
                }
                Err(error) if error.starts_with("ENOTSUP:") => {}
                Err(error) => return combine_cleanup(Err(error), resolved.forget()),
            }
        }
        run_fuse_future(read_resolved_fuse_file_stream(fs, resolved, &options)).map(Err)
    })()
    .map_err(|error| super::stream_file_error(error, "stat", path))?;
    match opening {
        Ok(file) => Ok((
            suffix_reader(fs, file, budget, count, delimiter, controls.clone()),
            true,
        )),
        Err(stream) => super::record_reader(stream, budget, path.to_owned(), true)
            .map(|reader| (reader, false)),
    }
}

fn read_block(
    fs: &dyn FuseFileSystem,
    file: &OpenedFuseFile<'_>,
    position: u64,
    length: usize,
    controls: &FuseOptions<'_>,
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    let mut block = Vec::with_capacity(length);
    while block.len() < length {
        budget.check_cancelled()?;
        controls.check()?;
        let bytes = fs.read(
            file.path.entry.ino,
            file.fh,
            position + block.len() as u64,
            length - block.len(),
            controls,
        )?;
        controls.check()?;
        if bytes.is_empty() || bytes.len() > length - block.len() {
            return Err("EIO: invalid snapshot read length".into());
        }
        block.extend_from_slice(&bytes);
    }
    Ok(block)
}

fn suffix_reader<'a>(
    fs: &'a dyn FuseFileSystem,
    mut file: OpenedFuseFile<'a>,
    budget: &'a ExecutionBudget,
    count: u64,
    delimiter: Option<u8>,
    controls: FuseOptions<'a>,
) -> ChunkReader<'a> {
    let size = file.path.entry.stat.metadata.size;
    let mut position = size.saturating_sub(count);
    let mut pending = VecDeque::new();
    let mut scanned = false;
    let mut available = budget.limits.max_input_bytes;
    Box::new(move |chunk| {
        let reading = (|| {
            budget.check_cancelled()?;
            controls.check()?;
            let read = |offset, length: usize, available: &mut usize| {
                if length == 0 {
                    return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    )));
                }
                let bytes = read_block(fs, &file, offset, length, &controls, budget)?;
                *available -= bytes.len();
                Ok(bytes)
            };
            if let Some(delimiter) = delimiter {
                if !scanned {
                    let mut end = size;
                    let mut remaining = count;
                    while end != 0 {
                        // Keep scan blocks: each payload byte is read and charged
                        // once, including short reads and the output itself.
                        let length = end.min(65536).min(available as u64) as usize;
                        let start = end - length as u64;
                        let mut block = read(start, length, &mut available)?;
                        let mut boundary = None;
                        for index in (0..block.len()).rev() {
                            if block[index] == delimiter && start + index as u64 != size - 1 {
                                remaining -= 1;
                                if remaining == 0 {
                                    boundary = Some(index + 1);
                                    break;
                                }
                            }
                        }
                        if let Some(offset) = boundary {
                            block.drain(..offset);
                        }
                        if !block.is_empty() {
                            pending.push_front(block);
                        }
                        if boundary.is_some() {
                            break;
                        }
                        end = start;
                    }
                    scanned = true;
                }
                *chunk = pending.pop_front().unwrap_or_default();
            } else if position < size {
                let length = (size - position).min(65536).min(available as u64) as usize;
                *chunk = read(position, length, &mut available)?;
                position += chunk.len() as u64;
            } else {
                chunk.clear();
            }
            Ok(())
        })();
        if reading.is_err() || chunk.is_empty() {
            combine_cleanup(reading, file.release(&Default::default()))
        } else {
            reading
        }
    })
}
