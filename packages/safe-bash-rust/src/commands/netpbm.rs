use super::png_pixels::Raster;

pub(super) fn signature(b: &[u8]) -> bool {
    b.len() >= 7
        && b[0] == b'P'
        && matches!(b[1], b'1'..=b'7')
        && matches!(b[2], b' ' | b'\t' | b'\r' | b'\n')
}

pub(super) struct Netpbm<'a> {
    magic: u8,
    pub width: usize,
    pub height: usize,
    pub channels: u8,
    max: f64,
    data: &'a [u8],
}

fn number(b: &mut &[u8], header: bool) -> Option<f64> {
    while let Some((&c, rest)) = b.split_first() {
        if c == b'#' {
            *b = &rest[rest
                .iter()
                .position(|&v| v == b'\n' || header && v == b'\r')
                .unwrap_or(rest.len())..];
        } else if matches!(c, b' ' | b'\t' | b'\r' | b'\n') || !header && c <= b' ' {
            *b = rest;
        } else {
            break;
        }
    }
    let mut n = None;
    while let Some((&c, rest)) = b.split_first() {
        if !c.is_ascii_digit() {
            break;
        }
        n = Some(n.unwrap_or(0.) * 10. + f64::from(c - b'0'));
        *b = rest;
    }
    n
}

