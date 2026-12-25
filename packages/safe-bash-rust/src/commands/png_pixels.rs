impl From<terminal_png_rust::image::DecodedImage> for Raster {
    fn from(image: terminal_png_rust::image::DecodedImage) -> Self {
        Self { page: Default::default(), quantum: None, properties: Default::default(), resolution: Default::default(), width: image.width, height: image.height, alpha: image.alpha, gray: image.gray,
            density: image.density, orientation: image.orientation, pixels: image.pixels }
    }
}

/// Crop a PNG buffer with the same pixels, channels, density and orientation as
/// `magick -crop ... +repage`. Bounds are [left, top, width, height], wholly inside
/// the source. Owned input is released after decoding, before cropping/encoding.
pub fn crop_png(
    source: impl AsRef<[u8]>,
    bounds: [u32; 4],
    max_input_bytes: usize,
    max_output_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    if source.as_ref().len() > max_input_bytes {
        return Err("image exceeds memory budget");
    }
    if !source.as_ref().starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("expected a PNG image");
    }
    let mut image = Raster::decode(source.as_ref(), max_input_bytes)?;
    drop(source);
    let [left, top, width, height] = bounds.map(|n| n as usize);
    if width == 0 || height == 0
        || left.checked_add(width).is_none_or(|n| n > image.width)
        || top.checked_add(height).is_none_or(|n| n > image.height)
    {
        return Err("invalid crop bounds");
    }
    image.crop_region(left, top, width, height);
    image.page = Default::default();
    let output = image.png();
    if output.len() > max_output_bytes {
        return Err("output byte limit exceeded");
    }
    Ok(output)
}

/// Resize a PNG to exact dimensions using the command's default filter:
/// Mitchell for alpha or enlargement, Lanczos for RGB reduction.
/// Owned input is released after decoding, before resampling and encoding.
pub fn resize_png(
    source: impl AsRef<[u8]>,
    width: u32,
    height: u32,
    max_input_bytes: usize,
    max_output_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 {
        return Err("invalid resize dimensions");
    }
    if source.as_ref().len() > max_input_bytes {
        return Err("image exceeds memory budget");
    }
    if !source.as_ref().starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("expected a PNG image");
    }
    let mut image = Raster::decode(source.as_ref(), max_input_bytes)?;
    drop(source);
    image.resize(
        &format!("{width}x{height}!"),
        super::magick_resize::Kernel::Default,
        max_input_bytes,
    )?;
    let output = image.png();
    if output.len() > max_output_bytes {
        return Err("output byte limit exceeded");
    }
    Ok(output)
}

/// Apply an EXIF orientation transform (1 through 8) to PNG pixels, preserving
/// the stored orientation tag as the explicit rotate/flip commands do.
/// Owned input is released after decoding, before transforming and encoding.
pub fn orient_png(
    source: impl AsRef<[u8]>,
    orientation: u8,
    max_input_bytes: usize,
    max_output_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    if !(1..=8).contains(&orientation) {
        return Err("invalid orientation");
    }
    if source.as_ref().len() > max_input_bytes {
        return Err("image exceeds memory budget");
    }
    if !source.as_ref().starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("expected a PNG image");
    }
    let mut image = Raster::decode(source.as_ref(), max_input_bytes)?;
    drop(source);
    if orientation >= 5 && image.pixels.len() > max_input_bytes / 8 {
        return Err("image exceeds memory budget");
    }
    image.orient(orientation);
    if orientation >= 5 && image.alpha && !image.gray {
        // Reserve scanlines and up to 64 KiB of compression expansion before
        // PNG headers and compressor workspace pin the new RGBA allocation.
        image.pixels.reserve_exact(
            image.height.div_ceil(4) + image.pixels.len().min(16 * 1024),
        );
    }
    let output = image.png();
    if output.len() > max_output_bytes {
        return Err("output byte limit exceeded");
    }
    Ok(output)
}

