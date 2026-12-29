use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
use crate::vfs::path::absolute_operand;
use crate::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use crate::{ExecutionBudget, ShellLimits};

pub(super) fn expand(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<Vec<String>, String> {
    #[allow(clippy::unnecessary_to_owned, reason = "Response-file frames also own their token iterators.")]
    let mut stack = vec![(String::new(), args.to_vec().into_iter())];
    let mut result = Vec::new();
    let mut files = 0;
    let mut bytes = 0;
    let mut fields = 0;
    while let Some((_, pending)) = stack.last_mut() {
        budget.check_cancelled()?;
        let Some(arg) = pending.next() else {
            stack.pop();
            continue;
        };
        if let Some(name) = arg.strip_prefix('@').filter(|name| !name.is_empty()) {
            files += 1;
            // libiberty caps response-file attempts at 2000. Keep a separate
            // depth bound, and avoid using the Rust call stack for nesting.
            if files > 2000 || stack.len() > 64 {
                return Err("too many nested response files".into());
            }
            let path = absolute_operand(cwd, name);
            if stack.iter().any(|(active, _)| active == &path) {
                return Err(format!("recursive response file '{name}'"));
            }
            let (limit_name, limit) =
                if budget.limits.max_input_bytes <= budget.limits.max_expansion_bytes {
                    ("maxInputBytes", budget.limits.max_input_bytes)
                } else {
                    ("maxExpansionBytes", budget.limits.max_expansion_bytes)
                };
            let options = FuseReadOptions {
                resolution: budget.fuse_path_options(&path)?,
                chunk_size: Some(64 * 1024),
                max_bytes: Some(limit.saturating_sub(bytes)),
                ..Default::default()
            };
            let read = (|| {
                let stream = run_fuse_future(read_fuse_file_stream(
                    fs,
                    &stream_string_to_bytes(&path),
                    &options,
                ))?;
                let mut data = Vec::new();
                for chunk in stream {
                    let chunk = chunk?;
                    // Charge completed chunks even if a later read fails.
                    bytes += chunk.len();
                    budget.check_cancelled()?;
                    data.try_reserve(chunk.len())
                        .map_err(|_| "ENOSPC: insufficient memory for response file")?;
                    data.extend_from_slice(&chunk);
                }
                Ok::<_, String>(data)
            })();
            match read {
                Ok(data) => {
                    let tokens = tokenize(&data, &mut fields, budget)?;
                    stack.push((path, tokens.into_iter()));
                    continue;
                }
                Err(error) => {
                    budget.check_cancelled()?;
                    if error.starts_with("EFBIG:") {
                        return Err(
                            budget.record_exceeded(ShellLimits::limit_error(limit_name, limit))
                        );
                    }
                    // Like expandargv, leave unreadable @files as literal operands.
                }
            }
        }
        result.push(arg);
    }
    Ok(result)
}

fn tokenize(
    data: &[u8],
    fields: &mut usize,
    budget: &ExecutionBudget,
) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut index = 0;
    while index < data.len() && data[index] != 0 {
        budget.check_cancelled()?;
        if matches!(data[index], b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) {
            index += 1;
            continue;
        }
        *fields += 1;
        if *fields > budget.limits.max_expansion_fields {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxExpansionFields",
                budget.limits.max_expansion_fields,
            )));
        }
        let mut token = Vec::new();
        let mut quote = None;
        let mut escaped = false;
        while index < data.len() && data[index] != 0 {
            budget.check_cancelled()?;
            let byte = data[index];
            index += 1;
            if escaped {
                token.push(byte);
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if let Some(delimiter) = quote {
                if byte == delimiter {
                    quote = None;
                } else {
                    token.push(byte);
                }
            } else if matches!(byte, b'\'' | b'"') {
                quote = Some(byte);
            } else if matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) {
                break;
            } else {
                token.push(byte);
            }
        }
        args.push(bytes_to_stream_string(&token));
    }
    Ok(args)
}
