use super::png_pixels::Raster;
use std::collections::{BTreeMap, BTreeSet};

pub(super) use terminal_png_rust::gif::signature;

// Shell geometry operations can pad an empty GIF; export decoding stays strict.
pub(super) fn dimensions(bytes: &[u8]) -> Result<(u32, u32), &'static str> {
    let header = bytes.get(..13).ok_or("Invalid GIF header")?;
    let dim = |i| u32::from(u16::from_le_bytes([header[i], header[i + 1]]));
    Ok((dim(6), dim(8)))
}

#[derive(Clone, Copy, Default)]
pub(super) struct Timing<'a> {
    pub flags: u8,
    pub delays: &'a [u16],
    pub repeat: Option<u16>,
    pub explicit_delay: bool,
}

pub(super) fn encode_first_frame(
    im: &Raster,
    input: &[u8],
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut first = None;
    let repeat = packets(input, |delay, _, _| {
        first.get_or_insert(delay);
        Ok(())
    })
    .unwrap_or_default();
    encode(
        im.width,
        im.height,
        &im.pixels,
        Timing {
            flags: 0,
            delays: first.as_slice(),
            repeat,
            explicit_delay: false,
        },
        limit,
    )
}

pub(super) fn encode(
    w: usize,
    h: usize,
    pixels: &[[u8; 4]],
    timing: Timing,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    if !(1..=65535).contains(&w) || !(1..=65535).contains(&h) {
        return Err("GIF dimensions exceed 16-bit frame fields");
    }
    let mut palette = [[0u8; 3]; 256];
    let mut colors = BTreeMap::new();
    for (i, color) in palette[..254].iter_mut().enumerate() {
        *color = [
            ((((i >> 5) & 7) * 255 + 3) / 7) as u8,
            ((((i >> 2) & 7) * 255 + 3) / 7) as u8,
            ((i & 3) * 85) as u8,
        ];
        colors.insert(*color, i as u8);
    }
    palette[254] = [255; 3];
    colors.insert([255; 3], 254);
    let mut used = BTreeSet::new();
    let mut missing = Vec::new();
    let mut seen = BTreeSet::new();
    let mut transparent_color = false;
    for &[r, g, b, a] in pixels {
        if a < 128 {
            if !transparent_color {
                palette[255] = [r, g, b];
                transparent_color = true;
            }
            continue;
        }
        let rgb = [r, g, b];
        if let Some(&i) = colors.get(&rgb) {
            used.insert(i);
        } else if missing.len() < 255 && seen.insert(rgb) {
            missing.push(rgb);
        }
    }
    if used.len() + missing.len() <= 254 {
        let mut slot = 1u8;
        for color in missing {
            while slot < 254 && used.contains(&slot) {
                slot += 1;
            }
            if slot == 254 {
                break;
            }
            used.insert(slot);
            colors.insert(color, slot);
            palette[usize::from(slot)] = color;
        }
    }
    let n = w * h;
    let len = (n + n.div_ceil(120) + 1)
        .checked_mul(9)
        .ok_or("output byte limit exceeded")?
        .div_ceil(8);
    let frames = pixels.len() / n;
    let animated = frames > 1;
    let repeat = timing.repeat.or(animated.then_some(0));
    let gce = animated || timing.explicit_delay || pixels.iter().any(|p| p[3] < 128);
    let size = 782usize
        .saturating_add(usize::from(repeat.is_some()) * 19)
        .saturating_add(frames.saturating_mul(usize::from(gce) * 8 + 12 + len + len.div_ceil(255)));
    if size > limit {
        return Err("output byte limit exceeded");
    }
    let mut out = Vec::with_capacity(size);
    let dims = [(w as u16).to_le_bytes(), (h as u16).to_le_bytes()].concat();
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&dims);
    out.extend_from_slice(&[
        247,
        if used.len() == 1 {
            *used.first().unwrap()
        } else {
            0
        },
        0,
    ]);
    out.extend_from_slice(palette.as_flattened());
    if let Some(repeat) = repeat {
        out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01");
        out.extend_from_slice(&repeat.to_le_bytes());
        out.push(0);
    }
    for (index, frame) in pixels.chunks_exact(n).enumerate() {
        let previous = (index > 0).then(|| &pixels[(index - 1) * n..index * n]);
        let transdiff = timing.flags & 2 != 0 && previous.is_some();
        let (mut left, mut top, mut width, mut height) = (0, 0, w, h);
        let mut empty = false;
        if timing.flags & 1 != 0 {
            left = w;
            top = h;
            let (mut right, mut bottom) = (0, 0);
            for (i, pixel) in frame.iter().enumerate() {
                if previous.map_or(pixel[3] >= 128, |p| pixel != &p[i]) {
                    left = left.min(i % w);
                    top = top.min(i / w);
                    right = right.max(i % w + 1);
                    bottom = bottom.max(i / w + 1);
                }
            }
            empty = right == 0;
            if empty {
                left = 0;
                top = 0;
                width = 1;
                height = 1;
            } else {
                width = right - left;
                height = bottom - top;
            }
        }
        let transparent = empty
            || transdiff
            || (0..height).any(|y| {
                frame[(top + y) * w + left..(top + y) * w + left + width]
                    .iter()
                    .any(|p| p[3] < 128)
            });
        let gce = animated || timing.explicit_delay || transparent;
        if gce {
            let delay = timing
                .delays
                .get(index)
                .or_else(|| timing.delays.last().filter(|_| timing.explicit_delay))
                .copied()
                .unwrap_or(if animated { 10 } else { 0 })
                .to_le_bytes();
            out.extend_from_slice(&[
                33,
                249,
                4,
                (if animated || timing.flags & 1 != 0 {
                    4
                } else {
                    0
                }) | u8::from(transparent),
                delay[0],
                delay[1],
                255,
                0,
            ]);
        }
        out.push(44);
        for value in [left, top, width, height] {
            out.extend_from_slice(&(value as u16).to_le_bytes());
        }
        let count = width * height;
        let len = ((count + count.div_ceil(120) + 1) * 9).div_ceil(8);
        out.extend_from_slice(&[0, 8]);
        let mut remaining = 0;
        let mut bytes_left = len;
        let mut emit = |byte| {
            if remaining == 0 {
                remaining = bytes_left.min(255);
                out.push(remaining as u8);
            }
            out.push(byte);
            remaining -= 1;
            bytes_left -= 1;
        };
        let mut pending = 0u32;
        let mut bits = 0;
        let mut code = |v: u16| {
            pending |= u32::from(v) << bits;
            bits += 9;
            while bits >= 8 {
                emit(pending as u8);
                pending >>= 8;
                bits -= 8;
            }
        };
        for i in 0..count {
            let at = (top + i / width) * w + left + i % width;
            let [r, g, b, a] = frame[at];
            if i % 120 == 0 {
                code(256);
            }
            let index =
                if a < 128 || empty || transdiff && previous.is_some_and(|p| p[at] == frame[at]) {
                    255
                } else {
                    colors
                        .get(&[r, g, b])
                        .copied()
                        .unwrap_or_else(|| ((r & 224) | ((g >> 3) & 28) | (b >> 6)).min(254))
                };
            code(u16::from(index));
        }
        code(257);
        if bits != 0 {
            emit(pending as u8);
        }
        out.push(0);
    }
    out.push(59);

    Ok(out)
}

