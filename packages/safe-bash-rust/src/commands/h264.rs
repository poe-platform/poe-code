// H.264 sequence parameters use MSB-first bits and unsigned/signed Exp-Golomb codes.
#[path = "h264_concat.rs"]
pub(super) mod concat;

struct Bits<'a, const PAD: bool> {
    bytes: &'a [u8],
    at: usize,
}
impl<const PAD: bool> Bits<'_, PAD> {
    fn read(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for i in 0..n {
            let Some(&byte) = self.bytes.get(self.at / 8) else {
                return PAD.then(|| v.checked_shl(n - i).unwrap_or(0));
            };
            v = v << 1 | u32::from((byte >> (7 - self.at % 8)) & 1);
            self.at += 1;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut n = 0;
        while self.read(1)? == 0 && (!PAD || self.at / 8 < self.bytes.len()) {
            n += 1;
            if n > 31 {
                return None;
            }
        }
        Some((1u32 << n) - 1 + self.read(n)?)
    }
    fn se(&mut self) -> Option<i64> {
        let n = i64::from(self.ue()?);
        Some(if n & 1 == 0 { -n / 2 } else { (n + 1) / 2 })
    }
}
fn rbsp(input: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(input.len());
    let mut zeros = 0;
    for &b in input {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        bytes.push(b);
        zeros = if b == 0 { zeros + 1 } else { 0 };
    }
    bytes
}
pub(super) struct Sequence {
    pub width: u32,
    pub height: u32,
    pub sar: (u32, u32),
    pub fps: Option<f64>,
    pub reorder: Option<usize>,
    pub pix_fmt: &'static str,
    pub profile: String,
    id: u32,
    frame_num: u32,
    poc: Option<u32>,
    pub(super) frame_only: bool,
    mb_width: u64,
    mb_height: u64,
    crop_left: u32,
    crop_top: u32,
}
impl Sequence {
    pub(super) fn from_config(config: &[u8]) -> Option<Self> {
        if config.get(5)? & 31 == 0 {
            return None;
        }
        Self::parse::<false>(config.get(8..8 + usize::from(super::u16_at(config, 6)))?)
    }

