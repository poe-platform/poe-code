// qpdf takes one argument per physical line. In particular, quotes, spaces
// and a leading @ in the file are literal parts of the argument.
use crate::vfs::{ VfsEntryKind};
use std::borrow::Cow;

pub(super) fn expand<'a>(
    args: &'a [String],
    cwd: &str,
    fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget,
) -> Result<(Cow<'a, [String]>, usize), String> {
    let limits = &budget.limits;
    let mut remaining = limits.max_input_bytes;
    if !args.iter().any(|arg| arg.starts_with('@')) {
        return Ok((Cow::Borrowed(args), remaining));
    }
    let mut result = Vec::new();
    let mut expansion_remaining = limits.max_expansion_bytes;
    let mut push = |arg: &str| -> Result<(), String> {
        expansion_remaining = expansion_remaining
            .checked_sub(arg.len() + 1)
            .ok_or_else(|| budget.record_exceeded(crate::ShellLimits::limit_error("maxExpansionBytes", limits.max_expansion_bytes)))?;
        if result.len() >= limits.max_expansion_fields {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxExpansionFields", limits.max_expansion_fields)));
        }
        result.push(arg.to_owned());
        Ok(())
    };
    for arg in args {
        let Some(file) = arg.strip_prefix('@') else {
            push(arg)?;
            continue;
        };
        let path = crate::vfs::path::absolute_operand(cwd, file);
        let missing = || format!("qpdf: cannot open {file}\n");
        let mut stream = crate::vfs::fuse_runtime::run_fuse_future(
            crate::vfs::fuse_runtime::read_fuse_file_stream(fs, &crate::vfs::stream_string_to_bytes(&path),
                &crate::vfs::fuse_runtime::FuseReadOptions {
                    resolution: budget.fuse_path_options(&path)?,
                    max_bytes: Some(remaining),
                    ..Default::default()
                })
        ).map_err(|e| {
            if e.starts_with("ECANCELED:") || e.starts_with("Execution aborted:") { e }
            else if e.starts_with("EFBIG:") {
                budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limits.max_input_bytes))
            } else { missing() }
        })?;
        let stat = &stream.stat().metadata;
        if stat.kind != VfsEntryKind::File || stat.mode & 0o170000 != 0o100000 {
            return Err(missing());
        }
        if stat.size > remaining as u64 {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limits.max_input_bytes)));
        }
        let mut pending = vec![];
        let mut first = true;
        let mut accept = |bytes: &[u8]| -> Result<(), String> {
            let bytes = if first {
                first = false;
                bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes)
            } else {
                bytes
            };
            let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
            if !bytes.is_empty() {
                push(&String::from_utf8_lossy(bytes))?
            }
            Ok(())
        };
        for chunk in &mut stream {
            let chunk = chunk?;
            remaining = remaining
                .checked_sub(chunk.len())
                .ok_or_else(|| budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limits.max_input_bytes)))?;
            for part in chunk.split_inclusive(|&c| c == b'\n') {
                if let Some(line) = part.strip_suffix(b"\n") {
                    if pending.is_empty() {
                        accept(line)?
                    } else {
                        pending.extend_from_slice(line);
                        accept(&pending)?;
                        pending.clear()
                    }
                } else {
                    pending.extend_from_slice(part)
                }
            }
        }
        stream.close()?;
        accept(&pending)?;
    }
    Ok((Cow::Owned(result), remaining))
}
