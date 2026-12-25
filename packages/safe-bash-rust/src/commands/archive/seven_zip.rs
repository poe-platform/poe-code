use super::{ZipInput, err_out};
use crate::commands::codecs::zip_directory;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{resolve_fuse_path, run_fuse_future};
use crate::{ExecutionBudget, ShellLimits};
use std::borrow::Cow;
use std::future::{Future, poll_fn};
use std::pin::pin;

pub(super) fn run(
    command: &str,
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut archive = None;
    let mut stdout = false;
    let mut valid = args.first().is_some_and(|arg| arg == "x");
    for arg in args.iter().skip(1) {
        if arg == "-so" && !stdout {
            stdout = true;
        } else if !arg.starts_with('-') && archive.is_none() {
            archive = Some(arg);
        } else {
            valid = false;
        }
    }
    if !valid || !stdout || archive.is_none() {
        return err_out(
            &format!(
                "{command}: unsupported arguments; supported profile: 7zz x -so ARCHIVE.zip\n"
            ),
            7,
        );
    }
    let result = (|| -> Result<String, String> {
        budget.check_cancelled()?;
        let path = crate::vfs::path::absolute_operand(cwd, archive.unwrap());
        let resolved = resolve_fuse_path(
            fs,
            &crate::vfs::stream_string_to_bytes(&path),
            &budget.fuse_path_options(&path)?,
        )?;
        let stat = &resolved.entry.stat.metadata;
        if stat.mode & 0o170000 != 0o100000 {
            return Err("ZIP input must be a regular file".into());
        }
        if stat.size > budget.limits.max_input_bytes as u64 {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        let memory = budget.alloc_guard.scope();
        // Covers retained input, directory records (minimum 46 wire bytes),
        // decoded names, span indexes, and temporary range reads.
        memory.reserve((stat.size as usize).saturating_mul(16))?;
        let input = ZipInput::open(fs, budget, &path, stat)?;
        let (members, _) = zip_directory(input.len(), |range| {
            budget.check_cancelled()?;
            input.read(range)
        })?;
        input.validate()?;
        let mut total = 0usize;
        for member in &members {
            budget.check_cancelled()?;
            if !matches!(member.method, 0 | 8) {
                return Err(
                    "unsupported ZIP compression method; supported methods: store, deflate".into(),
                );
            }
            let flags = input.read(member.local_start + 6..member.local_start + 8)?;
            if flags[0] & 1 != 0 {
                return Err("encrypted ZIP extraction is unsupported".into());
            }
            if member.typeflag != b'5' {
                total = total.saturating_add(member.size);
            }
            if total > budget.remaining_output_bytes() {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
        }
        // The shell represents arbitrary bytes with up to four UTF-8 bytes.
        memory.reserve(total.saturating_mul(4))?;
        let mut output = String::new();
        output
            .try_reserve_exact(total.saturating_mul(4))
            .map_err(|_| "insufficient memory for ZIP output")?;
        for member in &members {
            budget.check_cancelled()?;
            if member.typeflag == b'5' {
                continue;
            }
            // Decoded member plus stream conversion, and bounded inflate workspace.
            let _decoded = memory
                .reserve_temporary(member.size.saturating_mul(5).saturating_add(256 * 1024))?;
            let payload = input.read(member.payload.clone())?;
            let bytes = if member.method == 0 {
                payload
            } else {
                let mut future = pin!(terminal_png_rust::inflate::inflate_raw_bounded_async(
                    &payload,
                    member.size
                ));
                let (bytes, consumed) = run_fuse_future(poll_fn(|cx| {
                    budget.check_cancelled()?;
                    future.as_mut().poll(cx)
                }))?;
                if consumed != payload.len() {
                    return Err("ZIP trailing compressed data".into());
                }
                Cow::Owned(bytes)
            };
            budget.check_cancelled()?;
            if bytes.len() != member.size {
                return Err("ZIP uncompressed size mismatch".into());
            }
            let mut crc = 0;
            for chunk in bytes.chunks(65536) {
                budget.check_cancelled()?;
                crc = safe_bash_checksum_engine::crc32(chunk, crc);
                output.push_str(&crate::vfs::bytes_to_stream_string(chunk));
            }
            if crc != member.crc {
                return Err("ZIP CRC32 mismatch".into());
            }
            input.validate()?;
        }
        Ok(output)
    })();
    match result {
        Ok(stdout) => BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        },
        Err(error) => err_out(&format!("{command}: {error}\n"), 2),
    }
}