fn take<'a>(input: &mut &'a [u8], n: usize) -> &'a [u8] {
    let (head, tail) = input.split_at(n.min(input.len()));
    *input = tail;
    head
}
fn byte(input: &mut &[u8]) -> u8 {
    take(input, 1).first().copied().unwrap_or(0)
}
fn palette<'a>(input: &mut &'a [u8], flags: u8) -> &'a [u8] {
    take(
        input,
        if flags & 128 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        },
    )
}
fn blocks<'a>(mut input: &'a [u8]) -> impl Iterator<Item = &'a [u8]> {
    std::iter::from_fn(move || {
        let n = byte(&mut input) as usize;
        if n == 0 || input.is_empty() {
            input = &[];
            None
        } else {
            Some(take(&mut input, n))
        }
    })
}

pub(super) fn decode(
    bytes: &[u8],
    remaining_frames: usize,
    limit: usize,
    visit: impl FnMut(&[[u8; 4]], bool) -> Result<(), &'static str>,
) -> Result<Raster, &'static str> {
    let (width, height) = dimensions(bytes)?;
    if width == 0 || height == 0 {
        return Ok(Raster { page: Default::default(), quantum: None, properties: Default::default(), resolution: Default::default(), width: width as usize, height: height as usize, alpha: false,
            gray: false, density: 72, orientation: None, pixels: Vec::new() });
    }
    terminal_png_rust::gif::decode(bytes, remaining_frames, limit, visit).map(Into::into)
}

