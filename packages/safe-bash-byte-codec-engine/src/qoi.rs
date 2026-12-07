pub fn hash(pixel: [u8; 4]) -> usize {
    (usize::from(pixel[0]) * 3 + usize::from(pixel[1]) * 5 + usize::from(pixel[2]) * 7 + usize::from(pixel[3]) * 11) % 64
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