impl<'a> Netpbm<'a> {
    pub fn parse(b: &'a [u8], limit: usize) -> Result<Self, &'static str> {
        let magic = b[1];
        if magic == b'7' {
            return Self::parse_pam(&b[2..], limit);
        }
        let mut data = &b[2..];
        let w = number(&mut data, true).unwrap_or(0.) as usize;
        let h = number(&mut data, true).unwrap_or(0.) as usize;
        let max = if matches!(magic, b'1' | b'4') {
            1.
        } else {
            number(&mut data, true).unwrap_or(255.)
        };
        if w.saturating_mul(h) > limit / 4 {
            return Err("image exceeds memory budget");
        }
        if w == 0 || h == 0 {
            return Err("invalid image dimensions");
        }
        // Consume a trailing header comment without skipping whitespace-valued binary pixels.
        let look = data
            .iter()
            .position(|c| !matches!(c, b' ' | b'\t'))
            .unwrap_or(data.len());
        let end = &data[look..];
        if end.starts_with(b"#") {
            data = &end[end
                .iter()
                .position(|c| matches!(c, b'\r' | b'\n'))
                .unwrap_or(end.len())..];
        }
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        } else if matches!(data.first(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            data = &data[1..];
        }
        if magic == b'6'
            && data.len()
                < w.saturating_mul(h)
                    .saturating_mul(if max > 255. { 6 } else { 3 })
        {
            return Err("Truncated PPM raster");
        }
        Ok(Self {
            magic,
            width: w,
            height: h,
            channels: if matches!(magic, b'3' | b'6') { 3 } else { 1 },
            max,
            data,
        })
    }

    fn parse_pam(mut data: &'a [u8], limit: usize) -> Result<Self, &'static str> {
        let mut fields = [None; 4];
        let mut tuple = None;
        loop {
            let end = data
                .iter()
                .position(|&c| c == b'\n')
                .ok_or("Invalid PAM header")?;
            let line = std::str::from_utf8(&data[..end]).map_err(|_| "Invalid PAM header")?;
            data = &data[end + 1..];
            let line = line.split('#').next().unwrap().trim_ascii();
            if line.is_empty() {
                continue;
            }
            let (key, value) = line.split_once([' ', '\t']).unwrap_or((line, ""));
            let value = value.trim_ascii();
            let index = match key {
                "ENDHDR" if value.is_empty() => break,
                "WIDTH" => 0,
                "HEIGHT" => 1,
                "DEPTH" => 2,
                "MAXVAL" => 3,
                "TUPLTYPE" => {
                    if tuple.replace(value).is_some() {
                        return Err("Unsupported PAM tuple");
                    }
                    continue;
                }
                _ => return Err("Invalid PAM header"),
            };
            if fields[index].is_some() || !value.bytes().all(|c| c.is_ascii_digit()) {
                return Err("Invalid PAM header");
            }
            fields[index] = Some(value.parse::<usize>().map_err(|_| "Invalid PAM header")?);
        }
        let [Some(width), Some(height), Some(channels), Some(max)] = fields else {
            return Err("Invalid PAM header");
        };
        if !(1..=65535).contains(&max) {
            return Err("Invalid PAM header");
        }
        let supported = match tuple {
            None => (1..=4).contains(&channels),
            Some("BLACKANDWHITE") => channels == 1 && max == 1,
            Some("BLACKANDWHITE_ALPHA") => channels == 2 && max == 1,
            Some("GRAYSCALE") => channels == 1,
            Some("GRAYSCALE_ALPHA") => channels == 2,
            Some("RGB") => channels == 3,
            Some("RGB_ALPHA") => channels == 4,
            _ => false,
        };
        if !supported {
            return Err("Unsupported PAM tuple");
        }
        if width == 0 || height == 0 {
            return Err("invalid image dimensions");
        }
        let pixels = width
            .checked_mul(height)
            .filter(|&count| count <= limit / 4)
            .ok_or("image exceeds memory budget")?;
        let bytes = pixels
            .checked_mul(channels)
            .and_then(|n| n.checked_mul(if max > 255 { 2 } else { 1 }))
            .ok_or("image exceeds memory budget")?;
        if data.len() < bytes {
            return Err("Truncated PAM raster");
        }
        Ok(Self {
            magic: b'7',
            width,
            height,
            channels: channels as u8,
            max: max as f64,
            data: &data[..bytes],
        })
    }

    pub fn bit_depth(&self) -> u8 {
        if matches!(self.magic, b'1' | b'4') {
            1
        } else if self.max > 255. {
            16
        } else {
            8
        }
    }

    pub fn codec(&self) -> &'static [u8; 4] {
        match self.magic {
            b'1' | b'4' => b"pbm ",
            b'2' | b'5' => b"pgm ",
            b'7' => b"pam ",
            _ => b"ppm ",
        }
    }

    pub fn decode(self) -> Raster {
        let mut data = self.data;
        let mut sample = || {
            let n = if self.magic <= b'3' {
                number(&mut data, false).unwrap_or(0.)
            } else {
                let mut byte = || {
                    data.split_first().map_or(0, |(&c, r)| {
                        data = r;
                        u16::from(c)
                    })
                };
                f64::from(if self.max > 255. {
                    (byte() << 8) | byte()
                } else {
                    byte()
                })
            };
            if self.magic == b'1' {
                if n == 1. { 0 } else { 255 }
            } else if self.max == 255. && n <= 255. {
                n as u8
            } else {
                ((n * 255. / self.max).round() % 256.) as u8
            }
        };
        let pixels = (0..self.width * self.height)
            .map(|i| match self.magic {
                b'4' => {
                    let x = i % self.width;
                    let byte = self
                        .data
                        .get(i / self.width * self.width.div_ceil(8) + x / 8)
                        .copied()
                        .unwrap_or(0);
                    let v = if byte & (0x80 >> (x % 8)) != 0 {
                        0
                    } else {
                        255
                    };
                    [v, v, v, 255]
                }
                _ => {
                    let r = sample();
                    let (g, b) = if self.channels >= 3 {
                        (sample(), sample())
                    } else {
                        (r, r)
                    };
                    let a = if matches!(self.channels, 2 | 4) {
                        sample()
                    } else {
                        255
                    };
                    [r, g, b, a]
                }
            })
            .collect();
        Raster {
            page: Default::default(),
            quantum: None,
            properties: Default::default(),
            resolution: Default::default(),
            width: self.width,
            height: self.height,
            alpha: matches!(self.channels, 2 | 4),
            gray: self.channels < 3,
            density: 72,
            orientation: None,
            pixels,
        }
    }
}