pub(super) fn scenes(
    bytes: &[u8],
    pages: &[usize],
    limit: usize,
    mut visit: impl FnMut(Raster) -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    let (w, h) = dimensions(bytes)?;
    let mut seen = 0;
    let frames = pages.last().map_or(usize::MAX, |last| last + 1);
    let last = decode(bytes, frames, limit, |rgba, declared_alpha| {
        let page = seen;
        seen += 1;
        if !pages.is_empty() && pages.binary_search(&page).is_err() {
            return Ok(());
        }

        let frame = Raster {
            page: Default::default(),
            quantum: None, properties: Default::default(),
            resolution: Default::default(),
            width: w as usize,
            height: h as usize,
            density: 72,
            alpha: declared_alpha || rgba.iter().any(|p| p[3] < 255),
            gray: false,
            orientation: None,
            pixels: rgba.to_vec(),
        };
        visit(frame)
    })?;
    if seen == 0 {
        visit(last)?;
    }
    Ok(())
}

pub(super) fn edit_frames(
    bytes: &[u8],
    limit: usize,
    inherit_timing: bool,
    timing: Timing,
    mut transform: impl FnMut(&mut Raster) -> Result<(), &'static str>,
) -> Result<Option<Vec<u8>>, &'static str> {
    let (w, h) = dimensions(bytes)?;
    let mut delays = Vec::new();
    let repeat = packets(bytes, |delay, _, _| {
        if delays.len() >= limit / size_of::<u16>() {
            return Err("image exceeds memory budget");
        }
        delays.push(delay);
        Ok(())
    });
    // The image decoder also accepts incomplete streams with no complete packets.
    let repeat = match repeat {
        Ok(value) if !delays.is_empty() && w != 0 && h != 0 => value,
        Err(e @ "image exceeds memory budget") => return Err(e),
        _ => return Ok(None),
    };
    let mut pixels = Vec::new();
    let mut dims = (w as usize, h as usize);
    scenes(bytes, &[], limit, |mut frame| {
        transform(&mut frame)?;
        if frame.pixels.len().saturating_add(pixels.len()) > limit / 4 {
            return Err("image exceeds memory budget");
        }
        dims = (frame.width, frame.height);
        pixels.extend(frame.pixels);
        Ok(())
    })?;
    encode(
        dims.0,
        dims.1,
        &pixels,
        Timing {
            flags: 0,
            delays: if inherit_timing && !timing.explicit_delay {
                &delays
            } else {
                timing.delays
            },
            repeat: timing.repeat.or(if inherit_timing { repeat } else { None }),
            explicit_delay: timing.explicit_delay,
        },
        limit,
    )
    .map(Some)
}

