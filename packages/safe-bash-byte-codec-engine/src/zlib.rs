use crate::{Status, Step, deflate};

enum Engine {
    Compressed(deflate::Encoder),
    Stored(zlib_rs::Deflate),
}

/// Bounded raw DEFLATE, zlib and gzip encoding with production-compatible bytes.
pub struct Encoder {
    engine: Engine,
    bits: i32,
    checksum: u32,
    size: u32,
    pending: Vec<u8>,
    ended: bool,
}

impl Encoder {
    pub fn new(level: i32, bits: i32) -> Option<Self> {
        if !(-1..=9).contains(&level) || !matches!(bits, -15 | 15 | 31) {
            return None;
        }
        let level = if level == -1 { 6 } else { level };
        let pending = match bits {
            15 => {
                let flags = match level {
                    0..=1 => 0,
                    2..=5 => 1,
                    6 => 2,
                    _ => 3,
                } << 6;
                vec![
                    0x78,
                    flags + (31 - (0x7800u16 + u16::from(flags)) % 31) as u8,
                ]
            }
            31 => vec![
                31,
                139,
                8,
                0,
                0,
                0,
                0,
                0,
                if level == 9 {
                    2
                } else if level < 2 {
                    4
                } else {
                    0
                },
                3,
            ],
            _ => Vec::new(),
        };
        Some(Self {
            engine: if level == 0 {
                Engine::Stored(zlib_rs::Deflate::new(0, false, 15))
            } else {
                Engine::Compressed(deflate::Encoder::new(level as u8))
            },
            bits,
            checksum: u32::from(bits == 15),
            size: 0,
            pending,
            ended: false,
        })
    }

    pub fn push(&mut self, input: &[u8], output: &mut [u8], final_chunk: bool) -> Step {
        let mut read = 0;
        let mut written = 0;
        loop {
            let count = self.pending.len().min(output.len() - written);
            output[written..written + count].copy_from_slice(&self.pending[..count]);
            self.pending.drain(..count);
            written += count;
            if !self.pending.is_empty() {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            if self.ended {
                return Step {
                    read,
                    written,
                    status: Status::End,
                };
            }
            if written == output.len() {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            let output = &mut output[written..];
            let step = match &mut self.engine {
                Engine::Compressed(encoder) => encoder.push(input, output, final_chunk),
                Engine::Stored(encoder) => {
                    let before_in = encoder.total_in();
                    let before_out = encoder.total_out();
                    let result = encoder.compress(
                        input,
                        output,
                        if final_chunk {
                            zlib_rs::DeflateFlush::Finish
                        } else {
                            zlib_rs::DeflateFlush::NoFlush
                        },
                    );
                    let read = (encoder.total_in() - before_in) as usize;
                    let written = (encoder.total_out() - before_out) as usize;
                    Step {
                        read,
                        written,
                        status: match result {
                            Ok(zlib_rs::Status::StreamEnd) => Status::End,
                            Err(_) => Status::Invalid,
                            _ if written == output.len() => Status::Output,
                            _ => Status::Input,
                        },
                    }
                }
            };
            read += step.read;
            written += step.written;
            self.checksum = match self.bits {
                15 => zlib_rs::adler32::adler32(self.checksum, &input[..step.read]),
                31 => zlib_rs::crc32::crc32(self.checksum, &input[..step.read]),
                _ => 0,
            };
            self.size = self.size.wrapping_add(step.read as u32);
            if step.status != Status::End {
                return Step {
                    read,
                    written,
                    status: step.status,
                };
            }
            self.ended = true;
            match self.bits {
                15 => self.pending.extend_from_slice(&self.checksum.to_be_bytes()),
                31 => {
                    self.pending.extend_from_slice(&self.checksum.to_le_bytes());
                    self.pending.extend_from_slice(&self.size.to_le_bytes());
                }
                _ => {}
            }
        }
    }
}
