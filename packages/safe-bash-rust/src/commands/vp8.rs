use super::super::y4m::Frame;

pub(super) struct Decoder {
    codec: vp8_decoder::Decoder,
    planes: Vec<u8>,
    limit: usize,
}

impl Decoder {
    pub fn new(limit: usize) -> Result<Self, &'static str> {
        if limit < 64 * 1024 {
            return Err("VP8 decoder exceeds memory budget");
        }
        let mut codec = vp8_decoder::Decoder::new();
        codec.set_max_pixels(((limit - 64 * 1024) / 16) as u64);
        Ok(Self {
            codec,
            planes: Vec::new(),
            limit,
        })
    }

    pub fn decode(&mut self, data: &[u8], remaining: &mut usize) -> Result<(), &'static str> {
        let info = vp8_decoder::frame_info(data).map_err(|_| "Invalid VP8 frame header")?;
        let (width, height) = info
            .dimensions
            .map(|d| (u32::from(d.width), u32::from(d.height)))
            .or_else(|| self.codec.dimensions())
            .ok_or("VP8 stream needs a keyframe")?;
        let pixels = (width as usize)
            .div_ceil(16)
            .saturating_mul(16)
            .saturating_mul((height as usize).div_ceil(16).saturating_mul(16));
        // vp8-decoder 0.1.3 holds four padded I420 buffers, macroblock records,
        // row contexts and coefficient scratch. Reserve 16 bytes per padded pixel
        // plus 64 KiB for that state, the retained/output planes and RGB conversion.
        if pixels > (self.limit - 64 * 1024) / 16 {
            return Err("VP8 decoder exceeds memory budget");
        }
        *remaining = remaining
            .checked_sub(pixels.saturating_add(data.len()))
            .ok_or("VP8 decode work limit exceeded")?;
        if self
            .codec
            .dimensions()
            .is_some_and(|size| size != (width, height))
        {
            // Release the previous size before the codec allocates replacement buffers.
            *self = Self::new(self.limit)?;
        }
        self.planes.clear();
        if let Some(picture) = self
            .codec
            .decode(data)
            .map_err(|_| "Invalid or unsupported VP8 frame")?
        {
            picture.write_i420(&mut self.planes);
        }
        if self.codec.color_space_reserved() {
            return Err("Unsupported VP8 color space");
        }
        Ok(())
    }

    pub fn frame(&self) -> Result<Frame, &'static str> {
        let (width, height) = self
            .codec
            .dimensions()
            .ok_or("VP8 stream needs a keyframe")?;
        if self.planes.is_empty() {
            return Err("VP8 reference-only frame has no picture");
        }
        Ok(Frame::Yuv420 {
            width: width as usize,
            height: height as usize,
            planes: self.planes.clone(),
            truncate_rgb: false,
        })
    }
}
