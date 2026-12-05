use crate::{Status, Step};

const SYMBOLS: &[u8; 85] =
    b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#";

/// Bounded Z85 conversion. Callers admit GNU's complete 30 KiB encoding blocks.
pub struct Codec {
    decode: bool,
    ignore: bool,
    wrap: u64,
    column: u64,
    value: u64,
    used: usize,
    pending: [u8; 10],
    count: usize,
    position: usize,
    terminal: Option<Status>,
}

impl Codec {
    pub fn new(decode: bool, ignore: bool, wrap: u64) -> Self {
        Self {
            decode,
            ignore,
            wrap,
            column: 0,
            value: 0,
            used: 0,
            pending: [0; 10],
            count: 0,
            position: 0,
            terminal: None,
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
                self.terminal = Some(if self.used != 0 {
                    Status::Invalid
                } else {
                    Status::End
                });
                if self.used == 0 && !self.decode && self.wrap != 0 && self.column != 0 {
                    self.pending[0] = b'\n';
                    self.count = 1;
                }
                continue;
            };
            read += 1;
            if self.decode {
                if byte == b'\n' {
                    continue;
                }
                let Some(digit) = SYMBOLS.iter().position(|&symbol| symbol == byte) else {
                    if self.ignore && byte != 0 {
                        continue;
                    }
                    self.terminal = Some(Status::Invalid);
                    continue;
                };
                self.value = self.value * 85 + digit as u64;
            } else {
                self.value = self.value * 256 + u64::from(byte);
            }
            self.used += 1;
            if self.used != if self.decode { 5 } else { 4 } {
                continue;
            }
            if self.decode {
                if self.value > u64::from(u32::MAX) {
                    self.terminal = Some(Status::Invalid);
                    continue;
                }
                self.pending[..4].copy_from_slice(&(self.value as u32).to_be_bytes());
                self.count = 4;
            } else {
                let mut divisor = 85u64.pow(4);
                for _ in 0..5 {
                    if self.wrap != 0 && self.column == self.wrap {
                        self.pending[self.count] = b'\n';
                        self.count += 1;
                        self.column = 0;
                    }
                    self.pending[self.count] = SYMBOLS[(self.value / divisor) as usize];
                    self.count += 1;
                    if self.wrap != 0 {
                        self.column += 1;
                    }
                    self.value %= divisor;
                    divisor /= 85;
                }
            }
            self.value = 0;
            self.used = 0;
        }
    }
}
