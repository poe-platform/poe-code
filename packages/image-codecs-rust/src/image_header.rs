//! PNG and JPEG dimensions, density, and EXIF orientation.
use mcp_protocol_rust::cooperate::{block_on, yield_now};
pub struct Png<'a> {
    pub ihdr: Option<&'a [u8]>,
    pub palette: &'a [u8],
    pub transparency: Option<&'a [u8]>,
    pub density: u32,
    pub orientation: Option<u8>,
    pub truncated: bool,
    pub gamma: Option<u32>,
    pub srgb: bool,
    pub color_profile: bool,
}

impl<'a> Png<'a> {
    pub fn read(
        bytes: &'a [u8],
        idat: impl FnMut(&'a [u8]) -> Result<(), &'static str>,
    ) -> Result<Self, &'static str> {
        block_on(Self::read_async(bytes, idat))
    }
    pub async fn read_async(
        bytes: &'a [u8],
        mut idat: impl FnMut(&'a [u8]) -> Result<(), &'static str>,
    ) -> Result<Self, &'static str> {
        let mut chunks = bytes
            .strip_prefix(b"\x89PNG\r\n\x1a\n")
            .ok_or("Input buffer contains unsupported image format")?;
        let mut result = Self {
            ihdr: None,
            palette: &[],
            transparency: None,
            density: 72,
            orientation: None,
            truncated: false,
            gamma: None,
            srgb: false,
            color_profile: false,
        };
        let mut ended = false;
        let mut image_data = false;
        let mut image_data_ended = false;
        while chunks.len() >= 8 {
            yield_now().await;
            let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
            if result.ihdr.is_none() && (&chunks[4..8] != b"IHDR" || len != 13) {
                return Err("PNG must start with a 13-byte IHDR chunk");
            }
            let Some(data) = chunks[8..].get(..len) else {
                result.truncated = true;
                break;
            };
            let Some(rest) = chunks[8 + len..].get(4..) else {
                result.truncated = true;
                break;
            };
            let checksum = u32::from_be_bytes(chunks[8 + len..12 + len].try_into().unwrap());
            // A discarded ancillary chunk still ends the consecutive IDAT run.
            image_data_ended |= image_data && &chunks[4..8] != b"IDAT";
            if crate::png::crc32_async(&chunks[4..8 + len]).await != checksum {
                if chunks[4] & 32 == 0 {
                    return Err("PNG critical chunk CRC mismatch");
                }
                chunks = rest;
                continue;
            }
            match &chunks[4..8] {
                b"IHDR" => {
                    if result.ihdr.is_some() {
                        return Err("Duplicate PNG IHDR chunk");
                    }
                    result.ihdr = Some(data);
                }
                b"pHYs" if len >= 9 => {
                    let x = u32::from_be_bytes(data[..4].try_into().unwrap());
                    if x > 0 {
                        result.density = if data[8] == 1 {
                            (f64::from(x) * 0.0254).round().max(1.) as u32
                        } else {
                            x
                        };
                    }
                }
                b"eXIf" => {
                    if let Some((dpi, orientation)) = exif(data) {
                        result.density = dpi.unwrap_or(result.density);
                        result.orientation = orientation.or(result.orientation);
                    }
                }
                b"gAMA" if len == 4 => {
                    let gamma = u32::from_be_bytes(data.try_into().unwrap());
                    if gamma > 0 {
                        result.gamma = Some(gamma);
                    }
                }
                b"sRGB" if len == 1 && data[0] <= 3 => result.srgb = true,
                b"iCCP" => result.color_profile = true,
                b"PLTE" => {
                    let h = result.ihdr.unwrap();
                    if h[9] == 3
                        && (len == 0
                            || len > 768
                            || !len.is_multiple_of(3)
                            || !result.palette.is_empty())
                    {
                        return Err("Invalid PNG palette");
                    }
                    result.palette = data;
                }
                b"tRNS" if !image_data && result.transparency.is_none() => {
                    let valid = match result.ihdr.unwrap()[9] {
                        0 => len == 2,
                        2 => len == 6,
                        3 => len > 0 && len <= result.palette.len() / 3,
                        _ => false,
                    };
                    if valid {
                        result.transparency = Some(data);
                    }
                }
                b"IDAT" => {
                    if result.ihdr.unwrap()[9] == 3 && result.palette.is_empty() {
                        return Err("Missing PNG palette");
                    }
                    image_data = true;
                    if !image_data_ended {
                        for chunk in data.chunks(64 * 1024) {
                            idat(chunk)?;
                            yield_now().await;
                        }
                    }
                }
                b"IEND" => {
                    if len != 0 {
                        return Err("Invalid PNG end chunk");
                    }
                    ended = true;
                    break;
                }
                _ if chunks[4] & 32 == 0 => return Err("Unsupported PNG critical chunk"),
                _ => {}
            }
            chunks = rest;
        }
        result.truncated |= !ended;
        Ok(result)
    }
}

