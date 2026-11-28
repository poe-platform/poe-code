use super::{CommandInput, SafeBashFs};

pub(super) fn read(
    stdin: &mut CommandInput,
    path: &str,
    fs: &dyn SafeBashFs,
    input_remaining: &mut usize,
    decoded_remaining: &mut usize,
    consume: &mut dyn FnMut(&[u8]) -> bool,
) -> Result<(), String> {
    let mut bytes = Vec::new();
    let mut input_error = None;
    stdin.read_operand(path, "/", fs, false, |chunk| {
        if chunk.len() > *input_remaining {
            input_error = Some(fs.limit_error("maxInputBytes", fs.shell_limits().max_input_bytes));
            return false;
        }
        *input_remaining -= chunk.len();
        bytes.extend_from_slice(chunk);
        true
    })?;
    if let Some(error) = input_error {
        return Err(error);
    }
    let mut remaining = bytes.as_slice();
    while !remaining.is_empty() {
        if !remaining.starts_with(&[0x1f, 0x8b]) {
            if remaining.len() > *decoded_remaining {
                return Err(fs.limit_error("maxMemoryBytes", fs.shell_limits().max_memory_bytes));
            }
            *decoded_remaining -= remaining.len();
            consume(remaining);
            return Ok(());
        }
        let consumed =
            super::super::codecs::visit_gzip_member(remaining, *decoded_remaining, &mut |member| {
                *decoded_remaining -= member.len();
                consume(member)
            })
            .map_err(|error| {
                if error == "inflated data exceeds input limit" {
                    fs.limit_error("maxMemoryBytes", fs.shell_limits().max_memory_bytes)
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