    // The document probe zero-fills missing SPS fields; decoding requires complete parameters.
    pub(super) fn parse<const PAD: bool>(nal: &[u8]) -> Option<Self> {
        let rbsp = rbsp(nal);
        let mut b = Bits::<PAD> {
            bytes: &rbsp,
            at: if rbsp.first()? & 31 == 7 { 8 } else { 0 },
        };
        let profile = b.read(8)?;
        let flags = b.read(8)?;
        b.read(8)?;
        let id = b.ue()?;
        let (mut chroma, mut separate, mut depth) = (1, false, 0);
        if matches!(
            profile,
            100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
        ) {
            chroma = b.ue()?;
            if chroma > 3 {
                return None;
            }
            if chroma == 3 {
                separate = b.read(1)? != 0
            }
            depth = b.ue()?;
            b.ue()?;
            b.read(1)?;
            if b.read(1)? != 0 {
                for i in 0..if chroma == 3 { 12 } else { 8 } {
                    if b.read(1)? == 0 {
                        continue;
                    }
                    let (mut last, mut next) = (8i64, 8i64);
                    for _ in 0..if i < 6 { 16 } else { 64 } {
                        if next != 0 {
                            next = (last + b.se()?).rem_euclid(256)
                        }
                        if next != 0 {
                            last = next
                        }
                    }
                }
            }
        }
        let frame_num = b.ue()?.checked_add(4)?;
        let poc = match b.ue()? {
            0 => Some(b.ue()?.checked_add(4)?),
            1 => {
                b.read(1)?;
                b.se()?;
                b.se()?;
                let count = b.ue()?;
                if count > 255 {
                    return None;
                }
                for _ in 0..count {
                    b.se()?;
                }
                None
            }
            2 => Some(0),
            _ => return None,
        };
        b.ue()?;
        b.read(1)?;
        let mbw = u64::from(b.ue()?) + 1;
        let mbh = u64::from(b.ue()?) + 1;
        let frame_only = b.read(1)?;
        if frame_only == 0 {
            b.read(1)?;
        }
        b.read(1)?;
        let (mut cropx, mut cropy, mut left, mut top) = (0, 0, 0, 0);
        if b.read(1)? != 0 {
            left = b.ue()?;
            cropx = u64::from(left) + u64::from(b.ue()?);
            top = b.ue()?;
            cropy = u64::from(top) + u64::from(b.ue()?);
        }
        let array = if separate { 0 } else { chroma };
        let vertical = u64::from(2 - frame_only);
        let width = u32::try_from(
            (mbw * 16)
                .saturating_sub(cropx * if array == 0 || array == 3 { 1 } else { 2 })
                .max(1),
        )
        .ok()?;
        let height = u32::try_from(
            (mbh * 16 * vertical)
                .saturating_sub(cropy * vertical * if array == 1 { 2 } else { 1 })
                .max(1),
        )
        .ok()?;
        let vui = b.read(1)? != 0;
        let sar = if vui && b.read(1)? != 0 {
            match b.read(8)? {
                255 => (b.read(16)?.max(1), b.read(16)?.max(1)),
                i => [
                    (1, 1),
                    (1, 1),
                    (12, 11),
                    (10, 11),
                    (16, 11),
                    (40, 33),
                    (24, 11),
                    (20, 11),
                    (32, 11),
                    (80, 33),
                    (18, 11),
                    (15, 11),
                    (64, 33),
                    (160, 99),
                    (4, 3),
                    (3, 2),
                    (2, 1),
                ]
                .get(i as usize)
                .copied()
                .unwrap_or((1, 1)),
            }
        } else {
            (1, 1)
        };
        let fps = (|| {
            if !vui {
                return None;
            }
            if b.read(1)? != 0 {
                b.read(1)?;
            }
            if b.read(1)? != 0 {
                b.read(4)?;
                if b.read(1)? != 0 {
                    b.read(24)?;
                }
            }
            if b.read(1)? != 0 {
                b.ue()?;
                b.ue()?;
            }
            if b.read(1)? == 0 {
                return None;
            }
            let units = b.read(32)?;
            let scale = b.read(32)?;
            b.read(1)?;
            (units != 0 && scale != 0).then(|| f64::from(scale) / (2. * f64::from(units)))
        })();
        let reorder = (|| {
            if !vui { return None; }
            let mut hrd = false;
            for _ in 0..2 {
                if b.read(1)? == 0 { continue; }
                hrd = true;
                let count = b.ue()?;
                if count > 31 { return None; }
                b.read(8)?;
                for _ in 0..=count { b.ue()?; b.ue()?; b.read(1)?; }
                b.read(20)?;
            }
            if hrd { b.read(1)?; }
            b.read(1)?;
            if b.read(1)? == 0 { return None; }
            b.read(1)?;
            for _ in 0..4 { b.ue()?; }
            let count = b.ue()? as usize;
            (count <= 16).then_some(count)
        })();
        let pix_fmt = match (chroma, depth > 0) {
            (0, _) => "gray",
            (2, true) => "yuv422p10le",
            (2, false) => "yuv422p",
            (3, true) => "yuv444p10le",
            (3, false) => "yuv444p",
            (_, true) => "yuv420p10le",
            _ => "yuv420p",
        };
        let profile = match profile {
            66 if flags & 64 != 0 => "Constrained Baseline".into(),
            66 => "Baseline".into(),
            77 => "Main".into(),
            88 => "Extended".into(),
            100 => "High".into(),
            110 => "High 10".into(),
            122 => "High 4:2:2".into(),
            244 => "High 4:4:4 Predictive".into(),
            v => format!("Profile {v}"),
        };
        Some(Self {
            width,
            height,
            sar,
            fps,
            reorder,
            pix_fmt,
            profile,
            id,
            frame_num,
            poc,
            frame_only: frame_only != 0,
            mb_width: mbw,
            mb_height: mbh,
            crop_left: left,
            crop_top: top,
        })
    }
}