pub fn exif(data: &[u8]) -> Option<(Option<u32>, Option<u8>)> {
    let tiff = data.strip_prefix(b"Exif\0\0").unwrap_or(data);
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |b: &[u8]| {
        let pair = [b[0], b[1]];
        if little {
            u16::from_le_bytes(pair)
        } else {
            u16::from_be_bytes(pair)
        }
    };
    let u32_at = |b: &[u8]| {
        let word = b[..4].try_into().unwrap();
        if little {
            u32::from_le_bytes(word)
        } else {
            u32::from_be_bytes(word)
        }
    };
    let header = tiff.get(..8)?;
    if u16_at(&header[2..]) != 42 {
        return None;
    }
    let ifd = tiff.get(u32_at(&header[4..]) as usize..)?;
    let entries = u16_at(ifd.get(..2)?);
    let (mut resolution, mut unit, mut orientation) = (None, 2, None);
    for entry in ifd[2..].as_chunks::<12>().0.iter().take(entries.into()) {
        let ty = u16_at(&entry[2..]);
        let offset = u32_at(&entry[8..]);
        match u16_at(entry) {
            0x0112 => {
                let value = if ty == 3 {
                    u32::from(u16_at(&entry[8..]))
                } else {
                    offset
                };
                if (1..=8).contains(&value) {
                    orientation = Some(value as u8);
                }
            }
            0x0128 => {
                let units = if ty == 3 {
                    u32::from(u16_at(&entry[8..]))
                } else {
                    offset
                };
                if matches!(units, 2 | 3) {
                    unit = units;
                }
            }
            0x011a if ty == 5 => {
                if let Some(r) = tiff.get(offset as usize..).and_then(|b| b.get(..8)) {
                    let denominator = u32_at(&r[4..]);
                    if denominator != 0 {
                        resolution = Some(f64::from(u32_at(r)) / f64::from(denominator));
                    }
                }
            }
            _ => {}
        }
    }
    let density = resolution
        .filter(|&n| n > 0.)
        .map(|n| (n * if unit == 3 { 2.54 } else { 1. }).round() as u32);
    Some((density, orientation))
}

pub struct Jpeg {
    pub width: u32,
    pub height: u32,
    pub channels: u8,
    pub density: u32,
    pub orientation: Option<u8>,
}

// Length-bearing segments may contain any bytes, including EOI. Within an
// entropy-coded scan FF00 is an escaped FF and restart markers have no length.
fn jpeg_segment<'a>(data: &mut &'a [u8]) -> Option<(u8, &'a [u8])> {
    let start = data.iter().position(|&b| b == 255)?;
    let index = start + data[start..].iter().position(|&b| b != 255)?;
    let marker = data[index];
    *data = &data[index + 1..];
    if matches!(marker, 0 | 1 | 0xd0..=0xd9) {
        return Some((marker, &[]));
    }
    let length = usize::from(u16::from_be_bytes(data.get(..2)?.try_into().ok()?));
    let payload = data.get(2..length)?;
    *data = &data[length..];
    Some((marker, payload))
}

pub fn jpeg_length(bytes: &[u8]) -> Option<usize> {
    let mut data = bytes.strip_prefix(b"\xff\xd8")?;
    loop {
        if jpeg_segment(&mut data)?.0 == 0xd9 {
            return Some(bytes.len() - data.len());
        }
    }
}

pub fn jpeg(bytes: &[u8]) -> Result<Jpeg, &'static str> {
    let mut data = bytes
        .strip_prefix(b"\xff\xd8")
        .ok_or("Invalid JPEG image")?;
    let mut dpi = 72;
    let mut orientation = None;
    while let Some((marker, payload)) = jpeg_segment(&mut data) {
        match marker {
            0xd9 => break,
            0xe0 if payload.len() >= 12 && payload.starts_with(b"JFIF\0") => {
                let x = u16::from_be_bytes([payload[8], payload[9]]);
                if x > 0 {
                    dpi = match payload[7] {
                        1 => x.into(),
                        2 => (f64::from(x) * 2.54).round() as u32,
                        _ => dpi,
                    };
                }
            }
            0xe1 => {
                if let Some((d, o)) = exif(payload) {
                    dpi = d.unwrap_or(dpi);
                    orientation = o.or(orientation);
                }
            }
            0xc0..=0xc2 => {
                let byte = |i: usize| u32::from(payload.get(i).copied().unwrap_or(0));
                let (w, h) = ((byte(3) << 8) | byte(4), (byte(1) << 8) | byte(2));
                if w == 0 || h == 0 {
                    break;
                }
                let ch = match byte(5) {
                    1 => 1,
                    4 => 4,
                    _ => 3,
                };
                return Ok(Jpeg {
                    width: w,
                    height: h,
                    channels: ch,
                    density: dpi,
                    orientation,
                });
            }
            _ => (),
        }
    }
    Err("Invalid JPEG dimensions")
}

pub fn encode_exif(orientation: u8, density: u32) -> Vec<u8> {
    let mut tiff = b"II\x2a\0\x08\0\0\0\x04\0".to_vec();
    // Two rationals follow the four IFD entries and the next-IFD offset.
    for (tag, ty, value) in [
        (0x0112u16, 3u16, u32::from(orientation)),
        (0x011a, 5, 62),
        (0x011b, 5, 70),
        (0x0128, 3, 2),
    ] {
        tiff.extend_from_slice(&tag.to_le_bytes());
        tiff.extend_from_slice(&ty.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&value.to_le_bytes());
    }
    for value in [0, density.max(1), 1, density.max(1), 1] {
        tiff.extend_from_slice(&value.to_le_bytes());
    }
    tiff
}
