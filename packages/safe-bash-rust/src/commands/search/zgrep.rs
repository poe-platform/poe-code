use super::{CommandInput, FuseFileSystem};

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
            // grep validates each batch before selecting any of its records.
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
            super::super::codecs::visit_gzip_member(remaining, *decoded_remaining, &mut |member| {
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

// gzip checks pattern sources in order, deferring regular files and regexes to grep.
pub(super) fn information_option(
    args: &[String],
    mut pattern_file: impl FnMut(&str) -> Result<(), String>,
) -> Result<Option<&'static str>, String> {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if arg == "--" {
            break;
        }
        if let Some(name) = arg.strip_prefix("--") {
            if !name.is_empty() && "help".starts_with(name) {
                return Ok(Some("--help"));
            }
            if !name.is_empty() && "version".starts_with(name) {
                return Ok(Some("--version"));
            }
            if name.starts_with("di")
                || name.starts_with("rec")
                || name.starts_with("exc")
                || name.starts_with("inc")
                || name.starts_with("nu")
            {
                return Err(format!("option {arg} is not supported by zgrep"));
            }
            if let Some(file) = name.strip_prefix("file=") {
                pattern_file(file)?;
            }
            if name == "file" {
                if let Some(file) = args.next() {
                    pattern_file(file)?;
                }
                continue;
            }
            if !name.contains('=')
                && (name.starts_with("binary-")
                    || name.starts_with("la")
                    || name.starts_with("ma")
                    || name.starts_with("reg"))
            {
                args.next();
            }
        } else if let Some(short) = arg.strip_prefix('-') {
            let mut flags = short.char_indices().peekable();
            while let Some((offset, flag)) = flags.next() {
                if matches!(flag, 'r' | 'R' | 'd' | 'z' | 'Z') {
                    return Err(format!("option -{flag} is not supported by zgrep"));
                }
                if flag == 'V' {
                    return Ok(Some("--version"));
                }
                if flag == 'f' {
                    if let Some(file) = short.get(offset + 1..).filter(|file| !file.is_empty()) {
                        pattern_file(file)?;
                    } else if let Some(file) = args.next() {
                        pattern_file(file)?;
                    }
                    break;
                }
                if "ABCDXdefm".contains(flag) {
                    if flags.peek().is_none() {
                        args.next();
                    }
                    break;
                }
                if !"0123456789EFGHIKLPRTUVZabchilnoqrsuvwxyz".contains(flag) {
                    break;
                }
            }
        }
    }
    Ok(None)
}