use super::super::png_pixels::Raster;

// Progressive Baseline I/P pictures. The decoder retains reference frames;
// macroblocks also serve the existing image, planar output and IDR promotion paths.
pub(super) const INVALID_PACKET: &str = "H.264 packet decode failed (-1094995529)";

pub(super) struct Pcm {
    seq: Sequence,
    length: usize,
    pps_id: u32,
    decoder: rusty_h264_decoder::Decoder,
    limit: usize,
    blocks: Vec<[u8; 384]>,
    next: usize,
}
impl Pcm {
    pub(super) fn new(seq: Sequence, config: &[u8], limit: usize) -> Result<Self, &'static str> {
        let unsupported = "unsupported H.264 picture parameters";
        if !seq.frame_only
            || seq.pix_fmt != "yuv420p"
            || seq.frame_num > 16
            || seq.poc.is_none_or(|n| n > 16)
            || config.get(5).is_none_or(|v| v & 31 != 1)
        {
            return Err(unsupported);
        }
        let length = usize::from(config[4] & 3) + 1;
        let pps = 8 + usize::from(super::u16_at(config, 6));
        if config.get(pps) != Some(&1) {
            return Err(unsupported);
        }
        let size = usize::from(super::u16_at(config, pps + 1));
        let n = config.get(pps + 3..pps + 3 + size).ok_or(unsupported)?;
        let params = (|| {
            if n.first()? & 31 != 8 {
                return None;
            }
            let raw = rbsp(&n[1..]);
            let mut b = Bits::<false> { bytes: &raw, at: 0 };
            let id = b.ue()?;
            if b.ue()? != seq.id || b.read(1)? != 0 || b.read(1)? != 0 || b.ue()? != 0 {
                return None;
            }
            b.ue()?;
            b.ue()?;
            if b.read(1)? != 0 {
                return None;
            }
            b.read(2)?;
            b.se()?;
            b.se()?;
            b.se()?;
            b.read(1)?;
            b.read(1)?;
            if b.read(1)? != 0 {
                return None;
            }
            Some(id)
        })()
        .ok_or(unsupported)?;
        let count = usize::try_from(seq.mb_width.saturating_mul(seq.mb_height))
            .map_err(|_| "image exceeds memory budget")?;
        if count > limit / 384
            || u64::from(seq.crop_left) * 2 + u64::from(seq.width) > seq.mb_width * 16
            || u64::from(seq.crop_top) * 2 + u64::from(seq.height) > seq.mb_height * 16
        {
            return Err("image exceeds memory budget");
        }
        let sps = config.get(8..8 + usize::from(super::u16_at(config, 6))).ok_or(unsupported)?;
        let parsed = rusty_h264_decoder::Sps::parse(&rbsp(&sps[1..])).map_err(|_| unsupported)?;
        if parsed.max_num_ref_frames > 16 || parsed.gaps_in_frame_num_allowed {
            return Err(unsupported);
        }
        // Padded reference planes, motion grids, the current/recycled pictures,
        // planar/RGB output and fixed decoder tables must fit before decoding.
        let memory = (parsed.coded_width() + 64)
            .checked_mul(parsed.coded_height() + 64)
            .and_then(|n| n.checked_mul(16 * (parsed.max_num_ref_frames as usize + 4)))
            .and_then(|n| n.checked_add(65_536));
        if memory.is_none_or(|n| n > limit) {
            return Err("H.264 decoder exceeds memory budget");
        }
        let mut decoder = rusty_h264_decoder::Decoder::new();
        let mut headers = Vec::new();
        for nal in [sps, n] {
            headers.extend_from_slice(&[0, 0, 0, 1]);
            headers.extend_from_slice(nal);
        }
        decoder.decode(&headers).map_err(|_| unsupported)?;
        Ok(Self {
            seq,
            length,
            pps_id: params,
            decoder,
            limit,
            blocks: vec![[0; 384]; count],
            next: 0,
        })
    }
    pub(super) fn decode(&mut self, mut data: &[u8]) -> Result<(), &'static str> {
        let invalid = "unsupported or truncated H.264 slice";
        if data.len() > self.limit / 8 {
            return Err("H.264 packet exceeds memory budget");
        }
        let mut slice = None;
        let mut end_marker = false;
        while !data.is_empty() {
            let (prefix, rest) = data.split_at_checked(self.length).ok_or(INVALID_PACKET)?;
            let len = prefix.iter().fold(0usize, |n, &v| n << 8 | usize::from(v));
            let (nal, rest) = rest.split_at_checked(len).ok_or(INVALID_PACKET)?;
            data = rest;
            let head = *nal.first().ok_or(INVALID_PACKET)?;
            let kind = head & 31;
            if matches!(kind, 6..=12) {
                // Use only the admitted configuration. In-band parameter sets
                // must not change dimensions or allocate additional decoder state.
                end_marker |= matches!(kind, 10 | 11);
                continue;
            }
            if kind == 0 || head & 0x80 != 0 {
                return Err(INVALID_PACKET);
            }
            if slice.is_some() || !matches!(kind, 1 | 5) {
                return Err(invalid);
            }
            let raw = rbsp(&nal[1..]);
            let mut b = Bits::<false> { bytes: &raw, at: 0 };
            let first = b.ue().ok_or(INVALID_PACKET)?;
            let ty = b.ue().ok_or(INVALID_PACKET)?;
            let pps = b.ue().ok_or(INVALID_PACKET)?;
            let p = matches!(ty, 0 | 5);
            if first != 0 || (!p && !matches!(ty, 2 | 7))
                || p && (kind == 5 || self.next == 0) || pps != self.pps_id
            {
                return Err(invalid);
            }
            slice = Some(nal);
        }
        let nal = slice.ok_or(if end_marker {
            "H.264 stream did not decode every picture"
        } else {
            INVALID_PACKET
        })?;
        let mut annex_b = Vec::with_capacity(nal.len() + 4);
        annex_b.extend_from_slice(&[0, 0, 0, 1]);
        annex_b.extend_from_slice(nal);
        let frame = self.decoder.decode(&annex_b)
            .map_err(|_| INVALID_PACKET)?.ok_or(INVALID_PACKET)?;
        if frame.width != self.seq.width as usize || frame.height != self.seq.height as usize {
            return Err(INVALID_PACKET);
        }
        for (plane, offset, block_width, w, h, crop_x, crop_y) in [
            (&frame.y, 0, 16, frame.width, frame.height, self.seq.crop_left as usize * 2, self.seq.crop_top as usize * 2),
            (&frame.u, 256, 8, frame.width / 2, frame.height / 2, self.seq.crop_left as usize, self.seq.crop_top as usize),
            (&frame.v, 320, 8, frame.width / 2, frame.height / 2, self.seq.crop_left as usize, self.seq.crop_top as usize),
        ] {
            for row in 0..h {
                for col in 0..w {
                    let (x, y) = (col + crop_x, row + crop_y);
                    let block = &mut self.blocks[y / block_width * self.seq.mb_width as usize + x / block_width];
                    block[offset + y % block_width * block_width + x % block_width] = plane[row * w + col];
                }
            }
        }
        self.decoder.recycle_frame(frame);
        self.next += 1;
        Ok(())
    }
    // sliceMp4 promotes a predictive first sample to an IDR. Subsequent skips
    // must see the promoted pixels, including the RGBA -> YUV rounding.
    pub(super) fn promote(&mut self, w: usize, h: usize, limit: usize) -> Result<(), &'static str> {
        let (dw, dh) = (
            self.seq.mb_width as usize * 16,
            self.seq.mb_height as usize * 16,
        );
        if w == 0
            || h == 0
            || w.div_ceil(16) != dw / 16
            || h.div_ceil(16) != dh / 16
            || dw.saturating_mul(dh) > limit / 4
        {
            return Err("unsupported H.264 slice promotion dimensions");
        }
        self.blocks = macroblocks(self.image((w, h), false, limit)?, limit)?;
        // Future predictive pictures must reference the promoted pixels too.
        let idr = self.idr(limit)?;
        self.decode(&idr)?;
        Ok(())
    }
    pub(super) fn idr(&self, limit: usize) -> Result<Vec<u8>, &'static str> {
        encode_slice(&self.blocks, &[], 0, limit)
    }
    pub(super) fn planes(&self, limit: usize) -> Result<super::super::y4m::Frame, &'static str> {
        let (width, height) = (self.seq.width as usize, self.seq.height as usize);
        if width.saturating_mul(height) > limit / 4 {
            return Err("image exceeds memory budget");
        }
        let mut planes = Vec::with_capacity(width * height + 2 * width.div_ceil(2) * height.div_ceil(2));
        for (offset, block_width, w, h, crop_x, crop_y) in [
            (0, 16, width, height, self.seq.crop_left as usize * 2, self.seq.crop_top as usize * 2),
            (256, 8, width.div_ceil(2), height.div_ceil(2), self.seq.crop_left as usize, self.seq.crop_top as usize),
            (320, 8, width.div_ceil(2), height.div_ceil(2), self.seq.crop_left as usize, self.seq.crop_top as usize),
        ] {
            for row in crop_y..crop_y + h {
                for col in crop_x..crop_x + w {
                    let block = &self.blocks[row / block_width * self.seq.mb_width as usize + col / block_width];
                    planes.push(block[offset + row % block_width * block_width + col % block_width]);
                }
            }
        }
        Ok(super::super::y4m::Frame::Yuv420 { width, height, planes, truncate_rgb: false })
    }
    pub(super) fn image(
        &self,
        track: (usize, usize),
        filtered: bool,
        limit: usize,
    ) -> Result<Raster, &'static str> {
        let sw = self.seq.width as usize;
        let sh = self.seq.height as usize;
        let (w, h) = if filtered { (sw, sh) } else { track };
        let count = w
            .checked_mul(h)
            .filter(|&n| n <= limit / 4)
            .ok_or("image exceeds memory budget")?;
        let mut pixels = Vec::with_capacity(count);
        for i in 0..count {
            let (x, y) = (
                i % sw + self.seq.crop_left as usize * 2,
                i / sw + self.seq.crop_top as usize * 2,
            );
            if i / sw >= sh {
                pixels.push([0; 4]);
                continue;
            }
            let mb = &self.blocks[y / 16 * self.seq.mb_width as usize + x / 16];
            let uv = (y % 16 / 2) * 8 + x % 16 / 2;
            pixels.push(super::super::y4m::bt601(
                i32::from(mb[(y % 16) * 16 + x % 16]) - 16,
                i32::from(mb[256 + uv]) - 128,
                i32::from(mb[320 + uv]) - 128,
            ));
        }
        Ok(Raster {
            page: Default::default(),
            quantum: None, properties: Default::default(),
            resolution: Default::default(),
            width: w,
            height: h,
            pixels,
            alpha: false,
            gray: false,
            density: 72,
            orientation: None,
        })
    }
}