// A GIF packet starts after the preceding image and includes every extension
// before the next image. The final packet also owns the trailer.
// The visitor receives delay, packet end, and [left, top, width, height].
pub(super) fn packets(
    bytes: &[u8],
    mut frame: impl FnMut(u16, usize, [u16; 4]) -> Result<(), &'static str>,
) -> Result<Option<u16>, &'static str> {
    let mut input = bytes.get(13..).ok_or("Invalid GIF header")?;
    palette(&mut input, bytes[10]);
    let mut delay = 10;
    let mut repeat = None;
    let mut frames = 0;
    while let Some((&marker, rest)) = input.split_first() {
        mcp_protocol_rust::cooperate::block_on(mcp_protocol_rust::cooperate::yield_now());
        input = rest;
        let mut geometry = [0; 4];
        match marker {
            59 => break,
            33 => {
                let label = byte(&mut input);
                if label == 249
                    && input
                        .first()
                        .is_some_and(|&n| n >= 4 && (n as usize) < input.len())
                {
                    delay = u16::from_le_bytes([input[2], input[3]]);
                } else if label == 255 {
                    let mut parts = blocks(input);
                    if parts
                        .next()
                        .is_some_and(|p| p.starts_with(b"NETSCAPE") || p.starts_with(b"ANIMEXTS"))
                    {
                        for p in parts {
                            if let [1, lo, hi, ..] = p {
                                repeat = Some(u16::from_le_bytes([*lo, *hi]));
                            }
                        }
                    }
                }
            }
            44 => {
                let h = input.get(..9).ok_or("Truncated GIF image descriptor")?;
                let flags = h[8];
                geometry = std::array::from_fn(|i| u16::from_le_bytes([h[i * 2], h[i * 2 + 1]]));
                input = &input[9..];
                palette(&mut input, flags);
                byte(&mut input);
            }
            _ => return Err("Invalid GIF block"),
        }
        loop {
            mcp_protocol_rust::cooperate::block_on(mcp_protocol_rust::cooperate::yield_now());
            let (&len, rest) = input.split_first().ok_or("Truncated GIF data block")?;
            input = rest.get(len as usize..).ok_or("Truncated GIF data block")?;
            if len == 0 {
                break;
            }
        }
        if marker == 44 {
            frames += 1;
            frame(delay, bytes.len() - input.len(), geometry)?;
            delay = 10;
        }
    }
    Ok(repeat.or((frames > 1).then_some(0)))
}

pub(super) struct Frame {
    pub pts: u64,
    pub delay: u16,
    pub end: usize,
    pixels: Vec<[u8; 4]>,
}
pub(super) struct Animation {
    pub width: usize,
    pub height: usize,
    pub frames: Vec<Frame>,
    visible: std::ops::Range<usize>,
    start: f64,
    copies: usize,
    period: u64,
    pub origin: u64,
    packet_count: usize,
}

