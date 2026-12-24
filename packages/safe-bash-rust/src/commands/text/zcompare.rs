use crate::ExecutionBudget;
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::path::absolute_operand;

const SUFFIXES: [&str; 8] = [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"];

pub(super) fn compressed_name(name: &str) -> bool {
    name == "-"
        || name.contains(".gz")
        || name.contains("-gz")
        || SUFFIXES.iter().any(|suffix| name.ends_with(suffix))
}

pub(super) fn read_pair(
    command: &str,
    files: &mut Vec<String>,
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<[Vec<u8>; 2], String> {
    let single = files.len() == 1;
    if single {
        let file = &files[0];
        let suffix = SUFFIXES
            .iter()
            .find(|suffix| file.ends_with(**suffix))
            .ok_or_else(|| format!("{command}: {file}: unknown compressed file extension\n"))?;
        files.push(file[..file.len() - suffix.len()].to_owned());
    }
    if files.len() != 2 {
        return Err(format!("{command}: expected one or two files\n"));
    }
    let mut input_remaining = budget.limits.max_input_bytes;
    let mut decoded_remaining = budget.limits.max_memory_bytes;
    let mut result = [Vec::new(), Vec::new()];
    for (index, file) in files.iter().enumerate() {
        budget.check_cancelled()?;
        // Both '-' operands refer to the same input, which must still be validated.
        if index == 1 && file == "-" && files[0] == "-" {
            if result[0].len() > decoded_remaining {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxMemoryBytes",
                    budget.limits.max_memory_bytes,
                )));
            }
            result[1] = result[0].clone();
            break;
        }
        let raw = if file == "-" {
            crate::vfs::stream_string_to_bytes(stdin)
        } else {
            super::super::collect_operand(fs, budget, &absolute_operand(cwd, file))
                .map_err(|error| format!("{command}: {file}: {error}\n"))?
        };
        if raw.len() > input_remaining {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        input_remaining -= raw.len();
        let decode = compressed_name(file) && !(single && index == 1);
        let strict = single && index == 0;
        let mut remaining = raw.as_slice();
        if strict && !remaining.starts_with(&[0x1f, 0x8b]) {
            return Err(format!("{command}: {file}: not in gzip format\n"));
        }
        while decode && remaining.starts_with(&[0x1f, 0x8b]) {
            budget.check_cancelled()?;
            let consumed = super::super::codecs::visit_gzip_member(
                remaining,
                decoded_remaining,
                &mut |member| {
                    result[index].extend_from_slice(member);
                    decoded_remaining -= member.len();
                    true
                },
            )
            .map_err(|error| {
                if error == "inflated data exceeds input limit" {
                    budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxMemoryBytes",
                        budget.limits.max_memory_bytes,
                    ))
                } else {
                    format!("{command}: {file}: {error}\n")
                }
            })?
            .expect("comparison collects complete gzip members");
            budget.check_cancelled()?;
            remaining = &remaining[consumed..];
            if strict && !remaining.is_empty() && !remaining.starts_with(&[0x1f, 0x8b]) {
                return Err(format!("{command}: {file}: not in gzip format\n"));
            }
        }
        if remaining.len() > decoded_remaining {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxMemoryBytes",
                budget.limits.max_memory_bytes,
            )));
        }
        decoded_remaining -= remaining.len();
        result[index].extend_from_slice(remaining);
    }
    budget.check_cancelled()?;
    Ok(result)
}
