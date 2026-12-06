use mcp_protocol_rust::unicode::general_category;

fn unit(bytes: &[u8], utf8: bool) -> (usize, bool) {
    let first = bytes[0];
    if first < 128 {
        return (1, (32..127).contains(&first));
    }
    if utf8
        && let Some((size, point)) = crate::multibyte::decode(bytes)
        && let Some(character) = char::from_u32(point)
    {
        return (size, !matches!(general_category(character), "Cc" | "Cn" | "Zl" | "Zp"));
    }
    (1, false)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum QuoteStyle {
    Backslash,
    Single,
    Double,
    Key,
}

pub struct Quoter {
    utf8: bool,
    style: QuoteStyle,
    ansi: bool,
    started: bool,
    previous: Option<u8>,
}

impl Quoter {
    pub fn new(utf8: bool, style: QuoteStyle) -> Self {
        Self {
            utf8,
            style,
            ansi: false,
            started: false,
            previous: None,
        }
    }

    // Each call processes at most 1024 bytes plus one complete UTF-8 unit.
    // Callers supply four lookahead bytes so a transfer never splits a unit.
    pub fn scan(&mut self, bytes: &[u8]) -> usize {
        let mut offset = 0;
        while offset < bytes.len() && offset < 1024 {
            let (size, printable) = unit(&bytes[offset..], self.utf8);
            self.ansi |= !printable;
            let first = bytes[offset];
            if self.style == QuoteStyle::Key
                && (b" \t\n\"'`$\\;|&()<>*?[]!^{}".contains(&first)
                    || first == b'#' && self.previous.is_none()
                    || first == b'~' && self.previous.is_none_or(|byte| matches!(byte, b'=' | b':')))
            {
                self.style = QuoteStyle::Double;
            }
            offset += size;
            self.previous = Some(bytes[offset - 1]);
        }
        offset
    }

    pub fn render(&mut self, bytes: &[u8], final_piece: bool) -> (usize, String) {
        let mut out = String::new();
        if !self.started {
            self.started = true;
            self.previous = None;
            if self.style == QuoteStyle::Key && final_piece && bytes == b"@" {
                self.style = QuoteStyle::Double;
            }
            if bytes.is_empty() && final_piece {
                return (
                    0,
                    if matches!(self.style, QuoteStyle::Double | QuoteStyle::Key) {
                        "\"\""
                    } else {
                        "''"
                    }
                    .into(),
                );
            }
            if self.style == QuoteStyle::Single && final_piece && bytes == b"'" {
                return (1, "\\'".into());
            }
            if self.ansi {
                out.push_str("$'");
            } else if self.style == QuoteStyle::Single {
                out.push('\'');
            } else if self.style == QuoteStyle::Double {
                out.push('"');
            }
        }
        let mut offset = 0;
        while offset < bytes.len() && offset < 1024 {
            let first = bytes[offset];
            let (size, printable) = unit(&bytes[offset..], self.utf8);
            if self.ansi && !printable {
                let control = if size == 1 {
                    match first {
                        7 => Some('a'),
                        8 => Some('b'),
                        9 => Some('t'),
                        10 => Some('n'),
                        11 => Some('v'),
                        12 => Some('f'),
                        13 => Some('r'),
                        27 => Some('E'),
                        _ => None,
                    }
                } else {
                    None
                };
                if let Some(control) = control {
                    out.push('\\');
                    out.push(control);
                } else {
                    for byte in &bytes[offset..offset + size] {
                        out.push('\\');
                        out.push(char::from(b'0' + (byte >> 6)));
                        out.push(char::from(b'0' + ((byte >> 3) & 7)));
                        out.push(char::from(b'0' + (byte & 7)));
                    }
                }
            } else {
                if self.ansi {
                    if matches!(first, b'\'' | b'\\') {
                        out.push('\\');
                    }
                } else if self.style == QuoteStyle::Single {
                    if first == b'\'' {
                        out.push_str("'\\'");
                    }
                } else if self.style == QuoteStyle::Double {
                    if matches!(first, b'"' | b'$' | b'\\' | b'`') {
                        out.push('\\');
                    }
                } else if self.style == QuoteStyle::Backslash {
                    let safe = size > 1
                        || first.is_ascii_alphanumeric()
                        || b"_./@%+=:-".contains(&first)
                        || first == b'#' && self.previous.is_some()
                        || first == b'~'
                            && self
                                .previous
                                .is_some_and(|byte| !matches!(byte, b':' | b'='));
                    if !safe {
                        out.push('\\');
                    }
                }
                out.push_str(std::str::from_utf8(&bytes[offset..offset + size]).unwrap());
            }
            offset += size;
            self.previous = Some(bytes[offset - 1]);
        }
        if final_piece && offset == bytes.len() {
            if self.ansi || self.style == QuoteStyle::Single {
                out.push('\'');
            } else if self.style == QuoteStyle::Double {
                out.push('"');
            }
        }
        (offset, out)
    }

    #[cfg(all(target_arch = "wasm32", feature = "wasm"))]
    pub fn rewind(&mut self) {
        self.started = false;
        self.previous = None;
    }
}

pub fn quote(bytes: &[u8], utf8: bool, style: QuoteStyle) -> String {
    let mut quoter = Quoter::new(utf8, style);
    let mut offset = 0;
    while offset < bytes.len() {
        offset += quoter.scan(&bytes[offset..]);
    }
    let mut output = String::new();
    offset = 0;
    loop {
        let (used, text) = quoter.render(&bytes[offset..], true);
        output.push_str(&text);
        offset += used;
        if offset == bytes.len() {
            return output;
        }
    }
}