impl Animation {
    pub fn read(
        bytes: &[u8],
        seek: super::InputTime,
        remaining: &mut usize,
    ) -> Result<Self, &'static str> {
        let (w, h) = dimensions(bytes)?;
        let (width, height) = (w as usize, h as usize);
        let size = width.saturating_mul(height).saturating_mul(4);
        let mut ticks = 0;
        let mut frames = Vec::new();
        packets(bytes, |delay, end, _| {
            *remaining = remaining
                .checked_sub(size.saturating_add(size_of::<Frame>()))
                .ok_or("image exceeds memory budget")?;
            frames.push(Frame {
                pts: ticks,
                delay,
                end,
                pixels: Vec::new(),
            });
            ticks += u64::from(delay);
            Ok(())
        })?;
        frames
            .last_mut()
            .ok_or("Cannot read properties of undefined (reading 'byteLength')")?
            .end = bytes.len();
        let mut slots = frames.iter_mut();
        decode(bytes, usize::MAX, *remaining, |pixels, _| {
            if let Some(frame) = slots.next() {
                frame.pixels = pixels.to_vec();
            }
            Ok(())
        })?;
        let start = seek.start.unwrap_or(0.).max(0.);
        let end = seek.end().unwrap_or(ticks as f64 / 100.);
        let cut = seek.start.is_some() || seek.end().is_some();
        let copies = seek.loops.saturating_add(1);
        let from = (start * 100.).round() as u64;
        let until = ((end * 100.).round() as u64).min(ticks);
        let mut visible = 0..frames.len();
        let mut period = ticks;
        let mut packet_count = frames.len();
        if cut {
            let first = frames
                .partition_point(|f| f.pts as f64 / 100. + f64::from(f.delay) / 100. <= start);
            visible = first..first.max(frames.partition_point(|f| (f.pts as f64 / 100.) < end));
            // Only the first GIF packet is a sync sample. The edit keeps the
            // earlier packets for decoding and hides them on the movie clock.
            period = if until > from { until } else { 0 };
            packet_count = frames.partition_point(|f| f.pts < period);
        }
        if visible.len().max(packet_count).saturating_mul(copies) > *remaining / size_of::<Frame>()
        {
            return Err("frame index exceeds memory budget");
        }
        let origin = if period != 0 && copies == 1 { from } else { 0 };
        Ok(Self {
            width,
            height,
            frames,
            visible,
            start,
            copies,
            period,
            origin,
            packet_count,
        })
    }
    pub fn timescale(&self) -> u32 {
        if self.copies > 1 { 90000 } else { 100 }
    }
    pub fn ticks(&self) -> u64 {
        self.period * self.copies as u64
    }
    pub fn seconds(&self) -> f64 {
        (self.ticks() - self.origin) as f64 / 100.
    }
    pub fn packets(&self) -> impl Iterator<Item = (usize, u64, u32)> + '_ {
        (0..self.copies * self.packet_count).map(|i| {
            let index = i % self.packet_count;
            let f = &self.frames[index];
            (
                index,
                self.period * (i / self.packet_count) as u64 + f.pts,
                u64::from(f.delay).min(self.period - f.pts) as u32,
            )
        })
    }
    pub fn frame_index(&self, i: usize) -> usize {
        self.visible.start + i % self.visible.len()
    }
    pub fn times(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        (0..self.visible.len() * self.copies).map(|i| {
            let f = &self.frames[self.frame_index(i)];
            (
                (f.pts as f64 / 100. - self.start).max(0.)
                    + (self.period * (i / self.visible.len()) as u64) as f64 / 100.,
                f64::from(f.delay) / 100.,
            )
        })
    }
    pub fn image(&self, i: usize) -> Raster {
        Raster {
            page: Default::default(),
            quantum: None, properties: Default::default(),
            resolution: Default::default(),
            width: self.width,
            height: self.height,
            alpha: true,
            gray: false,
            density: 72,
            orientation: None,
            pixels: self.frames[self.frame_index(i)].pixels.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_gif_decoder_preserves_encoded_animation_packets_and_scenes() {
        let colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
        let pixels = colors
            .into_iter()
            .flat_map(|color| [color; 4])
            .collect::<Vec<_>>();
        let encoded = encode(
            2,
            2,
            &pixels,
            Timing {
                flags: 0,
                delays: &[4, 8, 12],
                repeat: Some(3),
                explicit_delay: true,
            },
            1 << 20,
        )
        .unwrap();
        let mut delays = Vec::new();
        let repeat = packets(&encoded, |delay, _, _| {
            delays.push(delay);
            Ok(())
        })
        .unwrap();
        assert_eq!(repeat, Some(3));
        assert_eq!(delays, [4, 8, 12]);
        let first = decode(&encoded, 1, 1 << 20, |_, _| Ok(())).unwrap();
        assert_eq!(first.pixels, vec![colors[0]; 4]);
        let mut selected = Vec::new();
        scenes(&encoded, &[0, 2], 1 << 20, |image| {
            selected.push(image.pixels);
            Ok(())
        })
        .unwrap();
        assert_eq!(selected, vec![vec![colors[0]; 4], vec![colors[2]; 4]]);
    }
}
