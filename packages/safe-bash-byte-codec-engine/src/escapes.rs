#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ShellMode {
    Quote,
    Parameter,
}

#[derive(Clone, Copy, Default)]
pub struct Options {
    pub zero_octal: bool,
    pub bare_octal: bool,
    pub unicode: Option<bool>,
    pub literal: bool,
    pub external_echo: bool,
    pub shell: Option<ShellMode>,
}

pub struct Escaped {
    pub bytes: Vec<u8>,
    pub warnings: Vec<u8>,
    pub read: usize,
    pub stop: bool,
}

fn digits(input: &[u8], mut offset: usize, radix: u32, maximum: usize) -> (usize, u32) {
    let end = input.len().min(offset + maximum);
    let mut value = 0;
    while offset < end {
        let digit = match input[offset] {
            b'0'..=b'9' => u32::from(input[offset] - b'0'),
            b'a'..=b'f' => u32::from(input[offset] - b'a' + 10),
            b'A'..=b'F' => u32::from(input[offset] - b'A' + 10),
            _ => break,
        };
        if digit >= radix {
            break;
        }
        value = value * radix + digit;
        offset += 1;
    }
    (offset, value)
}

// A work boundary ends after the current escape, which needs at most ten bytes.
// Bounded callers supply ten lookahead bytes after their requested work piece.
pub fn decode(input: &[u8], limit: usize, options: Options) -> Escaped {
    let mut result = Escaped {
        bytes: Vec::with_capacity(input.len().min(limit)),
        warnings: Vec::new(),
        read: 0,
        stop: false,
    };
    while result.read < input.len() && result.read < limit {
        let start = result.read;
        let first = input[start];
        result.read += 1;
        if first != b'\\' || result.read == input.len() {
            if first == 0 && options.shell.is_some() {
                result.stop = true;
                break;
            }
            result.bytes.push(first);
            continue;
        }
        let next = input[result.read];
        result.read += 1;
        if next == b'c' && !options.literal && options.shell.is_none() {
            result.stop = true;
            break;
        }
        let control = match next {
            b'a' => Some(7),
            b'b' => Some(8),
            b'e' => Some(27),
            b'E' if !options.external_echo => Some(27),
            b'f' => Some(12),
            b'n' => Some(10),
            b'r' => Some(13),
            b't' => Some(9),
            b'v' => Some(11),
            b'\\' => Some(92),
            b'\'' | b'"' | b'?' if options.literal || options.shell.is_some() => Some(next),
            b'c' if options.shell.is_some() && result.read < input.len() => {
                let byte = input[result.read];
                result.read += 1;
                if options.shell == Some(ShellMode::Quote)
                    && byte == b'\\'
                    && input.get(result.read) == Some(&b'\\')
                {
                    result.read += 1;
                }
                Some(if byte == b'?' { 127 } else { byte & 31 })
            }
            _ => None,
        };
        let octal = (b'0'..=b'7').contains(&next)
            && (!options.zero_octal || options.bare_octal || next == b'0');
        let value = if let Some(byte) = control {
            Some(u32::from(byte))
        } else if octal {
            let offset = start
                + if options.zero_octal && next == b'0' {
                    2
                } else {
                    1
                };
            let (end, value) = digits(input, offset, 8, 3);
            result.read = end;
            Some(value & 255)
        } else if next == b'x' || options.unicode.is_some() && matches!(next, b'u' | b'U') {
            let maximum = if next == b'x' {
                2
            } else if next == b'u' {
                4
            } else {
                8
            };
            let (end, value) = digits(input, result.read, 16, maximum);
            if end == result.read {
                if options.unicode.is_some() {
                    result.warnings.push(next);
                }
                None
            } else {
                result.read = end;
                if next != b'x' && value >= 0x80000000 {
                    continue;
                }
                if next != b'x' && value > 127 && options.unicode == Some(false) {
                    let text = if value <= 0xffff {
                        format!("\\u{value:04X}")
                    } else {
                        format!("\\U{value:08X}")
                    };
                    result.bytes.extend_from_slice(text.as_bytes());
                    continue;
                }
                if next == b'x' {
                    Some(value)
                } else {
                    // GNU wide values include surrogate and five/six-byte encodings.
                    if value >= 128 {
                        let length = if value < 0x800 {
                            2
                        } else if value < 0x10000 {
                            3
                        } else if value < 0x200000 {
                            4
                        } else if value < 0x4000000 {
                            5
                        } else {
                            6
                        };
                        let mut bytes = [0; 6];
                        let mut point = value;
                        for position in (1..length).rev() {
                            bytes[position] = 128 | (point & 63) as u8;
                            point >>= 6;
                        }
                        bytes[0] = (255 << (8 - length)) | point as u8;
                        result.bytes.extend_from_slice(&bytes[..length]);
                        continue;
                    }
                    Some(value)
                }
            }
        } else {
            None
        };
        if let Some(value) = value {
            if value == 0 && options.shell.is_some() {
                result.stop = true;
                break;
            }
            result.bytes.push(value as u8);
        } else {
            result.bytes.extend_from_slice(&[b'\\', next]);
        }
    }
    result
}
