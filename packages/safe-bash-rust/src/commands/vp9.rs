use super::super::y4m::Frame;
use vp9dec::{DecoderLimits, PlaneData};

pub(super) struct Decoder {
    decoder: vp9dec::Decoder,
    picture: Option<vp9dec::Frame>,
    memory: usize,
}

impl Decoder {
    pub(super) fn new(width: u32, height: u32, limit: usize) -> Result<Self, &'static str> {
        // The decoder pads working planes to 64x64 superblocks. Reserve for
        // eight references, recycled/working planes, mode grids, up to eight
        // superframe outputs (including higher-depth input rejected below), and
        // the RGB conversion. Worker stacks and fixed
        // probability/scratch tables are accounted separately.
        let padded = (width as usize)
            .div_ceil(64)
            .saturating_mul(64)
            .saturating_mul((height as usize).div_ceil(64).saturating_mul(64));
        let tile_workers = (width as usize / 256).clamp(1, 64);
        let filter_workers = if padded >= 512 * 512 {
            (height as usize)
                .div_ceil(64)
                .min((width as usize).div_ceil(128))
                .min(8)
        } else {
            1
        };
        let workers = tile_workers.max(filter_workers).saturating_sub(1);
        let memory = padded
            .saturating_mul(192)
            .saturating_add((workers + 1).saturating_mul(2 * 1024 * 1024));
        if width == 0 || height == 0 || memory > limit {
            return Err("VP9 decoder exceeds memory budget");
        }
        Ok(Self {
            decoder: vp9dec::Decoder::with_limits(DecoderLimits {
                max_width: width,
                max_height: height,
                max_luma_samples: u64::from(width) * u64::from(height),
            }),
            picture: None,
            memory,
        })
    }

    pub(super) fn decode(&mut self, data: &[u8], limit: usize) -> Result<(), &'static str> {
        if self.memory > limit {
            return Err("VP9 decoder exceeds memory budget");
        }
        self.picture = None;
        for decoded in self
            .decoder
            .decode_frame(data)
            .map_err(|_| "Invalid VP9 packet or frame dimensions")?
        {
            if let Some(frame) = decoded.frame {
                if frame.bit_depth != 8 || frame.subsampling_x != 1 || frame.subsampling_y != 1 {
                    return Err("unsupported VP9 pixel format (requires 8-bit YUV420)");
                }
                self.picture = Some(frame);
            }
        }
        Ok(())
    }

    pub(super) fn planes(&self, limit: usize) -> Result<Frame, &'static str> {
        if self.memory > limit {
            return Err("VP9 decoder exceeds memory budget");
        }
        let frame = self
            .picture
            .as_ref()
            .ok_or("VP9 packet has no displayable frame")?;
        let (PlaneData::U8(y), PlaneData::U8(u), PlaneData::U8(v)) = (&frame.y, &frame.u, &frame.v)
        else {
            return Err("unsupported VP9 pixel format");
        };
        let mut planes = Vec::with_capacity(y.len() + u.len() + v.len());
        planes.extend_from_slice(y);
        planes.extend_from_slice(u);
        planes.extend_from_slice(v);
        Ok(Frame::Yuv420 {
            width: frame.width as usize,
            height: frame.height as usize,
            planes,
            truncate_rgb: false,
        })
    }
}
