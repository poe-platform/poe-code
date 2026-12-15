//! ImageMagick resolution settings. Values retain their units and both axes;
//! the older raster density field is only the rounded DPI used by encoders.
#[derive(Clone, Copy)]
pub(super) struct Resolution {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) unit: u8, // 0 unspecified, 1 pixels/inch, 2 pixels/cm, 3 pixels/meter (PNG/BMP)
    pub present: bool,
}
impl Default for Resolution {
    fn default() -> Self {
        Self {
            x: 72.,
            y: 72.,
            unit: 0,
            present: false,
        }
    }
}
#[derive(Clone, Copy, Default)]
pub(super) struct Settings {
    pub density: Option<[Option<f64>; 2]>,
    pub unit: Option<u8>,
}
impl Settings {
    pub fn density(value: &str) -> Result<[Option<f64>; 2], &'static str> {
        let number = |s: &str| {
            let s = s.trim_end_matches(['%', '!', '<', '>', '^', '@']);
            if s.is_empty() {
                return Ok(None);
            }
            s.parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .map(Some)
                .ok_or("invalid density")
        };
        let mut parts = value.split(['x', 'X']);
        let x = number(parts.next().unwrap_or(""))?;
        let y = number(parts.next().unwrap_or(""))?.or(x);
        if x.is_none() && y.is_none() {
            return Err("invalid density");
        }
        Ok([x, y])
    }
    pub fn unit(value: &str) -> Result<u8, &'static str> {
        match value.to_ascii_lowercase().as_str() {
            "undefined" => Ok(0),
            "pixelsperinch" => Ok(1),
            "pixelspercentimeter" => Ok(2),
            _ => Err("invalid resolution units"),
        }
    }
    pub fn apply(self, image: &mut super::png_pixels::Raster) {
        if self.density.is_none() && self.unit.is_none_or(|unit| unit == 0) {
            return;
        }
        let r = &mut image.resolution;
        // Keep source PNG/BMP integer values exact until a setting needs the
        // centimeters used by ImageMagick. Re-encoding must not drift by 1 ppm.
        if r.unit == 3 {
            r.x /= 100.;
            r.y /= 100.;
            r.unit = 2;
        }
        if let Some(unit) = self.unit.filter(|&unit| unit != 0) {
            let factor = match (r.unit, unit) {
                (1, 2) => 1. / 2.54,
                (2, 1) => 2.54,
                _ => 1.,
            };
            r.x *= factor;
            r.y *= factor;
            r.unit = unit;
            r.present = true;
        }
        if let Some([x, y]) = self.density {
            if let Some(x) = x {
                r.x = x;
            }
            if let Some(y) = y {
                r.y = y;
            }
            r.present = true;
        }
        if r.present {
            image.density = (r.x * if r.unit == 2 { 2.54 } else { 1. }).round().max(1.) as u32;
        }
    }
}