pub(super) fn macroblocks(mut im: Raster, limit: usize) -> Result<Vec<[u8; 384]>, &'static str> {
    let (w, h) = (im.width, im.height);
    let (dw, dh) = (w.div_ceil(16).max(1) * 16, h.div_ceil(16).max(1) * 16);
    if dw.saturating_mul(dh) > limit / 4 {
        return Err("image exceeds memory budget");
    }
    if w == 0 || h == 0 {
        im.width = dw;
        im.height = dh;
        im.pixels.resize(dw * dh, [0; 4]);
    } else if w != dw || h != dh {
        im.remap(dw, dh, |r, x, y| r.pixels[y.min(h - 1) * w + x.min(w - 1)])
    }
    let mut planes = Vec::new();
    super::super::y4m::append_planes(&mut planes, &im, limit)?;
    let y_len = dw * dh;
    let mut blocks = vec![[0u8; 384]; dw / 16 * (dh / 16)];
    for (i, mb) in blocks.iter_mut().enumerate() {
        let (x, y) = (i % (dw / 16), i / (dw / 16));
        for row in 0..16 {
            let j = (y * 16 + row) * dw + x * 16;
            mb[row * 16..row * 16 + 16].copy_from_slice(&planes[j..j + 16]);
        }
        for row in 0..8 {
            let j = (y * 8 + row) * (dw / 2) + x * 8;
            for (plane, base) in [(y_len, 256), (y_len + y_len / 4, 320)] {
                mb[base + row * 8..base + row * 8 + 8]
                    .copy_from_slice(&planes[plane + j..plane + j + 8]);
            }
        }
    }
    Ok(blocks)
}

