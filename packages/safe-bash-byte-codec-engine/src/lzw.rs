use crate::{Status, Step};

pub struct Decoder {
    prefix: [u16; 4096],
    suffix: [u8; 4096],
    stack: [u8; 4096],
    pending: usize,
    next: u16,
    previous: Option<u16>,
    first: u8,
    work: usize,
    width: u8,
    buffer: u32,
    bits: u8,
    early_change: f64,
    clear: u16,
    initial_width: u8,
    lsb: bool,
    ended: bool,
}

impl Decoder {
    pub fn new(early_change: f64) -> Self {
        Self {
            prefix: [0; 4096],
            suffix: [0; 4096],
            stack: [0; 4096],
            pending: 0,
            next: 258,
            previous: None,
            first: 0,
            work: 0,
            width: 9,
            buffer: 0,
            bits: 0,
            early_change,
            clear: 256,
            initial_width: 9,
            lsb: false,
            ended: false,
        }
    }

    /// GIF uses least-significant-bit codes and no early width change.
    pub fn gif(minimum: u8) -> Self {
        assert!(minimum <= 8, "Invalid GIF LZW minimum code size");
        Self {
            clear: 1 << minimum,
            next: (1 << minimum) + 2,
            width: minimum + 1,
            initial_width: minimum + 1,
            lsb: true,
            ..Self::new(0.0)
        }
    }

    /// Codes and dictionary links visited by the most recent push.
    pub fn work(&self) -> usize {
        self.work
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8]) -> Step {
        self.work = 0;
        let (mut read, mut written) = (0, 0);
        if self.ended {
            return Step {
                read,
                written,
                status: Status::End,
            };
        }
        loop {
            while self.pending > 0 && written < output.len() {
                self.pending -= 1;
                output[written] = self.stack[self.pending];
                written += 1;
            }
            if self.pending > 0 {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            while self.bits < self.width {
                if read == input.len() {
                    return Step {
                        read,
                        written,
                        status: Status::Input,
                    };
                }
                if self.lsb {
                    self.buffer |= u32::from(input[read]) << self.bits;
                } else {
                    self.buffer = (self.buffer << 8) | u32::from(input[read]);
                }
                read += 1;
                self.bits += 8;
            }
            self.bits -= self.width;
            self.work += 1;
            let code = if self.lsb {
                let code = (self.buffer & ((1 << self.width) - 1)) as u16;
                self.buffer >>= self.width;
                code
            } else {
                ((self.buffer >> self.bits) & ((1 << self.width) - 1)) as u16
            };
            if code == self.clear {
                self.next = self.clear + 2;
                self.previous = None;
                self.width = self.initial_width;
                continue;
            }
            if code == self.clear + 1 {
                self.ended = true;
                return Step {
                    read,
                    written,
                    status: Status::End,
                };
            }
            let special = code == self.next && self.previous.is_some() && self.next < 4096;
            if code >= self.next && !special {
                return Step {
                    read,
                    written,
                    status: Status::Invalid,
                };
            }
            let mut phrase = if special {
                self.previous.unwrap()
            } else {
                code
            };
            if special {
                self.stack[0] = self.first;
                self.pending = 1;
            }
            while phrase >= self.clear + 2 {
                self.work += 1;
                self.stack[self.pending] = self.suffix[usize::from(phrase)];
                self.pending += 1;
                phrase = self.prefix[usize::from(phrase)];
            }
            let first = phrase as u8;
            self.first = first;
            self.stack[self.pending] = first;
            self.pending += 1;
            if let Some(previous) = self.previous
                && self.next < 4096
            {
                self.prefix[usize::from(self.next)] = previous;
                self.suffix[usize::from(self.next)] = first;
                self.next += 1;
                if self.width < 12
                    && f64::from(self.next) == f64::from(1 << self.width) - self.early_change
                {
                    self.width += 1;
                }
            }
            self.previous = Some(code);
        }
    }
}
