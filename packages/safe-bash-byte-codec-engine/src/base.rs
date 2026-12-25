use crate::{Status, Step};

/// GNU-compatible base decoding with bounded quantum and output state.
pub struct Decoder {
    lookup: [i16; 256],
    bits: u32,
    size: usize,
    lengths: &'static [usize],
    reverse: bool,
    ignore: bool,
    permissive: bool,
    quantum: [i16; 8],
    used: usize,
    pending: [u8; 5],
    count: usize,
    position: usize,
    terminal: Option<Status>,
}

impl Decoder {
    pub fn new(name: &str, ignore: bool) -> Option<Self> {
        let (alphabet, bits, size, lengths) = alphabet(name)?;
        let mut lookup = [-2; 256];
        for (index, &byte) in alphabet.iter().enumerate() {
            lookup[usize::from(byte)] = index as i16;
        }
        if name == "base32hex" && !ignore {
            // GNU translates 0..V before Base32 decoding; W..Z pass through.
            // With -i, its alphabet filter removes these bytes first.
            for byte in b'W'..=b'Z' {
                lookup[usize::from(byte)] = i16::from(byte - b'A');
            }
        }
        if bits >= 5 {
            lookup[usize::from(b'=')] = -1;
        }
        if bits == 4 {
            for digit in 10..16 {
                lookup[usize::from(b'a') + digit - 10] = digit as i16;
            }
        }
        Some(Self {
            lookup,
            bits,
            size,
            lengths,
            reverse: name == "base2lsbf",
            ignore,
            permissive: false,
            quantum: [0; 8],
            used: 0,
            pending: [0; 5],
            count: 0,
            position: 0,
            terminal: None,
        })
    }

    /// Existing key/signature readers accept URL symbols, ignored characters,
    /// noncanonical trailing bits and separately padded Base64 quanta.
    pub fn base64_permissive() -> Self {
        let mut decoder = Self::new("base64", true).unwrap();
        decoder.lookup[usize::from(b'-')] = 62;
        decoder.lookup[usize::from(b'_')] = 63;
        decoder.permissive = true;
        decoder
    }

    fn decode_quantum(&mut self) {
        let q_len = self.used;
        self.used = 0;
        if self.bits == 5 && q_len < self.size {
            self.terminal = Some(Status::Invalid);
            return;
        }
        let (mut carry, mut bits, mut length) = (0u32, 0u32, 0usize);
        while length < q_len && self.quantum[length] >= 0 {
            carry = (carry << self.bits) | self.quantum[length] as u32;
            length += 1;
            bits += self.bits;
            if bits >= 8 {
                bits -= 8;
                let byte = (carry >> bits) as u8;
                self.pending[self.count] = if self.reverse {
                    byte.reverse_bits()
                } else {
                    byte
                };
                self.count += 1;
            }
            carry &= (1 << bits) - 1;
        }
        if self.permissive {
            if length < 2 {
                self.terminal = Some(Status::End);
            }
        } else if q_len != self.size
            || carry != 0
            || !self.lengths.contains(&length)
            || self.quantum[length..q_len]
                .iter()
                .any(|&symbol| symbol != -1)
        {
            self.terminal = Some(Status::Invalid);
        }
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8], final_chunk: bool) -> Step {
        let (mut read, mut written) = (0, 0);
        loop {
            let count = (self.count - self.position).min(output.len() - written);
            output[written..written + count]
                .copy_from_slice(&self.pending[self.position..self.position + count]);
            self.position += count;
            written += count;
            if self.position < self.count {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            self.position = 0;
            self.count = 0;
            if let Some(status) = self.terminal {
                return Step {
                    read,
                    written,
                    status,
                };
            }
            let Some(&byte) = input.get(read) else {
                if !final_chunk {
                    return Step {
                        read,
                        written,
                        status: Status::Input,
                    };
                }
                if self.used != 0 {
                    if self.bits == 6 && self.quantum[self.used - 1] != -1 {
                        self.quantum[self.used..self.size].fill(-1);
                        self.used = self.size;
                    }
                    self.decode_quantum();
                }
                self.terminal.get_or_insert(Status::End);
                continue;
            };
            read += 1;
            let symbol = self.lookup[usize::from(byte)];
            if byte == b'\n' || self.ignore && symbol == -2 {
                continue;
            }
            self.quantum[self.used] = symbol;
            self.used += 1;
            if self.used == self.size {
                self.decode_quantum();
            }
        }
    }
}