#[derive(Default)]
struct BitWriter {
    bytes: Vec<u8>,
    used: u8,
}
impl BitWriter {
    fn bits(&mut self, value: u32, n: u32) {
        for shift in (0..n).rev() {
            if self.used == 0 {
                self.bytes.push(0)
            }
            *self.bytes.last_mut().unwrap() |= (((value >> shift) & 1) as u8) << (7 - self.used);
            self.used = (self.used + 1) % 8;
        }
    }
    fn ue(&mut self, value: u32) {
        let code = value + 1;
        let n = 31 - code.leading_zeros();
        self.bits(0, n);
        self.bits(code, n + 1);
    }
    // rbsp_stop_one_bit followed by zero padding; escape Annex B start codes.
    fn nal(mut self, header: u8, prefix: usize, limit: usize) -> Result<Vec<u8>, &'static str> {
        self.bits(1, 1);
        let mut out = vec![0; prefix];
        out.push(header);
        let mut zeros = 0;
        for byte in self.bytes {
            if zeros == 2 && byte <= 3 {
                out.push(3);
                zeros = 0;
            }
            out.push(byte);
            zeros = if byte == 0 { zeros + 1 } else { 0 };
            if out.len() > limit {
                return Err("output byte limit exceeded");
            }
        }
        Ok(out)
    }
}

