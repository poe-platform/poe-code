//! Retain the operand while selecting PNG metadata chunks. The returned bytes
//! are for inspection only: compressed pixels are deliberately absent.
use crate::ExecutionBudget;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::{combine_cleanup, open_fuse_file, run_fuse_future};

pub(super) fn read_operand(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<(Vec<u8>, usize), String> {
    let options = budget.fuse_path_options(path)?;
    let mut file = run_fuse_future(open_fuse_file(
        fs,
        &crate::vfs::stream_string_to_bytes(path),
        &FuseOpenOptions {
            access: FuseAccess::Read,
            synchronization: None,
            write_operation: None,
            special: None,
        },
        &options,
    ))?;
    let result = (|| {
        let stat = &file.path.entry.stat.metadata;
        if stat.kind == crate::vfs::VfsEntryKind::Directory {
            return Err("EISDIR: illegal operation on a directory".into());
        }
        let regular = stat.mode & 0o170000 == 0o100000;
        let size = stat.size;
        let info = match fs.file_info(file.path.entry.ino, file.fh, &options.operation) {
            Ok(info) => Some(info),
            Err(error) if error.starts_with("ENOTSUP:") => None,
            Err(error) => return Err(error),
        };
        let mut remaining = budget.limits.max_input_bytes;
        let memory = budget.alloc_guard.scope();
        let mut window_charge = None;
        let mut window = Vec::new();
        let mut window_at = 0u64;
        let mut read = |at: u64, len: usize, ahead: bool| -> Result<Vec<u8>, String> {
            options.operation.check()?;
            let cached = at
                .checked_sub(window_at)
                .and_then(|offset| usize::try_from(offset).ok())
                .and_then(|offset| window.get(offset..))
                .unwrap_or(&[]);
            let cached_len = cached.len().min(len);
            if len - cached_len > remaining {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxInputBytes",
                    budget.limits.max_input_bytes,
                )));
            }
            let mut bytes = Vec::new();
            bytes
                .try_reserve_exact(len)
                .map_err(|_| "PNG metadata allocation failed")?;
            bytes.extend_from_slice(&cached[..cached_len]);
            while bytes.len() < len {
                options.operation.check()?;
                window = Vec::new();
                window_charge.take();
                let offset = at + bytes.len() as u64;
                let needed = len - bytes.len();
                let mut maximum = needed.min(4096);
                // Only speculate when even the whole unread suffix fits the
                // input allowance. Tight budgets retain the exact-read path.
                // Start after ancillary chunks, never before ordinary IDAT.
                let available = size.saturating_sub(offset);
                let batch = available.min(4096) as usize;
                let charge = if ahead
                    && available <= remaining as u64
                    && batch > maximum
                    && batch <= memory.remaining_bytes()
                {
                    maximum = batch;
                    Some(memory.reserve_temporary(maximum)?)
                } else {
                    None
                };
                let part = fs.read(
                    file.path.entry.ino,
                    file.fh,
                    offset,
                    maximum,
                    &options.operation,
                )?;
                options.operation.check()?;
                if part.len() > maximum {
                    return Err("EIO: provider exceeded requested read size".into());
                }
                if part.is_empty() {
                    break;
                }
                remaining -= part.len();
                bytes.extend_from_slice(&part[..part.len().min(needed)]);
                if part.len() > needed {
                    window_at = offset;
                    window = part;
                    window_charge = charge;
                }
            }
            Ok(bytes)
        };
        let mut bytes = read(0, if regular { size.min(8) as usize } else { 8 }, false)?;
        if !regular || !info.is_some_and(|info| info.seekable) || bytes != b"\x89PNG\r\n\x1a\n" {
            // Other formats and sequential inputs keep their normal collection
            // behavior, using the same handle that supplied the signature.
            loop {
                let at = bytes.len() as u64;
                let len = if regular {
                    size.saturating_sub(at).min(4096) as usize
                } else {
                    4096
                };
                if len == 0 {
                    break;
                }
                let part = read(at, len, false)?;
                let ended = part.len() < len;
                bytes.extend_from_slice(&part);
                if ended {
                    break;
                }
            }
            let size = bytes.len();
            return Ok((bytes, size));
        }
        let mut at = 8u64;
        let mut image_data = false;
        let mut batch_headers = false;
        loop {
            if size.saturating_sub(at) < 12 {
                return Err("Truncated PNG chunk".into());
            }
            let header = read(at, 8, batch_headers)?;
            if header.len() != 8 {
                return Err("Truncated PNG chunk".into());
            }
            let len = u32::from_be_bytes(header[..4].try_into().unwrap());
            let kind = &header[4..];
            batch_headers = kind[0] & 32 != 0;
            let end = at
                .checked_add(u64::from(len) + 12)
                .filter(|&end| end <= size)
                .ok_or("Truncated PNG chunk")?;
            if at == 8 && (kind != b"IHDR" || len != 13) {
                return Err("PNG must start with a 13-byte IHDR chunk".into());
            }
            let keep = match kind {
                b"IDAT" => {
                    image_data = true;
                    false
                }
                b"tRNS" => !image_data,
                b"IHDR" | b"PLTE" | b"pHYs" | b"eXIf" | b"IEND" => true,
                _ if kind[0] & 32 == 0 => return Err("Unsupported PNG critical chunk".into()),
                _ => false,
            };
            if keep {
                let len =
                    usize::try_from(u64::from(len) + 4).map_err(|_| "PNG chunk length overflow")?;
                let data = read(at + 8, len, false)?;
                if data.len() != len {
                    return Err("Truncated PNG chunk".into());
                }
                bytes.extend_from_slice(&header);
                bytes.extend_from_slice(&data);
            }
            at = end;
            if kind == b"IEND" {
                break;
            }
        }
        // Use the existing metadata CRC rules, without asking the pixel decoder
        // to validate or inflate IDAT. Never accept its permissive error fallback.
        let header = terminal_png_rust::image_header::Png::read(&bytes, |_| Ok(()))?;
        let ihdr = header.ihdr.ok_or("Invalid PNG header")?;
        let width = u32::from_be_bytes(ihdr[..4].try_into().unwrap());
        let height = u32::from_be_bytes(ihdr[4..8].try_into().unwrap());
        let valid_depth = match ihdr[9] {
            0 => matches!(ihdr[8], 1 | 2 | 4 | 8 | 16),
            2 | 4 | 6 => matches!(ihdr[8], 8 | 16),
            3 => matches!(ihdr[8], 1 | 2 | 4 | 8),
            _ => false,
        };
        if width == 0
            || height == 0
            || width > i32::MAX as u32
            || height > i32::MAX as u32
            || !valid_depth
            || !matches!(&ihdr[10..], [0, 0, 0 | 1])
        {
            return Err("Invalid PNG header".into());
        }
        if !image_data || header.truncated {
            return Err("Truncated PNG image data".into());
        }
        if ihdr[9] == 3 && header.palette.is_empty() {
            return Err("Missing PNG palette".into());
        }
        // Older command outputs append marker records after IEND. Do not scan
        // compressed pixels for those records, but preserve the actual suffix.
        let tail_len = usize::try_from(size - at).map_err(|_| "PNG suffix length overflow")?;
        if tail_len != 0 {
            let tail = read(at, tail_len, false)?;
            if tail.len() != tail_len {
                return Err("Truncated PNG suffix".into());
            }
            bytes.extend_from_slice(&tail);
        }
        Ok((
            bytes,
            usize::try_from(size).map_err(|_| "PNG file size overflow")?,
        ))
    })();
    combine_cleanup(result, file.release(&Default::default()))
}
