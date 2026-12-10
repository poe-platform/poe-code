#[derive(Clone, Copy, Debug)]
pub struct Pass {
    pub x: u32,
    pub y: u32,
    pub dx: u32,
    pub dy: u32,
    pub width: u32,
    pub height: u32,
}

/// Nonempty scanline passes in PNG stream order.
pub fn passes(width: u32, height: u32, interlaced: bool) -> impl Iterator<Item = Pass> {
    let layout: &[(u32, u32, u32, u32)] = if interlaced {
        &[(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
          (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
    } else {
        &[(0, 0, 1, 1)]
    };
    layout.iter().filter_map(move |&(x, y, dx, dy)| {
        let width = width.saturating_sub(x).div_ceil(dx);
        let height = height.saturating_sub(y).div_ceil(dy);
        (width > 0 && height > 0).then_some(Pass { x, y, dx, dy, width, height })
    })
}

/// Expand PNG samples to full-range RGBA16 without applying a color transfer function.
pub struct PixelDecoder<'a> {
    depth: usize,
    color: u8,
    channels: usize,
    palette: &'a [u8],
    transparency: &'a [u8],
}

impl<'a> PixelDecoder<'a> {
    pub fn new(depth: usize, color: u8, palette: &'a [u8], transparency: &'a [u8]) -> Result<Self, &'static str> {
        let channels = match (color, depth) {
            (0, 1 | 2 | 4 | 8 | 16) | (3, 1 | 2 | 4 | 8) => 1,
            (2, 8 | 16) => 3,
            (4, 8 | 16) => 2,
            (6, 8 | 16) => 4,
            _ => return Err("Unsupported PNG encoding"),
        };
        Ok(Self { depth, color, channels, palette, transparency })
    }

    pub fn bits_per_pixel(&self) -> usize {
        self.channels * self.depth
    }

    pub fn pixel(&self, row: &[u8], x: usize) -> Result<[u16; 4], &'static str> {
        let bit = x.checked_mul(self.bits_per_pixel()).ok_or("Truncated PNG image data")?;
        let mut samples = [0; 4];
        for (channel, sample) in samples[..self.channels].iter_mut().enumerate() {
            let position = bit.checked_add(channel * self.depth).ok_or("Truncated PNG image data")?;
            let byte = *row.get(position / 8).ok_or("Truncated PNG image data")?;
            *sample = match self.depth {
                16 => u16::from_be_bytes([byte, *row.get(position / 8 + 1).ok_or("Truncated PNG image data")?]),
                8 => u16::from(byte),
                _ => u16::from(byte >> (8 - self.depth - position % 8)) & ((1 << self.depth) - 1),
            };
        }
        if self.color == 3 {
            let index = usize::from(samples[0]);
            let rgb = self.palette.get(index * 3..index * 3 + 3).ok_or("PNG invalid colormap index")?;
            return Ok([u16::from(rgb[0]) * 257, u16::from(rgb[1]) * 257, u16::from(rgb[2]) * 257,
                u16::from(*self.transparency.get(index).unwrap_or(&255)) * 257]);
        }
        let transparent = self.transparency.len() >= self.channels * 2
            && samples[..self.channels].iter().zip(self.transparency.as_chunks::<2>().0)
                .all(|(&sample, key)| sample == u16::from_be_bytes([key[0], key[1]]));
        let alpha = if transparent { 0 } else { u16::MAX };
        let scale = u16::MAX / ((1u32 << self.depth) - 1) as u16;
        let [r, g, b, a] = samples.map(|sample| sample * scale);
        Ok(match self.color {
            0 => [r, r, r, alpha],
            2 => [r, g, b, alpha],
            4 => [r, r, r, g],
            _ => [r, g, b, a],
        })
    }
}

fn predictor(row: &[u8], previous: &[u8], stride: usize, index: usize, filter: u8) -> u8 {
    match filter {
        0 => 0,
        1 => index.checked_sub(stride).map_or(0, |left| row[left]),
        2 => previous.get(index).copied().unwrap_or(0),
        3 | 4 => {
            let left = index.checked_sub(stride).map_or(0, |i| row[i]);
            let up = previous.get(index).copied().unwrap_or(0);
            if filter == 3 {
                return ((u16::from(left) + u16::from(up)) / 2) as u8;
            }
            let upper_left = index
                .checked_sub(stride)
                .and_then(|i| previous.get(i))
                .copied()
                .unwrap_or(0);
            let prediction = i32::from(left) + i32::from(up) - i32::from(upper_left);
            [left, up, upper_left]
                .into_iter()
                .min_by_key(|value| (prediction - i32::from(*value)).abs())
                .unwrap()
        }
        _ => unreachable!("validated PNG filter"),
    }
}

/// Reconstruct a PNG row suffix in place. Bytes before `start` are already decoded.
pub fn unfilter(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
    start: usize,
) -> Result<(), &'static str> {
    if start == row.len() || filter == 0 {
        return Ok(());
    }
    if filter > 4 {
        return Err("Invalid PNG filter");
    }
    for index in start..row.len() {
        row[index] = row[index].wrapping_add(predictor(row, previous, stride, index, filter));
    }
    Ok(())
}

/// Filter a PNG row suffix backward, preserving its original preceding bytes.
pub fn filter(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
    start: usize,
) -> Result<(), &'static str> {
    if start == row.len() || filter == 0 {
        return Ok(());
    }
    if filter > 4 {
        return Err("Invalid PNG filter");
    }
    for index in (start..row.len()).rev() {
        row[index] = row[index].wrapping_sub(predictor(row, previous, stride, index, filter));
    }
    Ok(())
}

/// Sum absolute signed residuals for each PNG filter over an unfiltered suffix.
pub fn scores(row: &[u8], previous: &[u8], stride: usize, start: usize) -> [u64; 5] {
    let mut scores = [0; 5];
    for (filter, score) in scores.iter_mut().enumerate() {
        for index in start..row.len() {
            let residual =
                row[index].wrapping_sub(predictor(row, previous, stride, index, filter as u8));
            *score += u64::from(residual.min(residual.wrapping_neg()));
        }
    }
    scores
}