pub(super) fn configuration(w: i64, h: u32, fps: u32) -> Result<Vec<u8>, &'static str> {
    let (mw, mh) = (
        (w.max(1) as u64).div_ceil(16),
        u64::from(h).div_ceil(16).max(1),
    );
    let level = if w > 1280 || h > 720 { 40 } else { 31 };
    let mut b = BitWriter::default();
    b.bits(66, 8);
    b.bits(0xc0, 8);
    b.bits(level, 8);
    for v in [0, 0, 0, 0, 4] {
        b.ue(v)
    }
    b.bits(0, 1);
    b.ue(mw as u32 - 1);
    b.ue(mh as u32 - 1);
    b.bits(3, 2);
    let (right, bottom) = (
        ((mw * 16) as i64 - w) as u32 >> 1,
        (mh * 16 - u64::from(h)) as u32 >> 1,
    );
    b.bits(u32::from(right + bottom > 0), 1);
    if right + bottom > 0 {
        for v in [0, right, 0, bottom] {
            b.ue(v)
        }
    }
    b.bits(3, 2);
    b.bits(1, 8);
    b.bits(1, 4); // square pixels, timing_info_present
    b.bits(1000, 32);
    b.bits(fps.wrapping_mul(2000), 32);
    b.bits(16, 5);
    let sps = b.nal(0x67, 0, 256)?;
    let mut avcc = vec![1, 66, 0xc0, level as u8, 0xff, 0xe1];
    avcc.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    avcc.extend(sps);
    avcc.extend_from_slice(&[1, 0, 4, 0x68, 0xce, 0x3c, 0x80]); // CAVLC PPS, no slice groups
    Ok(avcc)
}

