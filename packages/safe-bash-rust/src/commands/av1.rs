use rav1d::include::dav1d::{
    data::Dav1dData,
    dav1d::{Dav1dContext, Dav1dSettings},
    headers::{DAV1D_PIXEL_LAYOUT_I420, Dav1dSequenceHeader},
    picture::Dav1dPicture,
};
use rav1d::src::lib::*;
use std::{mem::MaybeUninit, ptr::NonNull};

pub(super) struct Decoder {
    context: Option<Dav1dContext>,
    picture: Dav1dPicture,
    limit: usize,
}

impl Decoder {
    pub(super) fn new(limit: usize) -> Result<Self, &'static str> {
        // One synchronous frame context, eight reference pictures, padded planes,
        // motion vectors and block scratch. Keep half the budget for packet and
        // output storage; the fixed allowance covers entropy tables and contexts.
        let pixels = (limit / 2)
            .checked_sub(4 * 1024 * 1024)
            .ok_or("AV1 decoder exceeds memory budget")?
            / 128;
        if pixels == 0 {
            return Err("AV1 decoder exceeds memory budget");
        }
        let mut settings = MaybeUninit::<Dav1dSettings>::uninit();
        // SAFETY: the library initializes the complete settings value.
        unsafe { dav1d_default_settings(NonNull::from(&mut settings).cast()) };
        let mut settings = unsafe { settings.assume_init() };
        settings.n_threads = 1;
        settings.max_frame_delay = 1;
        settings.frame_size_limit = pixels.min(u32::MAX as usize) as u32;
        // SAFETY: no callback or cookie can be invoked or dereferenced.
        settings.logger = unsafe { rav1d::include::dav1d::dav1d::Dav1dLogger::new(None, None) };
        let mut decoder = Self {
            context: None,
            picture: Default::default(),
            limit,
        };
        // SAFETY: both pointers are live, initialized, uniquely borrowed values.
        if unsafe {
            dav1d_open(
                Some(NonNull::from(&mut decoder.context)),
                Some(NonNull::from(&mut settings)),
            )
        }
        .0 < 0
        {
            return Err("Could not open AV1 decoder");
        }
        Ok(decoder)
    }

    pub(super) fn decode(&mut self, bytes: &[u8]) -> Result<(), &'static str> {
        if bytes.is_empty() || bytes.len() > self.limit / 4 {
            return Err("AV1 packet exceeds memory budget");
        }
        let mut sequence = MaybeUninit::<Dav1dSequenceHeader>::uninit();
        // SAFETY: the parser only reads the packet and initializes sequence on
        // success. Inter pictures need not carry another sequence header.
        if unsafe {
            dav1d_parse_sequence_header(
                Some(NonNull::from(&mut sequence).cast()),
                NonNull::new(bytes.as_ptr().cast_mut()),
                bytes.len(),
            )
        }
        .0 == 0
        {
            let sequence = unsafe { sequence.assume_init() };
            if sequence.hbd != 0
                || sequence.layout != DAV1D_PIXEL_LAYOUT_I420
                || sequence.color_range != 0
                || !matches!(sequence.mtrx, 2 | 5 | 6)
            {
                return Err(
                    "Unsupported AV1 picture format (expected limited-range 8-bit YUV420 BT.601)",
                );
            }
            // AV1 allocates padded reference surfaces, so bounding only visible
            // pixel count would undercount very narrow or very short pictures.
            let padded = (sequence.max_width as usize)
                .div_ceil(128)
                .checked_mul((sequence.max_height as usize).div_ceil(128))
                .and_then(|n| n.checked_mul(128 * 128 * 128))
                .and_then(|n| n.checked_add(4 * 1024 * 1024));
            if padded.is_none_or(|n| n > self.limit / 2) {
                return Err("AV1 decoder exceeds memory budget");
            }
        }
        let mut data = Dav1dData::default();
        // SAFETY: data and picture are owned by this call/decoder. create returns
        // an allocation of bytes.len() bytes; send consumes it on success. Always
        // unref the remaining input, including on malformed packet errors.
        unsafe {
            dav1d_picture_unref(Some(NonNull::from(&mut self.picture)));
            let buffer = dav1d_data_create(Some(NonNull::from(&mut data)), bytes.len());
            if buffer.is_null() {
                return Err("AV1 packet exceeds memory budget");
            }
            buffer.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
            let sent = dav1d_send_data(self.context, Some(NonNull::from(&mut data))).0;
            dav1d_data_unref(Some(NonNull::from(&mut data)));
            if sent < 0
                || dav1d_get_picture(self.context, Some(NonNull::from(&mut self.picture))).0 < 0
            {
                return Err("Invalid or unsupported AV1 packet");
            }
        }
        Ok(())
    }

    pub(super) fn planes(&self) -> Result<super::super::y4m::Frame, &'static str> {
        let p = &self.picture;
        if p.p.bpc != 8 || p.p.layout != DAV1D_PIXEL_LAYOUT_I420 || p.p.w <= 0 || p.p.h <= 0 {
            return Err("Unsupported AV1 picture format (expected 8-bit YUV420)");
        }
        let (width, height) = (p.p.w as usize, p.p.h as usize);
        let size = width
            .checked_mul(height)
            .and_then(|n| n.checked_add(2 * width.div_ceil(2) * height.div_ceil(2)))
            .filter(|&n| n <= self.limit / 4)
            .ok_or("AV1 picture exceeds memory budget")?;
        let mut planes = Vec::with_capacity(size);
        for (i, w, h) in [
            (0, width, height),
            (1, width.div_ceil(2), height.div_ceil(2)),
            (2, width.div_ceil(2), height.div_ceil(2)),
        ] {
            let data = p.data[i].ok_or("Missing AV1 picture plane")?;
            let stride = p.stride[usize::from(i != 0)];
            if stride < w as isize {
                return Err("Invalid AV1 picture stride");
            }
            for row in 0..h {
                // SAFETY: the decoder owns this decoded plane until Drop or the
                // next decode; validated dimensions/stride describe its rows.
                planes.extend_from_slice(unsafe {
                    std::slice::from_raw_parts(
                        data.as_ptr().cast::<u8>().offset(row as isize * stride),
                        w,
                    )
                });
            }
        }
        Ok(super::super::y4m::Frame::Yuv420 {
            width,
            height,
            planes,
            truncate_rgb: true,
        })
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: these are our owned handles, released exactly once. Both unref
        // and close also accept their empty states after initialization failure.
        unsafe {
            dav1d_picture_unref(Some(NonNull::from(&mut self.picture)));
            dav1d_close(Some(NonNull::from(&mut self.context)));
        }
    }
}