#[derive(Clone)]
pub(super) struct Raster {
    pub page: super::magick_page::Page,
    pub properties: std::collections::BTreeMap<String, String>,
    pub width: usize,
    pub height: usize,
    pub alpha: bool,
    pub gray: bool,
    pub density: u32,
    pub orientation: Option<u8>,
    pub pixels: Vec<[u8; 4]>,
    // Q16-HDRI samples retained by precision-sensitive ImageMagick operators.
    pub quantum: Option<Box<super::magick_clahe::Quantum>>,
    pub resolution: super::magick_density::Resolution,
}

pub(super) fn still_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"qoif") { Some("qoi") }
    else if super::jpeg_decode::signature(bytes) { Some("jpeg") }
    else if super::bmp::signature(bytes) { Some("bmp") }
    else if super::tiff::signature(bytes) { Some("tiff") }
    else if super::netpbm::signature(bytes) { Some(match bytes[1] {
        b'1'|b'4' => "pbm", b'2'|b'5' => "pgm", b'7' => "pam", _ => "ppm",
    }) }
    else if super::gif::signature(bytes) && !bytes[6..].starts_with(b"\n__IMG__:") { Some("gif") }
    else if super::webp::signature(bytes) && !bytes[12..].starts_with(b"\n__IMG__:") { Some("webp") }
    else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(29..38) != Some(b"\n__IMG__:") { Some("png") }
    else { super::heif::format(bytes) }
}

pub(super) fn destination(spec: &str) -> Option<(&'static str, &str)> {
    named_destination(spec).or_else(|| (spec=="-" || spec.rsplit_once('.').is_some_and(|(_,ext)| ext.eq_ignore_ascii_case("pnm"))).then_some(("png",spec)))
}

pub(super) fn named_destination(spec: &str) -> Option<(&'static str, &str)> {
    let format=|name:&str| match name.to_ascii_lowercase().as_str() {
        "miff" => Some("miff"),
        "png24"=>Some("png24"),"png32"=>Some("png32"),"png48"=>Some("png48"),"png64"=>Some("png64"),
        "rgb"=>Some("rgb"),"rgba"=>Some("rgba"),"pdf"=>Some("pdf"),"png"=>Some("png"),"webp"=>Some("webp"),"gif"=>Some("gif"),"jpg"|"jpeg"=>Some("jpeg"),"bmp"=>Some("bmp"),"tiff"|"tif"=>Some("tiff"),
        "heic"=>Some("heic"),"heif"=>Some("heif"),"avif"=>Some("avif"),"ppm"=>Some("ppm"),"pgm"=>Some("pgm"),"pbm"=>Some("pbm"),"tga"=>Some("tga"),"qoi"=>Some("qoi"),_=>None
    };
    if let Some((prefix,path))=spec.split_once(':') && let Some(fmt)=format(prefix) {return Some((fmt,path));}
    let (_,ext)=spec.rsplit_once('.')?;
    Some((format(ext)?,spec))
}

impl Raster {
    pub(super) fn remap(&mut self, w: usize, h: usize, mut pixel: impl FnMut(&Self, usize, usize) -> [u8; 4]) {
        let mut out = Vec::with_capacity(w * h);
        for y in 0..h {
            for x in 0..w {
                out.push(pixel(self, x, y));
            }
        }
        self.width = w;
        self.height = h;
        self.pixels = out;
    }

    pub(super) fn entropy(&self) -> f64 {
        let mut bins = [0usize; 256];
        for &[r, g, b, _] in &self.pixels {
            let luma = if self.gray { r } else { super::magick_color::gray(r, g, b) };
            bins[usize::from(luma)] += 1;
        }
        bins.into_iter().filter(|&n| n != 0).fold(0., |entropy, n| {
            let p = n as f64 / self.pixels.len() as f64;
            entropy - p * p.log2()
        })
    }

