use super::super::y4m::Frame;
use rust_h265::{DecodeLimits, Decoder as Codec, PixelData, parse_nal};

pub(super) struct Decoder {
    codec: Codec,
    picture: Option<rust_h265::Frame>,
    length_size: usize,
    dimensions: (usize, usize),
    limit: usize,
}

impl Decoder {
    pub fn new(
        config: &[u8],
        dimensions: (usize, usize),
        limit: usize,
    ) -> Result<Self, &'static str> {
        if config.len() < 23 || config[0] != 1 {
            return Err("Invalid HEVC configuration");
        }
        if config[16] & 3 != 1 || config[17] & 7 != 0 || config[18] & 7 != 0 {
            return Err("HEVC decoding requires 8-bit 4:2:0 video");
        }
        // The codec's limit covers one padded picture and its reconstruction
        // tables. Allow for 16 reference pictures, parameter sets, scratch,
        // the retained picture, output planes and RGB conversion together.
        let available = limit
            .checked_sub(1024 * 1024)
            .ok_or("HEVC decoder exceeds memory budget")?;
        let mut decoder = Self {
            codec: Codec::with_limits(DecodeLimits {
                max_picture_pixels: (available / 64) as u64,
                max_picture_memory_bytes: (available / 64) as u64,
            }),
            picture: None,
            length_size: usize::from(config[21] & 3) + 1,
            dimensions,
            limit,
        };
        let mut rest = &config[23..];
        let mut parameters = 0u8;
        for _ in 0..config[22] {
            let header = rest.get(..3).ok_or("Truncated HEVC configuration")?;
            let kind = header[0] & 63;
            let count = u16::from_be_bytes([header[1], header[2]]);
            rest = &rest[3..];
            for _ in 0..count {
                let nal = take_nal(&mut rest, 2)?;
                if nal.first().is_none_or(|b| (b >> 1) & 63 != kind) {
                    return Err("Invalid HEVC parameter set");
                }
                if matches!(kind, 32..=34) {
                    parameters |= 1 << (kind - 32);
                    decoder.push(nal)?;
                }
            }
        }
        if !rest.is_empty() || parameters != 7 {
            return Err("Invalid or missing HEVC parameter sets");
        }
        Ok(decoder)
    }

    fn push(&mut self, data: &[u8]) -> Result<(), &'static str> {
        // Parsing an escaped NAL may retain an RBSP and escape-position table.
        if data.len() > self.limit / 8 {
            return Err("HEVC packet exceeds memory budget");
        }
        let nal = parse_nal(data).ok_or("Invalid HEVC NAL header")?;
        if nal.nuh_layer_id != 0 {
            return Err("Unsupported HEVC enhancement layer");
        }
        if let Some(frame) = self.codec.decode_nal(&nal).map_err(|error| match error {
            rust_h265::DecodeError::ResourceLimit(_) => "HEVC decoder exceeds memory budget",
            _ => "Invalid or unsupported HEVC frame",
        })? {
            if self.picture.is_some() {
                return Err("Multiple HEVC pictures in one MP4 sample");
            }
            self.picture = Some(frame);
        }
        Ok(())
    }

    pub fn decode(
        &mut self,
        mut data: &[u8],
        remaining: &mut usize,
    ) -> Result<Frame, &'static str> {
        self.picture = None;
        let mut slices = 0;
        while !data.is_empty() {
            let nal = take_nal(&mut data, self.length_size)?;
            *remaining = remaining
                .checked_sub(
                    nal.len()
                        .saturating_add(self.dimensions.0.saturating_mul(self.dimensions.1)),
                )
                .ok_or("HEVC decode work limit exceeded")?;
            if nal.first().is_some_and(|b| (b >> 1) & 63 < 32) {
                slices += 1;
            }
            self.push(nal)?;
        }
        if slices == 0 {
            return Err("HEVC sample contains no picture");
        }
        // MP4 samples are complete access units. An AUD finishes the current
        // picture without flushing reference state or resetting the sequence.
        self.push(&[70, 1, 16])?;
        let frame = self.picture.as_ref().ok_or("Incomplete HEVC picture")?;
        if frame.bit_depth != 8 || frame.chroma_format_idc != 1 {
            return Err("HEVC decoding requires 8-bit 4:2:0 video");
        }
        if (frame.width as usize, frame.height as usize) != self.dimensions {
            return Err("HEVC picture dimensions differ from MP4 sample entry");
        }
        let picture = self.picture.take().unwrap();
        let (PixelData::U8(y), PixelData::U8(u), PixelData::U8(v)) =
            (picture.y, picture.u, picture.v)
        else {
            return Err("HEVC decoding requires 8-bit 4:2:0 video");
        };
        let mut planes = Vec::with_capacity(y.len() + u.len() + v.len());
        planes.extend_from_slice(&y);
        planes.extend_from_slice(&u);
        planes.extend_from_slice(&v);
        Ok(Frame::Yuv420 {
            width: self.dimensions.0,
            height: self.dimensions.1,
            planes,
            truncate_rgb: false,
        })
    }
}

fn take_nal<'a>(data: &mut &'a [u8], length_size: usize) -> Result<&'a [u8], &'static str> {
    let header = data.get(..length_size).ok_or("Truncated HEVC NAL length")?;
    let length = header
        .iter()
        .fold(0usize, |n, &byte| (n << 8) | usize::from(byte));
    if length < 2 {
        return Err("Invalid HEVC NAL length");
    }
    let (nal, rest) = data[length_size..]
        .split_at_checked(length)
        .ok_or("Truncated HEVC NAL payload")?;
    *data = rest;
    Ok(nal)
}