fn alphabet(name: &str) -> Option<(&'static [u8], u32, usize, &'static [usize])> {
    Some(match name {
        "base64" => (
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
            6,
            4,
            &[2, 3, 4],
        ),
        "base64url" => (
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
            6,
            4,
            &[2, 3, 4],
        ),
        "base32" => (b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 5, 8, &[2, 4, 5, 7, 8]),
        "base32hex" => (b"0123456789ABCDEFGHIJKLMNOPQRSTUV", 5, 8, &[2, 4, 5, 7, 8]),
        "base16" => (b"0123456789ABCDEF", 4, 2, &[2]),
        "base2msbf" | "base2lsbf" => (b"01", 1, 8, &[8]),
        _ => return None,
    })
}

/// Incremental base encoding with at most one byte's symbols buffered.
pub struct Encoder {
    alphabet: &'static [u8],
    width: u32,
    size: usize,
    reverse: bool,
    wrap: u64,
    column: u64,
    carry: u32,
    bits: u32,
    symbols: usize,
    pending: [u8; 16],
    count: usize,
    position: usize,
    finished: bool,
}

impl Encoder {
    pub fn new(name: &str, wrap: u64) -> Option<Self> {
        let (alphabet, width, size, _) = alphabet(name)?;
        Some(Self {
            alphabet,
            width,
            size,
            reverse: name == "base2lsbf",
            wrap,
            column: 0,
            carry: 0,
            bits: 0,
            symbols: 0,
            pending: [0; 16],
            count: 0,
            position: 0,
            finished: false,
        })
    }

    fn emit(&mut self, byte: u8) {
        self.pending[self.count] = byte;
        self.count += 1;
        self.symbols = (self.symbols + 1) % self.size;
        if self.wrap != 0 {
            self.column += 1;
            if self.column == self.wrap {
                self.pending[self.count] = b'\n';
                self.count += 1;
                self.column = 0;
            }
        }
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8], final_chunk: bool) -> Step {
        let (mut read, mut written) = (0, 0);
        loop {
            let count = (self.count - self.position).min(output.len() - written);
            output[written..written + count]
                .copy_from_slice(&self.pending[self.position..self.position + count]);
            written += count;
            self.position += count;
            if self.position < self.count {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            self.position = 0;
            self.count = 0;
            if self.finished {
                return Step {
                    read,
                    written,
                    status: Status::End,
                };
            }
            // Pending symbols have drained. Whole unwrapped Base64 groups
            // leave carry, padding and column state unchanged.
            if self.width == 6 && self.wrap == 0 && self.bits == 0 {
                let groups = ((input.len() - read) / 3).min((output.len() - written) / 4);
                for (bytes, symbols) in input[read..read + groups * 3]
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .zip(output[written..written + groups * 4].as_chunks_mut::<4>().0)
                {
                    *symbols = [
                        self.alphabet[usize::from(bytes[0] >> 2)],
                        self.alphabet[usize::from((bytes[0] & 3) << 4 | bytes[1] >> 4)],
                        self.alphabet[usize::from((bytes[1] & 15) << 2 | bytes[2] >> 6)],
                        self.alphabet[usize::from(bytes[2] & 63)],
                    ];
                }
                read += groups * 3;
                written += groups * 4;
            }
            if let Some(&byte) = input.get(read) {
                read += 1;
                self.carry = (self.carry << 8)
                    | u32::from(if self.reverse {
                        byte.reverse_bits()
                    } else {
                        byte
                    });
                self.bits += 8;
                while self.bits >= self.width {
                    self.bits -= self.width;
                    self.emit(
                        self.alphabet
                            [((self.carry >> self.bits) & ((1 << self.width) - 1)) as usize],
                    );
                }
                self.carry &= (1 << self.bits) - 1;
            } else if final_chunk {
                if self.bits != 0 {
                    self.emit(self.alphabet[(self.carry << (self.width - self.bits)) as usize]);
                }
                while self.symbols != 0 {
                    self.emit(b'=');
                }
                if self.wrap != 0 && self.column != 0 {
                    self.pending[self.count] = b'\n';
                    self.count += 1;
                }
                self.finished = true;
            } else {
                return Step {
                    read,
                    written,
                    status: Status::Input,
                };
            }
        }
    }
}

/// Standard padded Base64 without line wrapping.
pub fn base64_encode(input: &[u8]) -> String {
    let mut encoder = Encoder::new("base64", 0).unwrap();
    let mut bytes = vec![0; input.len().div_ceil(3) * 4];
    let step = encoder.push(input, &mut bytes, true);
    debug_assert_eq!(step.status, Status::End);
    String::from_utf8(bytes).unwrap()
}