fn tiff_fields(data: &[u8], directory: Option<usize>) -> Option<(bool, [Option<usize>; 3])> {
    let little = match data.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let u16_at = |at: usize| {
        let v = data.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(v)
        } else {
            u16::from_be_bytes(v)
        })
    };
    let u32_at = |at: usize| {
        let v = data.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(v)
        } else {
            u32::from_be_bytes(v)
        })
    };
    let at = directory.unwrap_or(u32_at(4)? as usize);
    let count = usize::from(u16_at(at)?);
    let mut fields = [None; 3];
    for i in 0..count {
        let entry = at.checked_add(2)?.checked_add(i.checked_mul(12)?)?;
        let tag = u16_at(entry)?;
        let kind = u16_at(entry + 2)?;
        if u32_at(entry + 4)? != 1 {
            continue;
        }
        if (tag == 282 || tag == 283) && kind == 5 {
            let value = u32_at(entry + 8)? as usize;
            data.get(value..value.checked_add(8)?)?;
            fields[usize::from(tag - 282)] = Some(value);
        } else if tag == 296 && kind == 3 {
            data.get(entry + 8..entry + 10)?;
            fields[2] = Some(entry + 8);
        }
    }
    Some((little, fields))
}
impl Resolution {
    pub fn values(self) -> ([f64; 2], &'static str) {
        let scale = if self.unit == 3 { 0.01 } else { 1. };
        let units = match self.unit {
            1 => "PixelsPerInch",
            2 | 3 => "PixelsPerCentimeter",
            _ => "Undefined",
        };
        let fallback = if matches!(self.unit, 2 | 3) {
            72. / 2.54
        } else {
            72.
        };
        (
            [self.x, self.y].map(|v| if v > 0. { v * scale } else { fallback }),
            units,
        )
    }
    pub fn dpi(self, fallback: u32) -> [u32; 2] {
        let factor = match self.unit {
            1 => 1.,
            2 => 2.54,
            3 => 0.0254,
            _ => return [fallback; 2],
        };
        [self.x, self.y].map(|value| {
            if value > 0. {
                (value * factor).round().max(1.) as u32
            } else {
                fallback
            }
        })
    }
    pub fn tiff(data: &[u8], directory: Option<usize>) -> Option<Self> {
        let (little, [Some(x), Some(y), unit]) = tiff_fields(data, directory)? else {
            return None;
        };
        let read = |at| {
            let v = data[at..at + 4].try_into().unwrap();
            if little {
                u32::from_le_bytes(v)
            } else {
                u32::from_be_bytes(v)
            }
        };
        let rational =
            |at| (read(at + 4) != 0).then(|| f64::from(read(at)) / f64::from(read(at + 4)));
        let unit = unit
            .map(|at| {
                let v = data[at..at + 2].try_into().unwrap();
                if little {
                    u16::from_le_bytes(v)
                } else {
                    u16::from_be_bytes(v)
                }
            })
            .unwrap_or(2);
        Some(Self {
            x: rational(x)?,
            y: rational(y)?,
            unit: match unit {
                2 => 1,
                3 => 2,
                _ => 0,
            },
            present: true,
        })
    }
    pub fn read(bytes: &[u8], fallback_dpi: u32) -> Self {
        let mut result = Self {
            x: f64::from(fallback_dpi),
            y: f64::from(fallback_dpi),
            unit: u8::from(fallback_dpi != 72),
            ..Self::default()
        };
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            let mut at = 8;
            let mut physical = false;
            while let Some(header) = bytes.get(at..at + 8) {
                let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
                let Some(end) = at
                    .checked_add(12)
                    .and_then(|n| n.checked_add(len))
                    .filter(|&n| n <= bytes.len())
                else {
                    break;
                };
                let data = &bytes[at + 8..end - 4];
                if &header[4..] == b"pHYs" && len == 9 {
                    let crc = u32::from_be_bytes(bytes[end - 4..end].try_into().unwrap());
                    if terminal_png_rust::png::crc32(&bytes[at + 4..end - 4]) == crc {
                        result.x = f64::from(u32::from_be_bytes(data[..4].try_into().unwrap()));
                        result.y = f64::from(u32::from_be_bytes(data[4..8].try_into().unwrap()));
                        result.unit = if data[8] == 1 { 3 } else { 0 };
                        result.present = true;
                        physical = true;
                    }
                }
                if &header[4..] == b"eXIf" && !physical {
                    let crc = u32::from_be_bytes(bytes[end - 4..end].try_into().unwrap());
                    if terminal_png_rust::png::crc32(&bytes[at + 4..end - 4]) == crc {
                        if let Some(r) = Self::tiff(data, None) {
                            result = r;
                        }
                    }
                }
                at = end;
                if &header[4..] == b"IEND" {
                    break;
                }
            }
        } else if bytes.starts_with(b"\xff\xd8") {
            let mut at = 2;
            while let Some(h) = bytes.get(at..at + 4) {
                if h[0] != 255 || matches!(h[1], 0xda | 0xd9) {
                    break;
                }
                let len = usize::from(u16::from_be_bytes([h[2], h[3]]));
                let Some(end) = at
                    .checked_add(2 + len)
                    .filter(|&n| len >= 2 && n <= bytes.len())
                else {
                    break;
                };
                let data = &bytes[at + 4..end];
                if h[1] == 0xe0 && data.starts_with(b"JFIF\0") && data.len() >= 12 {
                    result = Self {
                        x: f64::from(u16::from_be_bytes([data[8], data[9]])),
                        y: f64::from(u16::from_be_bytes([data[10], data[11]])),
                        unit: if data[7] <= 2 { data[7] } else { 0 },
                        present: true,
                    };
                    // JFIF's untagged 1:1 aspect ratio does not specify 1 DPI.
                    if result.unit == 0 && result.x == 1. && result.y == 1. {
                        result.x = 72.;
                        result.y = 72.;
                    }
                } else if h[1] == 0xe1 && data.starts_with(b"Exif\0\0") {
                    if let Some(r) = Self::tiff(&data[6..], None) {
                        result = r;
                    }
                }
                at = end;
            }
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            let mut at = 12usize;
            while let Some(h) = bytes.get(at..at + 8) {
                let len = u32::from_le_bytes(h[4..].try_into().unwrap()) as usize;
                let Some(end) = at
                    .checked_add(8)
                    .and_then(|n| n.checked_add(len))
                    .filter(|&n| n <= bytes.len())
                else {
                    break;
                };
                if &h[..4] == b"EXIF" {
                    let data = &bytes[at + 8..end];
                    if let Some(r) =
                        Self::tiff(data.strip_prefix(b"Exif\0\0").unwrap_or(data), None)
                    {
                        result = r;
                    }
                }
                let Some(next) = end.checked_add(len % 2) else {
                    break;
                };
                at = next;
            }
        } else if bytes.starts_with(b"BM")
            && bytes.len() >= 46
            && u32::from_le_bytes(bytes[14..18].try_into().unwrap()) >= 40
        {
            result = Self {
                x: f64::from(u32::from_le_bytes(bytes[38..42].try_into().unwrap())),
                y: f64::from(u32::from_le_bytes(bytes[42..46].try_into().unwrap())),
                unit: 3,
                present: true,
            };
        } else if let Some(r) = Self::tiff(bytes, None) {
            result = r;
        } else if super::heif::format(bytes).is_some() {
            result = super::heif::header(bytes).resolution;
        }
        result
    }
    pub fn write_tiff(mut self, data: &mut [u8], directory: Option<usize>) {
        if !self.present {
            return;
        }
        if self.unit == 3 {
            self.x /= 100.;
            self.y /= 100.;
            self.unit = 2;
        }
        if self.x <= 0. && self.y <= 0. {
            // TIFF pages require a usable default; EXIF can mark resolution as
            // unspecified when the setting was cleared.
            self.unit = u8::from(directory.is_some());
            if directory.is_some() {
                self.x = 72.;
                self.y = 72.;
            }
        }
        let Some((little, fields)) = tiff_fields(data, directory) else {
            return;
        };
        for (at, value) in fields[..2].iter().zip([self.x, self.y]) {
            if let Some(at) = *at {
                let denominator = (1_000_000f64)
                    .min(f64::from(u32::MAX) / value.max(1.))
                    .max(1.) as u32;
                let numerator = (value * f64::from(denominator)).round() as u32;
                for (start, n) in [(at, numerator), (at + 4, denominator)] {
                    data[start..start + 4].copy_from_slice(&if little {
                        n.to_le_bytes()
                    } else {
                        n.to_be_bytes()
                    });
                }
            }
        }
        if let Some(at) = fields[2] {
            let unit = u16::from(self.unit) + 1;
            data[at..at + 2].copy_from_slice(&if little {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
    }
    pub fn write(mut self, bytes: &mut Vec<u8>) {
        if !self.present {
            return;
        }
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            let mut at = 8;
            while at + 12 <= bytes.len() {
                let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
                let Some(end) = at
                    .checked_add(12)
                    .and_then(|n| n.checked_add(len))
                    .filter(|&n| n <= bytes.len())
                else {
                    break;
                };
                let kind = &bytes[at + 4..at + 8];
                if kind == b"pHYs" && len == 9 {
                    if self.y <= 0. {
                        bytes.drain(at..end);
                        continue;
                    }
                    let stored = |value: f64| {
                        (match self.unit {
                            1 => value / 2.54 * 100.,
                            2 => value * 100.,
                            _ => value,
                        }) as u32
                    };
                    bytes[at + 8..at + 12].copy_from_slice(&stored(self.x).to_be_bytes());
                    bytes[at + 12..at + 16].copy_from_slice(&stored(self.y).to_be_bytes());
                    bytes[at + 16] = u8::from(self.unit != 0);
                } else if kind == b"eXIf" {
                    self.write_tiff(&mut bytes[at + 8..end - 4], None);
                } else {
                    at = end;
                    continue;
                }
                let crc = terminal_png_rust::png::crc32(&bytes[at + 4..end - 4]);
                bytes[end - 4..end].copy_from_slice(&crc.to_be_bytes());
                at = end;
            }
        } else if bytes.starts_with(b"\xff\xd8") {
            if self.unit == 3 {
                self.x /= 100.;
                self.y /= 100.;
                self.unit = 2;
            }
            let mut at = 2;
            while at + 4 <= bytes.len() && bytes[at] == 255 && !matches!(bytes[at + 1], 0xda | 0xd9)
            {
                let len = usize::from(u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]));
                let Some(end) = at
                    .checked_add(2 + len)
                    .filter(|&n| len >= 2 && n <= bytes.len())
                else {
                    break;
                };
                let marker = bytes[at + 1];
                let data = &mut bytes[at + 4..end];
                if marker == 0xe0 && data.starts_with(b"JFIF\0") && data.len() >= 12 {
                    data[7] = if self.x <= 0. && self.y <= 0. {
                        0
                    } else {
                        self.unit
                    };
                    data[8..10].copy_from_slice(&(self.x as u16).to_be_bytes());
                    data[10..12].copy_from_slice(&(self.y as u16).to_be_bytes());
                } else if marker == 0xe1 && data.starts_with(b"Exif\0\0") {
                    self.write_tiff(&mut data[6..], None);
                }
                at = end;
            }
        } else if bytes.starts_with(b"BM")
            && bytes.len() >= 46
            && u32::from_le_bytes(bytes[14..18].try_into().unwrap()) >= 40
        {
            let scale = match self.unit {
                3 => 1.,
                2 => 100.,
                _ => 1. / 0.0254,
            };
            bytes[38..42].copy_from_slice(&((self.x * scale) as u32).to_le_bytes());
            bytes[42..46].copy_from_slice(&((self.y * scale) as u32).to_le_bytes());
        } else {
            self.write_tiff(bytes, None);
        }
    }
}
