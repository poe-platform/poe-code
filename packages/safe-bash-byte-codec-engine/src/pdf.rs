use crate::{Status, Step};

/// Reconstruct a PDF TIFF-predictor suffix. Packed samples are MSB first;
/// 16-bit samples are big endian. The prefix before `start` is already decoded.
pub fn unfilter_tiff(row: &mut [u8], depth: usize, stride_bits: usize, start: usize, samples: usize) {
    assert!(matches!(depth, 1 | 2 | 4 | 8 | 16) && stride_bits >= depth && stride_bits.is_multiple_of(depth));
    assert!(start <= row.len() && (start * 8).is_multiple_of(depth) && samples <= (row.len() - start) * 8 / depth);
    if depth == 8 {
        crate::png::unfilter(&mut row[..start + samples], &[], stride_bits / 8, 1, start).unwrap();
        return;
    }
    let sample = |row: &[u8], bit: usize| -> u16 {
        if depth == 16 {
            u16::from_be_bytes([row[bit / 8], row[bit / 8 + 1]])
        } else {
            u16::from(row[bit / 8] >> (8 - depth - bit % 8)) & ((1 << depth) - 1)
        }
    };
    let end = start * 8 + samples * depth;
    for bit in (start * 8..end).step_by(depth) {
        let Some(previous) = bit.checked_sub(stride_bits) else { continue };
        let value = sample(row, bit).wrapping_add(sample(row, previous));
        if depth == 16 {
            row[bit / 8..bit / 8 + 2].copy_from_slice(&value.to_be_bytes());
        } else {
            let mask = (1u16 << depth) - 1;
            let shift = 8 - depth - bit % 8;
            row[bit / 8] = (row[bit / 8] & !((mask as u8) << shift)) | (((value & mask) as u8) << shift);
        }
    }
    if !end.is_multiple_of(8) { row[end / 8] &= 255 << (8 - end % 8); }
}

#[derive(Clone, Copy)]
pub enum Format {
    Hex,
    Ascii85,
    RunLength,
    PackBits,
}

pub struct Decoder {
    format: Format,
    group: u32,
    digits: u8,
    remaining: u8,
    repeat: bool,
    pending: [u8; 128],
    position: usize,
    count: usize,
    terminal: Option<Status>,
}

impl Decoder {
    pub fn new(format: Format) -> Self {
        Self {
            format,
            group: 0,
            digits: 0,
            remaining: 0,
            repeat: false,
            pending: [0; 128],
            position: 0,
            count: 0,
            terminal: None,
        }
    }

    fn finish(&mut self) {
        self.terminal = Some(Status::End);
        match self.format {
            Format::Hex if self.digits != 0 => {
                self.pending[0] = (self.group << 4) as u8;
                self.count = 1;
            }
            Format::Ascii85 if self.digits == 1 => {
                self.terminal = Some(Status::SingleDigit);
            }
            Format::Ascii85 if self.digits > 1 => {
                for _ in self.digits..5 {
                    self.group = self.group.wrapping_mul(85).wrapping_add(84);
                }
                self.pending[..4].copy_from_slice(&self.group.to_be_bytes());
                self.count = usize::from(self.digits - 1);
            }
            Format::PackBits if self.remaining != 0 => {
                self.terminal = Some(if self.repeat {
                    Status::TruncatedRepeat
                } else {
                    Status::TruncatedLiteral
                });
            }
            Format::RunLength if self.repeat => {
                self.pending.fill(0);
                self.count = usize::from(self.remaining);
            }
            _ => {}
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
                if status == Status::Finalize && final_chunk {
                    self.finish();
                    continue;
                }
                return Step {
                    read,
                    written,
                    status,
                };
            }
            // TIFF callers may stop at the raster boundary without reading another packet.
            if matches!(self.format, Format::PackBits) && written == output.len() {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            let Some(&byte) = input.get(read) else {
                if final_chunk {
                    self.finish();
                    continue;
                }
                return Step {
                    read,
                    written,
                    status: Status::Input,
                };
            };
            read += 1;
            match self.format {
                Format::Hex => {
                    if byte == b'>' {
                        self.terminal = Some(Status::Finalize);
                        continue;
                    }
                    if matches!(byte, 0 | 9 | 10 | 12 | 13 | 32) {
                        continue;
                    }
                    let nibble = match byte {
                        b'0'..=b'9' => byte - b'0',
                        b'a'..=b'f' => byte - b'a' + 10,
                        b'A'..=b'F' => byte - b'A' + 10,
                        _ => {
                            self.terminal = Some(Status::InvalidHex);
                            continue;
                        }
                    };
                    if self.digits == 0 {
                        self.group = u32::from(nibble);
                        self.digits = 1;
                    } else {
                        self.pending[0] = (self.group << 4) as u8 | nibble;
                        self.count = 1;
                        self.digits = 0;
                    }
                }
                Format::Ascii85 => {
                    if byte == b'~' {
                        self.terminal = Some(Status::Finalize);
                        continue;
                    }
                    if matches!(byte, 0 | 9 | 10 | 12 | 13 | 32) {
                        continue;
                    }
                    if byte == b'z' {
                        if self.digits != 0 {
                            self.terminal = Some(Status::MisplacedZero);
                        } else {
                            self.pending[..4].fill(0);
                            self.count = 4;
                        }
                    } else if (b'!'..=b'u').contains(&byte) {
                        self.group = self
                            .group
                            .wrapping_mul(85)
                            .wrapping_add(u32::from(byte - b'!'));
                        self.digits += 1;
                        if self.digits == 5 {
                            self.pending[..4].copy_from_slice(&self.group.to_be_bytes());
                            self.count = 4;
                            self.group = 0;
                            self.digits = 0;
                        }
                    } else {
                        self.terminal = Some(Status::InvalidAscii85);
                    }
                }
                Format::RunLength | Format::PackBits => {
                    if self.remaining > 0 {
                        if self.repeat {
                            self.count = usize::from(self.remaining);
                            self.pending[..self.count].fill(byte);
                            self.remaining = 0;
                            self.repeat = false;
                        } else if matches!(self.format, Format::PackBits) {
                            // Validate the complete literal before making any pixels visible.
                            self.pending[usize::from(self.digits)] = byte;
                            self.digits += 1;
                            self.remaining -= 1;
                            if self.remaining == 0 {
                                self.count = usize::from(self.digits);
                                self.digits = 0;
                            }
                        } else {
                            self.pending[0] = byte;
                            self.count = 1;
                            self.remaining -= 1;
                        }
                    } else if byte == 128 {
                        if matches!(self.format, Format::RunLength) {
                            self.terminal = Some(Status::End);
                        }
                    } else {
                        self.repeat = byte > 128;
                        self.remaining = if self.repeat {
                            (257 - u16::from(byte)) as u8
                        } else {
                            byte + 1
                        };
                    }
                }
            }
        }
    }
}