pub(super) fn encode_slice(
    blocks: &[[u8; 384]],
    previous: &[[u8; 384]],
    index: usize,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let gop = index % 24;
    let predictive = gop != 0 && previous.len() == blocks.len();
    let mut b = BitWriter::default();
    b.ue(0);
    b.ue(if predictive { 5 } else { 7 });
    b.ue(0);
    if predictive {
        b.bits(gop as u32, 4);
        b.bits((gop * 2) as u32, 4);
        b.bits(0, 3);
    } else {
        b.bits(0, 4);
        b.ue(index as u32 & 0x7fff);
        b.bits(0, 6)
    }
    b.ue(0);
    b.ue(1);
    let mut skip = 0;
    for (i, block) in blocks.iter().enumerate() {
        if predictive && block == &previous[i] {
            skip += 1;
            continue;
        }
        if predictive {
            b.ue(skip);
            skip = 0;
        }
        b.ue(if predictive { 30 } else { 25 });
        b.used = 0;
        if b.bytes.len().saturating_add(384) > limit {
            return Err("output byte limit exceeded");
        }
        b.bytes.extend_from_slice(block);
    }
    if skip > 0 {
        b.ue(skip)
    }
    let mut sample = b.nal(if predictive { 0x61 } else { 0x65 }, 4, limit)?;
    let len = (sample.len() - 4) as u32;
    sample[..4].copy_from_slice(&len.to_be_bytes());
    Ok(sample)
}

fn start_code(bytes: &[u8]) -> Option<(usize, usize)> {
    let pos = bytes.windows(3).position(|s| s == [0, 0, 1])?;
    Some((
        if pos > 0 && bytes[pos - 1] == 0 {
            pos - 1
        } else {
            pos
        },
        pos + 3,
    ))
}
pub(in super::super) fn annex_b(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && (bytes.starts_with(&[0, 0, 1]) || bytes.starts_with(&[0, 0, 0, 1]))
}
pub(in super::super) fn nals(mut bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut start = start_code(bytes);
    std::iter::from_fn(move || {
        loop {
            let (_, off) = start?;
            bytes = &bytes[off..];
            start = start_code(bytes);
            let end = start.map_or(bytes.len(), |(pos, _)| pos);
            if end != 0 {
                return Some(&bytes[..end]);
            }
        }
    })
}
pub(super) fn collected_config(
    sets: [&[u8]; 2],
    width: i64,
    height: u32,
    fps: f64,
    budget: &mut usize,
) -> Result<Vec<u8>, &'static str> {
    let Some(sps) = nals(sets[0]).find(|n| n[0] & 31 == 7) else {
        return configuration(width, height, fps.round().max(1.) as u32);
    };
    let mut config = Vec::new();
    config.extend_from_slice(&[
        1,
        sps.get(1).copied().unwrap_or(66),
        sps.get(2).copied().unwrap_or(192),
        sps.get(3).copied().unwrap_or(31),
        255,
    ]);
    for (i, source) in sets.into_iter().enumerate() {
        let at = config.len();
        config.push(0);
        for nal in nals(source).filter(|n| usize::from(n[0] & 31) == 7 + i) {
            *budget = budget
                .checked_sub(2 + nal.len())
                .ok_or("output byte limit exceeded")?;
            config[at] = config[at].wrapping_add(1);
            config.extend_from_slice(&(nal.len() as u16).to_be_bytes());
            config.extend_from_slice(nal);
        }
        if i == 0 {
            config[at] = 0xe0 | (config[at] & 31);
        }
    }
    Ok(config)
}

