use crate::{Status, base::Decoder};

/// Decode one PEM envelope, retaining its label for the caller's key-type checks.
pub fn decode(input: &[u8]) -> Result<(&str, Vec<u8>), &'static str> {
    let text = std::str::from_utf8(input)
        .map_err(|_| "invalid PEM input")?
        .trim_matches(|character: char| character.is_whitespace() || character == '\u{feff}');
    let mut lines = text.lines();
    let label = lines
        .next()
        .and_then(|line| line.trim_end().strip_prefix("-----BEGIN "))
        .and_then(|line| line.strip_suffix("-----"))
        .ok_or("invalid PEM input")?;
    if label.is_empty()
        || label.trim() != label
        || !label
            .bytes()
            .all(|byte| byte.is_ascii_graphic() || byte == b' ')
    {
        return Err("invalid PEM input");
    }
    let footer = lines.next_back().ok_or("invalid PEM input")?;
    if footer.trim_end() != format!("-----END {label}-----") {
        return Err("invalid PEM input");
    }
    let mut encoded: Vec<u8> = lines
        .flat_map(str::bytes)
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    let mut bytes = vec![0; encoded.len()];
    let valid_symbols = encoded.iter().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'-' | b'_' | b'=')
    });
    let valid_padding =
        encoded
            .iter()
            .position(|&byte| byte == b'=')
            .map_or(encoded.len() % 4 != 1, |index| {
                encoded.len().is_multiple_of(4)
                    && encoded.len() - index <= 2
                    && encoded[index..].iter().all(|&byte| byte == b'=')
            });
    // Existing key readers accept URL symbols and nonzero unused trailing bits.
    // Validate the alphabet/padding here while sharing their decoding semantics.
    let step = Decoder::base64_permissive().push(&encoded, &mut bytes, true);
    for byte in &mut encoded {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    if !valid_symbols || !valid_padding || step.status != Status::End || step.read != encoded.len()
    {
        for byte in &mut bytes {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
        return Err("invalid PEM input");
    }
    bytes.truncate(step.written);
    Ok((label, bytes))
}
