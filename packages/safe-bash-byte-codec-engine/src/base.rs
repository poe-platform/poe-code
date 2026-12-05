use crate::{Status, Step};

/// GNU-compatible base decoding with bounded quantum and output state.
pub struct Decoder {
    lookup: [i16; 256],
    bits: u32,
    size: usize,
    lengths: &'static [usize],
    reverse: bool,
    ignore: bool,
    quantum: [i16; 8],
    used: usize,
    pending: [u8; 5],
    count: usize,
    position: usize,
    terminal: Option<Status>,
}

impl Decoder {
    pub fn new(name: &str, ignore: bool) -> Option<Self> {
        let (alphabet, bits, size, lengths): (&[u8], u32, usize, &[usize]) = match name {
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
        };
        let mut lookup = [-2; 256];
        for (index, &byte) in alphabet.iter().enumerate() {
            lookup[usize::from(byte)] = index as i16;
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
            quantum: [0; 8],
            used: 0,
            pending: [0; 5],
            count: 0,
            position: 0,
            terminal: None,
        })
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
        if q_len != self.size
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
                    if self.bits >= 5 && self.quantum[self.used - 1] != -1 {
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