    pub fn input(spec: &str, bytes: &[u8], limit: usize) -> Result<Option<Self>, String> {
        if named_destination(spec).is_some_and(|(format, _)| matches!(format, "rgb" | "rgba")) {
            return Err("raw RGB/RGBA input is unsupported; use PNG or PPM input".into());
        }
        if let Some(canvas) = super::Canvas::parse(spec) {
            return Ok(Some(Self {
                page: Default::default(),
                quantum: None, properties: Default::default(),
                resolution: Default::default(),
                width: 1,
                height: 1,
                alpha: true,
                gray: false,
                density: 72,
                orientation: None,
                pixels: vec![canvas?.pixel(0, 0, 1, 1)],
            }));
        }
        // Other Rust codecs still emit the legacy private header in place of pixel data.
        if still_format(bytes).is_some() {
            return Self::decode(bytes, limit).map(Some).map_err(String::from);
        }
        Ok(None)
    }
    pub fn publish(
        self,
        (format,path): (&str,&str),
        quality: f64,
        cwd: &str,
        fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget,
    ) -> super::BuiltinOutcome {
        let bytes=if format=="png"{self.png()}else{
            let bytes = match super::frame_output::encode(&self,format,quality,self.density,budget.limits.max_input_bytes) {
                Ok(data)=>data,Err(e)=>return super::err_out(&format!("magick: {e}\n"),1),
            };
            drop(self);
            bytes
        };
        Self::publish_bytes(bytes,path,cwd,fs, budget)
    }

    pub fn publish_bytes(bytes: impl AsRef<[u8]>, path: &str, cwd: &str, fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget) -> super::BuiltinOutcome {
        if path == "-" {
            return super::ok_out(&crate::vfs::bytes_to_stream_string(bytes.as_ref()));
        }
        match super::publish_magick_output(fs, budget, &crate::vfs::path::absolute_operand(cwd, path), bytes) {
            Ok(()) => super::ok_out(""),
            Err(e) => super::err_out(&format!("shell: line 1: {e}\n"), 1),
        }
    }

    pub fn png(mut self) -> Vec<u8> {
        let (width, height) = (self.width, self.height);
        let alpha = self.alpha || self.pixels.iter().any(|p| p[3] < 255);
        let channels = match (self.gray, alpha) {
            (true, false) => 1,
            (true, true) => 2,
            (false, false) => 3,
            (false, true) => 4,
        };
        let encoding = super::PngEncoding::Raster(self.density, self.orientation);
        let resolution = self.resolution;
        let page = self.page;
        let properties = std::mem::take(&mut self.properties);
        let mut raw = std::mem::take(&mut self.pixels).into_flattened();
        drop(self);
        // Compact gray/RGB channels before adding the scanline filter bytes.
        // The source pixel stays ahead of its destination, including one-pixel rows.
        if channels < 4 {
            for pixel in 0..width * height {
                let alpha = raw[pixel * 4 + 3];
                raw.copy_within(pixel * 4..pixel * 4 + channels, pixel * channels);
                if channels == 2 {
                    raw[pixel * 2 + 1] = alpha;
                }
            }
            raw.truncate(width * height * channels);
        }
        let row = width * channels;
        raw.reserve_exact(height);
        raw.resize(raw.len() + height, 0);
        // Expand rows and apply Sub backward, preserving each original left sample.
        for y in (0..height).rev() {
            let start = y * (row + 1);
            raw.copy_within(y * row..y * row + row, start + 1);
            safe_bash_byte_codec_engine::png::filter(&mut raw[start + 1..start + 1 + row], &[], channels, 1, 0).unwrap();
            raw[start] = 1;
        }
        let mut output = super::pixel_png_scanlines(width, height, channels, encoding, raw);
        resolution.write(&mut output);
        page.write(&mut output);
        super::magick_properties::write_png(&properties, &mut output);
        output
    }
    pub fn decode(bytes: &[u8], limit: usize) -> Result<Self, &'static str> {
        let mut image = Self::decode_pixels(bytes, limit)?;
        image.page = super::magick_page::Page::read(bytes);
        image.properties = super::magick_properties::read(bytes, limit)?;
        let resolution = super::magick_density::Resolution::read(bytes, image.density);
        if resolution.present || !image.resolution.present {image.resolution = resolution;}
        Ok(image)
    }
    fn decode_pixels(bytes: &[u8], limit: usize) -> Result<Self, &'static str> {
        if bytes.starts_with(b"qoif") { return Ok(super::qoi::Image::read(bytes,limit)?.decode()); }
        if super::gif::signature(bytes) { return super::gif::decode(bytes,1,limit, |_,_| Ok(())); }
        if super::webp::signature(bytes) { return super::webp::decode(bytes,limit); }
        if super::jpeg_decode::signature(bytes) {return super::jpeg_decode::decode(bytes,limit);}
        if super::netpbm::signature(bytes) {
            return Ok(super::netpbm::Netpbm::parse(bytes, limit)?.decode());
        }
        if super::tiff::signature(bytes) {
            return super::tiff::Tiff::parse(bytes, limit)?.decode().map(Self::from);
        }
        if super::bmp::signature(bytes) {
            return super::bmp::decode(bytes, limit).map(Self::from);
        }
        if super::heif::format(bytes).is_some() {return super::heif::decode(bytes,limit);}
        terminal_png_rust::png::decode(bytes, limit).map(Self::from)
    }
}

