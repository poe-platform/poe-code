use super::CommandInput;
use crate::vfs::fuse::FuseFileSystem;

pub(super) fn read(
    stdin: &mut CommandInput,
    path: &str,
    fs: &dyn FuseFileSystem,
    budget: &crate::ExecutionBudget,
    input_remaining: &mut usize,
    decoded_remaining: &mut usize,
    consume: &mut dyn FnMut(&[u8]) -> bool,
) -> Result<(), String> {
    let mut bytes = Vec::new();
    let mut plain = false;
    let mut input_error = None;
    stdin.read_operand(path, "/", fs, budget, false, |mut chunk| {
        if chunk.len() > *input_remaining {
            input_error = Some(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
            return false;
        }
        *input_remaining -= chunk.len();
        if !plain && bytes.len() < 2 {
            let prefix = (2 - bytes.len()).min(chunk.len());
            bytes.extend_from_slice(&chunk[..prefix]);
            chunk = &chunk[prefix..];
            if bytes.len() < 2 {
                return true;
            }
            plain = bytes != [0x1f, 0x8b];
        }
        if plain {
            // Match the decoded source's sniffed prefix and subsequent input chunks:
            // consumers validate each batch before processing its records.
            for part in [bytes.as_slice(), chunk] {
                if part.is_empty() {
                    continue;
                }
                if part.len() > *decoded_remaining {
                    input_error = Some(budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxMemoryBytes",
                        budget.limits.max_memory_bytes,
                    )));
                    return false;
                }
                *decoded_remaining -= part.len();
                if !consume(part) {
                    return false;
                }
            }
            bytes.clear();
        } else {
            bytes.extend_from_slice(chunk);
        }
        true
    })?;
    if let Some(error) = input_error {
        return Err(error);
    }
    if plain {
        return Ok(());
    }
    let mut remaining = bytes.as_slice();
    while !remaining.is_empty() {
        if !remaining.starts_with(&[0x1f, 0x8b]) {
            if remaining.len() > *decoded_remaining {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxMemoryBytes",
                    budget.limits.max_memory_bytes,
                )));
            }
            *decoded_remaining -= remaining.len();
            let (prefix, tail) = remaining.split_at(remaining.len().min(2));
            if consume(prefix) && !tail.is_empty() {
                consume(tail);
            }
            return Ok(());
        }
        let consumed =
            super::codecs::visit_gzip_member(remaining, *decoded_remaining, &mut |member| {
                // The TypeScript decoder yields at most 64 KiB per chunk.
                for chunk in member.chunks(65536) {
                    *decoded_remaining -= chunk.len();
                    if !consume(chunk) {
                        return false;
                    }
                }
                true
            })
            .map_err(|error| {
                if error == "inflated data exceeds input limit" {
                    budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxMemoryBytes",
                        budget.limits.max_memory_bytes,
                    ))
                } else {
                    error
                }
            })?;
        let Some(consumed) = consumed else {
            return Ok(());
        };
        remaining = &remaining[consumed..];
    }
    Ok(())
}
