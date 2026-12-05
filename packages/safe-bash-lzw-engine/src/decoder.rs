#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Status {
    Input,
    Output,
    End,
    Invalid,
}

pub struct Step {
    pub read: usize,
    pub written: usize,
    pub status: Status,
}

pub struct Decoder {
    prefix: [u16; 4096],
    suffix: [u8; 4096],
    stack: [u8; 4096],
    pending: usize,
    next: u16,
    previous: Option<u16>,
    width: u8,
    buffer: u32,
    bits: u8,
    early_change: f64,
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
            width: 9,
            buffer: 0,
            bits: 0,
            early_change,
            ended: false,
        }
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8]) -> Step {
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
                self.buffer = (self.buffer << 8) | u32::from(input[read]);
                read += 1;
                self.bits += 8;
            }
            self.bits -= self.width;
            let code = ((self.buffer >> self.bits) & ((1 << self.width) - 1)) as u16;
            match code {
                256 => {
                    self.next = 258;
                    self.previous = None;
                    self.width = 9;
                    continue;
                }
                257 => {
                    self.ended = true;
                    return Step {
                        read,
                        written,
                        status: Status::End,
                    };
                }
                _ => {}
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
                let mut first = phrase;
                while first >= 258 {
                    first = self.prefix[usize::from(first)];
                }
                self.stack[0] = first as u8;
                self.pending = 1;
            }
            while phrase >= 258 {
                self.stack[self.pending] = self.suffix[usize::from(phrase)];
                self.pending += 1;
                phrase = self.prefix[usize::from(phrase)];
            }
            let first = phrase as u8;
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