fn parameter_sets(config: &[u8]) -> (Vec<&[u8]>, Vec<&[u8]>) {
    let mut bytes = config.get(6..).unwrap_or_default();
    fn take<'a>(bytes: &mut &'a [u8], n: usize) -> Vec<&'a [u8]> {
        (0..n)
            .map(|_| {
                let size = super::u16_at(bytes, 0) as usize;
                *bytes = bytes.get(2..).unwrap_or_default();
                let (nal, rest) = bytes.split_at(size.min(bytes.len()));
                *bytes = rest;
                nal
            })
            .collect()
    }
    let sps = take(
        &mut bytes,
        usize::from(config.get(5).copied().unwrap_or(0) & 31),
    );
    let (&n, mut rest) = bytes.split_first().unwrap_or((&0, &[]));
    (sps, take(&mut rest, usize::from(n)))
}
// H.264 parsing can override a container's sync flag. Recovery-point SEI
// permits an open-GOP entry even when its first slice is not an IDR.
pub(super) fn keyframe(mut data: &[u8], length: usize) -> Option<bool> {
    let mut recovery = false;
    while !data.is_empty() {
        let (prefix, rest) = data.split_at_checked(length)?;
        let size = prefix.iter().fold(0usize, |n,&b| n << 8 | usize::from(b));
        let (nal, rest) = rest.split_at_checked(size)?;
        data = rest;
        let kind = *nal.first()? & 31;
        if kind == 5 { return Some(true); }
        if kind == 1 { return Some(recovery); }
        if kind != 6 { continue; }
        let mut zeros = 0;
        let mut bytes = nal[1..].iter().copied().filter(move |&b| {
            if zeros == 2 && b == 3 { zeros = 0; return false; }
            zeros = if b == 0 { (zeros + 1).min(2) } else { 0 };
            true
        }).peekable();
        while let Some(&first) = bytes.peek() {
            if first == 128 && bytes.clone().nth(1).is_none() { break; }
            let mut fields = [0usize; 2];
            for field in &mut fields {
                loop {
                    let b = bytes.next()?;
                    *field = field.checked_add(usize::from(b))?;
                    if b != 255 { break; }
                }
            }
            let [kind, size] = fields;
            if size > 0 { bytes.nth(size - 1)?; }
            if kind == 6 && size > 0 { recovery = true; break; }
        }
    }
    None
}

pub(super) struct AnnexB<'a> {
    length: usize,
    sets: Vec<&'a [u8]>,
}
impl<'a> AnnexB<'a> {
    pub(super) fn new(config: &'a [u8], fallback: &'a [u8]) -> Self {
        let (mut sps, mut pps) = parameter_sets(config);
        if sps.is_empty() || pps.is_empty() {
            let (s, p) = parameter_sets(fallback);
            if sps.is_empty() {
                sps = s;
            }
            if pps.is_empty() {
                pps = p;
            }
        }
        sps.extend(pps);
        Self {
            length: usize::from(config.get(4).copied().unwrap_or(3) & 3) + 1,
            sets: sps,
        }
    }
    pub(super) fn parts<'b>(
        &'b self,
        mut data: &'b [u8],
        key: bool,
    ) -> impl Iterator<Item = &'b [u8]> + Clone {
        let samples = std::iter::from_fn(move || {
            let (prefix, rest) = data.split_at_checked(self.length)?;
            let len = prefix.iter().fold(0usize, |n, &b| n << 8 | usize::from(b));
            if len == 0 {
                return None;
            }
            let (nal, tail) = rest.split_at_checked(len)?;
            data = tail;
            Some(nal)
        });
        self.sets
            .iter()
            .copied()
            .take(if key { self.sets.len() } else { 0 })
            .chain(samples)
            .flat_map(|nal| [[0, 0, 0, 1].as_slice(), nal])
    }
}

#[cfg(test)]
mod tests {
    use super::Sequence;

    #[test]
    fn truncated_secondary_slice_header_is_invalid() {
        let config = super::configuration(320, 240, 30).unwrap();
        let mut decoder =
            super::Pcm::new(Sequence::from_config(&config).unwrap(), &config, 16_000_000).unwrap();
        // first_mb_in_slice = 63 and slice_type = I, but no picture parameter set ID.
        assert_eq!(
            decoder.decode(&[0, 0, 0, 3, 0x65, 2, 3]),
            Err(super::INVALID_PACKET)
        );
    }

    #[test]
    fn sequence_parameters_use_chroma_crop_units_and_extended_aspect_ratio() {
        let nal = [
            0x67, 0x7a, 0, 0x28, 0xb6, 0xce, 0x8b, 0xd2, 0x4b, 0xff, 0, 12, 0, 11, 4,
        ];
        let s = Sequence::parse::<false>(&nal).unwrap();
        assert_eq!(
            (s.width, s.height, s.sar, s.pix_fmt, s.profile.as_str()),
            (28, 14, (12, 11), "yuv422p10le", "High 4:2:2")
        );
        assert!(Sequence::parse::<false>(&nal[..6]).is_none());
    }
}
