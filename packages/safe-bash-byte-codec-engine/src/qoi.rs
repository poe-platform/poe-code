pub fn hash(pixel: [u8; 4]) -> usize {
    (usize::from(pixel[0]) * 3 + usize::from(pixel[1]) * 5 + usize::from(pixel[2]) * 7 + usize::from(pixel[3]) * 11) % 64
}

/// Incremental QOI pixels and end marker, with caller-owned bounded output.
pub struct Decoder {
    remaining: u64,
    alpha: bool,
    index: [[u8; 4]; 64],
    pixel: [u8; 4],
    opcode: [u8; 5],
    pending: usize,
    run: usize,
    marker: usize,
}

impl Decoder {
    pub fn new(count: u64, alpha: bool) -> Self {
        Self { remaining: count, alpha, index: [[0; 4]; 64], pixel: [0, 0, 0, 255], opcode: [0; 5], pending: 0, run: 0, marker: 0 }
    }

    pub fn done(&self) -> bool { self.marker == 8 }

    pub fn finish(&self) -> Result<(), &'static str> {
        if self.done() { Ok(()) }
        else if self.remaining == 0 && self.run == 0 { Err("Invalid QOI end marker") }
        else { Err("Truncated QOI pixels") }
    }

    pub fn push(&mut self, input: &[u8], output: &mut [[u8; 4]]) -> Result<(usize, usize), &'static str> {
        let (mut read, mut written) = (0, 0);
        while !self.done() {
            if self.run > 0 {
                let count = self.run.min(output.len() - written);
                let mut pixel = self.pixel;
                if !self.alpha { pixel[3] = 255; }
                output[written..written + count].fill(pixel);
                written += count;
                self.run -= count;
                if self.run > 0 { break; }
            }
            if self.remaining == 0 {
                let Some(&byte) = input.get(read) else { break; };
                if byte != u8::from(self.marker == 7) { return Err("Invalid QOI end marker"); }
                read += 1;
                self.marker += 1;
                continue;
            }
            if written == output.len() { break; }
            if self.pending == 0 {
                let Some(&code) = input.get(read) else { break; };
                self.opcode[0] = code;
                self.pending = 1;
                read += 1;
            }
            let code = self.opcode[0];
            let length = match code { 254 => 4, 255 => 5, 128..=191 => 2, _ => 1 };
            let count = (length - self.pending).min(input.len() - read);
            self.opcode[self.pending..self.pending + count].copy_from_slice(&input[read..read + count]);
            self.pending += count;
            read += count;
            if self.pending < length { break; }
            self.pending = 0;
            let mut run = 1;
            match code {
                254 => self.pixel[..3].copy_from_slice(&self.opcode[1..4]),
                255 => self.pixel.copy_from_slice(&self.opcode[1..5]),
                0..=63 => self.pixel = self.index[code as usize],
                64..=127 => {
                    for (channel, shift) in [4, 2, 0].into_iter().enumerate() {
                        self.pixel[channel] = self.pixel[channel].wrapping_add((code >> shift & 3).wrapping_sub(2));
                    }
                }
                128..=191 => {
                    let green = (code & 63).wrapping_sub(32);
                    let next = self.opcode[1];
                    self.pixel[0] = self.pixel[0].wrapping_add(green).wrapping_add((next >> 4).wrapping_sub(8));
                    self.pixel[1] = self.pixel[1].wrapping_add(green);
                    self.pixel[2] = self.pixel[2].wrapping_add(green).wrapping_add((next & 15).wrapping_sub(8));
                }
                _ => run = usize::from(code & 63) + 1,
            }
            if run as u64 > self.remaining { return Err("Invalid QOI run"); }
            self.index[hash(self.pixel)] = self.pixel;
            self.remaining -= run as u64;
            self.run = run;
        }
        Ok((read, written))
    }
}

/// Streaming QOI opcodes. Framing and pixel-count admission belong to the caller.
pub struct Encoder {
    alpha: bool,
    index: [[u8; 4]; 64],
    previous: [u8; 4],
    run: u8,
}

impl Encoder {
    pub fn new(alpha: bool) -> Self {
        Self { alpha, index: [[0; 4]; 64], previous: [0, 0, 0, 255], run: 0 }
    }

    pub fn push(&mut self, pixels: &[[u8; 4]], output: &mut Vec<u8>) {
        for &source in pixels {
            let mut pixel = source;
            if !self.alpha { pixel[3] = 255; }
            if pixel == self.previous {
                self.run += 1;
                if self.run == 62 {
                    output.push(192 | (self.run - 1));
                    self.run = 0;
                }
            } else {
                if self.run > 0 {
                    output.push(192 | (self.run - 1));
                    self.run = 0;
                }
                let slot = hash(pixel);
                if self.index[slot] == pixel {
                    output.push(slot as u8);
                } else {
                    self.index[slot] = pixel;
                    if pixel[3] != self.previous[3] {
                        output.push(255);
                        output.extend_from_slice(&pixel);
                    } else {
                        let delta = [0, 1, 2].map(|channel| pixel[channel].wrapping_sub(self.previous[channel]) as i8);
                        let red = delta[0].wrapping_sub(delta[1]);
                        let blue = delta[2].wrapping_sub(delta[1]);
                        if delta.iter().all(|value| (-2..=1).contains(value)) {
                            output.push(64 | ((delta[0] + 2) as u8) << 4 | ((delta[1] + 2) as u8) << 2 | (delta[2] + 2) as u8);
                        } else if (-32..=31).contains(&delta[1]) && (-8..=7).contains(&red) && (-8..=7).contains(&blue) {
                            output.extend_from_slice(&[128 | (delta[1] + 32) as u8, ((red + 8) as u8) << 4 | (blue + 8) as u8]);
                        } else {
                            output.push(254);
                            output.extend_from_slice(&pixel[..3]);
                        }
                    }
                }
            }
            self.previous = pixel;
        }
    }

    pub fn finish(self, output: &mut Vec<u8>) {
        if self.run > 0 { output.push(192 | (self.run - 1)); }
    }
}