pub(super) use terminal_png_rust::png::unfilter_row;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owned_png_preserves_channels_density_orientation_and_scanlines() {
        for (width, height) in [(1, 1), (1, 9), (9, 1), (3, 7), (257, 17), (4097, 2)] {
            for (gray, alpha, translucent) in [
                (false, false, false), (false, true, false), (false, false, true),
                (true, false, false), (true, true, false), (true, false, true),
            ] {
                let pixels: Vec<[u8; 4]> = (0..width * height).map(|i| [
                    (i * 73) as u8, (i * 59 + 11) as u8, (i * 31 + 17) as u8,
                    if translucent { (i * 47) as u8 } else { 255 },
                ]).collect();
                let pixel = |x: usize, y: usize| pixels[y * width + x];
                let encoding = super::super::PngEncoding::Raster(300, Some(6));
                let expected = match (gray, alpha || translucent) {
                    (true, true) => super::super::pixel_png(width, height, encoding, |x,y| {let p=pixel(x,y);[p[0],p[3]]}),
                    (true, false) => super::super::pixel_png(width, height, encoding, |x,y| [pixel(x,y)[0]]),
                    (false, false) => super::super::pixel_png(width, height, encoding, |x,y| {let p=pixel(x,y);[p[0],p[1],p[2]]}),
                    (false, true) => super::super::pixel_png(width, height, encoding, pixel),
                };
                let actual = Raster {width, height, gray, alpha, density:300, orientation:Some(6), pixels, page:Default::default(), quantum:None, properties:Default::default(), resolution:Default::default()}.png();
                assert_eq!(actual, expected, "{width}x{height} gray={gray} alpha={alpha} translucent={translucent}");
            }
        }
    }

    #[test]
    fn adam7_packed_palette_with_filters_and_transparency_is_bounded() {
        let bytes = super::super::hex_dec(
            "89504e470d0a1a0a0000000d494844520000000b000000090203000001ee0d0e280000000c504c5445050c131a21282f363d444b52a0086cc50000000474524e5300010203196e3f950000003749444154789c1dc6c10dc0200c04c1b5cfdda49e5024500fa5f04990413c461a61e88ac3893af57ecec930507d00cffca390962c8dd637e9c90ded1d9867660000000049454e44ae426082",
        );
        assert!(Raster::decode(&bytes, 395).is_err());
        let image = Raster::decode(&bytes, 396).unwrap();
        assert_eq!((image.width, image.height, image.alpha), (11, 9, true));
        for (i, p) in image.pixels.iter().enumerate() {
            let n = ((i / 11) * 7 + (i % 11) * 12) % 4;
            assert_eq!(
                *p,
                [
                    (n * 21 + 5) as u8,
                    (n * 21 + 12) as u8,
                    (n * 21 + 19) as u8,
                    n as u8
                ]
            );
        }
    }
}
