fn digit(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        b'=' => Some(0),
        _ => None,
    }
}

fn block(input: &[u8], output: &mut Vec<u8>) -> Option<()> {
    if !input.len().is_multiple_of(4) {
        return None;
    }
    for group in input.as_chunks::<4>().0 {
        let bits = (u32::from(digit(group[0])?) << 18)
            | (u32::from(digit(group[1])?) << 12)
            | (u32::from(digit(group[2])?) << 6)
            | u32::from(digit(group[3])?);
        output.extend_from_slice(&bits.to_be_bytes()[1..]);
    }
    Some(())
}

// EVP_DecodeUpdate buffers incomplete groups and only emits them when the
// pending length is divisible by four (or reaches its 64-character buffer).
fn update(pending: &mut Vec<u8>, input: &[u8]) -> (i8, Vec<u8>) {
    let mut output = Vec::new();
    let mut padding = pending.iter().rev().take_while(|&&b| b == b'=').count();
    let mut end = false;
    for &byte in input {
        match byte {
            b'=' => padding += 1,
            b' ' | b'\t' | b'\r' | b'\n' => continue,
            b'-' => {
                end = true;
                break;
            }
            _ if digit(byte).is_none() || padding > 0 => return (-1, output),
            _ => {}
        }
        if padding > 2 {
            return (-1, output);
        }
        pending.push(byte);
        if pending.len() == 64 {
            block(pending, &mut output).expect("validated base64 block");
            output.truncate(output.len() - padding);
            pending.clear();
        }
    }
    if !pending.is_empty() {
        if pending.len().is_multiple_of(4) {
            block(pending, &mut output).expect("validated base64 block");
            output.truncate(output.len() - padding);
            pending.clear();
        } else if end {
            return (-1, output);
        }
    }
    (
        if end || (pending.is_empty() && padding > 0) {
            0
        } else {
            1
        },
        output,
    )
}

/// OpenSSL 3's Base64 BIO: malformed input ends decoding without a diagnostic.
/// The 1024-byte input blocks matter: an invalid block discards its output but
/// retains bytes returned by earlier blocks. `-A` uses DecodeBlock instead of
/// the line-oriented DecodeUpdate path and ignores an incomplete final group.
pub fn decode(input: &[u8], no_newline: bool) -> Vec<u8> {
    let mut output = Vec::new();
    if no_newline {
        for chunk in input.chunks(1024) {
            let consumed = chunk.len() / 4 * 4;
            let mut encoded = &chunk[..consumed];
            while encoded.first().is_some_and(|b| matches!(b, b' ' | b'\t')) {
                encoded = &encoded[1..];
            }
            while encoded.len() > 3
                && matches!(encoded.last(), Some(b' ' | b'\t' | b'\r' | b'\n' | b'-'))
            {
                encoded = &encoded[..encoded.len() - 1];
            }
            let mut decoded = Vec::new();
            if block(encoded, &mut decoded).is_none() {
                break;
            }
            let padding = chunk[..consumed]
                .iter()
                .rev()
                .take(2)
                .take_while(|&&b| b == b'=')
                .count();
            decoded.truncate(decoded.len().saturating_sub(padding));
            if decoded.is_empty() {
                break;
            }
            output.extend_from_slice(&decoded);
        }
        return output;
    }

    // Skip initial invalid lines and lines longer than the BIO's input buffer.
    // Even a valid unterminated first line is ignored in default line mode.
    let mut offset = 0;
    let mut long_line = false;
    let (start, first_end) = 'scan: loop {
        let end = (offset + 1024).min(input.len());
        let mut line = offset;
        for position in offset..end {
            if input[position] != b'\n' {
                continue;
            }
            if long_line {
                long_line = false;
            } else {
                let (status, decoded) = update(&mut Vec::new(), &input[line..=position]);
                if status > 0 || !decoded.is_empty() {
                    break 'scan (line, end);
                }
            }
            line = position + 1;
        }
        if end == input.len() {
            return output;
        }
        if line == offset {
            long_line = true;
            offset = end;
        } else {
            offset = line;
        }
    };
    let mut pending = Vec::with_capacity(64);
    let mut start = start;
    let mut end = first_end;
    loop {
        let (status, decoded) = update(&mut pending, &input[start..end]);
        if status < 0 {
            break;
        }
        output.extend_from_slice(&decoded);
        if status == 0 || end == input.len() {
            break;
        }
        start = end;
        end = (end + 1024).min(input.len());
    }
    output
}

#[cfg(test)]
mod tests {
    use super::decode;

    #[test]
    fn bio_input_boundaries_retain_only_completed_output() {
        // Recorded with OpenSSL 3.0.13; no reference executable is needed here.
        assert_eq!(
            decode(format!("{}\n", "A".repeat(1023)).as_bytes(), false),
            vec![0; 720]
        );
        assert!(decode(format!("{}\n", "A".repeat(1024)).as_bytes(), false).is_empty());
        assert_eq!(
            decode(format!("{}\nYWJj\n", "!".repeat(1024)).as_bytes(), false),
            b"abc"
        );
        let valid = "YWJj\n".repeat(205);
        assert_eq!(
            decode(format!("{valid}!\n").as_bytes(), false),
            b"abc".repeat(205)
        );
        assert_eq!(
            decode(format!("{}!", "YWJj".repeat(256)).as_bytes(), true),
            b"abc".repeat(256)
        );
    }
}
