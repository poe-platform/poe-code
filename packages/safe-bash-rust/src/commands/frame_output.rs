use super::png_pixels::Raster;

use super::jpeg;

pub(super) fn image_format(name: &str, numbered: bool) -> Option<&'static str> {
    Some(match name {
        "png" | "image2" | "tga" => "png",
        "pgm" => "pgm",
        "pbm" => "pbm",
        "tiff" | "tif" if numbered => "png",
        "tiff" | "tif" => "tiff",
        "jpg" | "jpeg" => "jpeg",
        "bmp" => "bmp",
        "webp" => "webp",
        "gif" => "gif",
        "ppm" => "ppm",
        "qoi" => "qoi",
        "exr" => "exr",
        _ => return None,
    })
}

pub(super) fn miff<'a>(
    images: impl Iterator<Item = &'a Raster>,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::new();
    for im in images {
        if im.pixels.iter().any(|p| p[3] != 255) {
            return Err("MIFF output requires opaque RGB pixels");
        }
        let header = format!(
            "id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns={} rows={} depth=8\ncolorspace=sRGB\ncompression=None\n\x0c\n:\x1a",
            im.width, im.height
        );
        let size = im.pixels.len().checked_mul(3)
            .and_then(|n| n.checked_add(header.len()))
            .filter(|n| *n <= limit.saturating_sub(out.len()))
            .ok_or("output byte limit exceeded")?;
        out.try_reserve_exact(size).map_err(|_| "image exceeds memory budget")?;
        out.extend_from_slice(header.as_bytes());
        for pixel in &im.pixels {
            out.extend_from_slice(&pixel[..3]);
        }
    }
    Ok(out)
}

pub(super) fn tiff<'a>(
    images: impl Iterator<Item = (&'a Raster, u32)>,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    if limit < 8 {
        return Err("output byte limit exceeded");
    }
    let mut out = b"II\x2a\x00\0\0\0\0".to_vec();
    let mut next = 4;
    for (im, density) in images {
        if im.width == 0 || im.height == 0 {
            return Err("TIFF layout exceeds classic TIFF offsets");
        }
        let byte_count = im
            .pixels
            .len()
            .checked_mul(4)
            .ok_or("output byte limit exceeded")?;
        let size = byte_count
            .checked_add(out.len())
            .and_then(|n| n.checked_add(210))
            .filter(|n| *n <= limit && *n <= u32::MAX as usize)
            .ok_or("output byte limit exceeded")?;
        out.reserve(size - out.len());
        let strip = out.len();
        out.extend_from_slice(im.pixels.as_flattened());
        let directory = terminal_png_rust::tiff::finish_rgba_page(
            &mut out,
            im.width,
            im.height,
            density,
            im.orientation,
            strip,
            limit,
        )?;
        if density == im.density {im.resolution.write_tiff(&mut out, Some(directory));}
        out[next..next + 4].copy_from_slice(&(directory as u32).to_le_bytes());
        next = directory + 2 + 15 * 12;
    }
    Ok(out)
}

fn pdf(im: &Raster, limit: usize) -> Result<Vec<u8>, &'static str> {
    use std::io::Write;
    let (w, h) = (im.width, im.height);
    let content = format!("q\n{w} 0 0 {h} 0 0 cm\n/Im0 Do\nQ\n");
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = [0; 8];
    for (i, body) in [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>"),
        format!("<< /Length {} >>\nstream\n{content}endstream", content.len()),
    ].iter().enumerate() {
        offsets[i] = out.len();
        writeln!(out, "{} 0 obj\n{body}\nendobj", i + 1).unwrap();
    }
    for (id, color, mask) in [(5, "DeviceRGB", " /SMask 7 0 R"), (7, "DeviceGray", "")] {
        let mut raw = Vec::with_capacity(im.pixels.len() * if id == 5 { 3 } else { 1 });
        for pixel in &im.pixels {
            if id == 7 {
                raw.push(pixel[3]);
            } else if im.gray {
                raw.extend_from_slice(&[pixel[0]; 3]);
            } else {
                raw.extend_from_slice(&pixel[..3]);
            }
        }
        let data = crate::commands::codecs::zlib_compress(&raw);
        offsets[id - 1] = out.len();
        writeln!(out, "{id} 0 obj\n<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /{color} /BitsPerComponent 8 /Filter /FlateDecode /Length {} 0 R{mask} >>\nstream", id + 1).unwrap();
        if data.len() > limit.saturating_sub(out.len()) {
            return Err("output byte limit exceeded");
        }
        out.extend_from_slice(&data);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        offsets[id] = out.len();
        writeln!(out, "{} 0 obj\n{}\nendobj", id + 1, data.len()).unwrap();
    }
    let xref = out.len();
    out.extend_from_slice(b"xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(out, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        out,
        "trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    Ok(out)
}

pub(super) fn encode(
    im: &Raster,
    format: &str,
    quality: f64,
    density: u32,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let (w, h) = (im.width, im.height);
    if w.saturating_mul(h) > limit / 4 {
        return Err("image exceeds memory budget");
    }
    let mut data = match format {
        "rgb" | "rgba" => {
            let channels = if format == "rgba" { 4 } else { 3 };
            let mut out = Vec::with_capacity(im.pixels.len() * channels);
            for pixel in &im.pixels {
                out.extend_from_slice(&pixel[..channels]);
            }
            out
        }
        "exr" => super::exr::encode_raster(im, limit)?,
        "qoi" => super::qoi::encode(im, im.alpha, false, limit)?,
        "miff" => miff(std::iter::once(im), limit)?,
        "pdf" => pdf(im, limit)?,
        "heic" | "heif" | "avif" => super::heif::encode(im, format, density, limit)?,
        "jpeg" => jpeg::encode(jpeg::Input::Raster(im, quality, density), limit)?,
        "tiff" => tiff(std::iter::once((im, density)), limit)?,
        "gif" => super::gif::encode(w, h, &im.pixels, Default::default(), limit)?,
        "webp" => super::webp::encode(im, density, limit)?,
        "png24" | "png32" | "png48" | "png64" => {
            let stride = match format { "png24" => 3, "png32" => 4, "png48" => 6, _ => 8 };
            if w.saturating_mul(stride).saturating_add(1).saturating_mul(h) > limit {
                return Err("image exceeds memory budget");
            }
            let encoding = super::PngEncoding::Raster(density, im.orientation);
            let pixel16 = |x: usize, y: usize| im.sample(y * w + x)
                .map(|v| (v.round().clamp(0., 65535.) as u16).to_be_bytes());
            match format {
                "png24" => super::pixel_png(w, h, encoding, |x, y| {
                    let [r, g, b, _] = im.pixels[y * w + x];
                    [r, g, b]
                }),
                "png32" => super::pixel_png(w, h, encoding, |x, y| im.pixels[y * w + x]),
                "png48" => super::pixel_png(w, h, encoding, |x, y| {
                    let [r, g, b, _] = pixel16(x, y);
                    [r[0], r[1], g[0], g[1], b[0], b[1]]
                }),
                _ => super::pixel_png(w, h, encoding, |x, y| {
                    let [r, g, b, a] = pixel16(x, y);
                    [r[0], r[1], g[0], g[1], b[0], b[1], a[0], a[1]]
                }),
            }
        }
        "png" => super::pixel_png(
            w,
            h,
            if density == 0 {
                super::PngEncoding::Unspecified
            } else {
                super::PngEncoding::Density(density)
            },
            |x, y| im.pixels[y * w + x],
        ),
        "ppm" => {
            let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
            for p in &im.pixels {
                out.extend_from_slice(&p[..3]);
            }
            out
        }
        "pgm" | "pbm" => {
            let mut out = if format == "pgm" {
                format!("P5\n{w} {h}\n255\n")
            } else {
                format!("P4\n{w} {h}\n")
            }
            .into_bytes();
            for row in im.pixels.chunks_exact(w.max(1)) {
                let mut bits = 0;
                for (i, &[r, g, b, _]) in row.iter().enumerate() {
                    if format == "pgm" {
                        out.push(super::magick_color::luma(r, g, b, false));
                    } else {
                        let luma = 0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b);
                        if luma < 128. {
                            bits |= 1 << (7 - i % 8);
                        }
                        if i % 8 == 7 || i + 1 == w {
                            out.push(bits);
                            bits = 0;
                        }
                    }
                }
            }
            out
        }
        "tga" => {
            if w == 0 || h == 0 || w > u16::MAX as usize || h > u16::MAX as usize {
                return Err("TGA dimensions exceed 16-bit fields");
            }
            let size = 18 + im.pixels.len() * 3;
            if size > limit {
                return Err("output byte limit exceeded");
            }
            let mut out = Vec::with_capacity(size);
            // Uncompressed true-color, no palette or image ID, top-left origin.
            out.extend_from_slice(&[0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&(w as u16).to_le_bytes());
            out.extend_from_slice(&(h as u16).to_le_bytes());
            out.extend_from_slice(&[24, 32]);
            for &[r, g, b, alpha] in &im.pixels {
                if alpha != 255 {
                    return Err("TGA output requires opaque RGB pixels");
                }
                out.extend_from_slice(&[b, g, r]);
            }
            out
        }
        "bmp" => {
            let row = (3 * w).next_multiple_of(4);
            let size = row * h;
            let mut out = Vec::with_capacity(54 + size);
            out.extend_from_slice(b"BM");
            for v in [
                (54 + size) as u32,
                0,
                54,
                40,
                w as u32,
                h as u32,
                24 << 16 | 1,
                0,
                size as u32,
                (f64::from(density) / 0.0254).round() as u32,
                (f64::from(density) / 0.0254).round() as u32,
                0,
                0,
            ] {
                out.extend_from_slice(&v.to_le_bytes());
            }
            for pixels in im.pixels.chunks_exact(w.max(1)).rev() {
                for &[r, g, b, _] in pixels {
                    out.extend_from_slice(&[b, g, r]);
                }
                out.resize(out.len() + row - 3 * w, 0);
            }
            out
        }
        _ => return Err("unsupported frame image format"),
    };
    if density == im.density && matches!(format, "png" | "png24" | "png32" | "png48" | "png64" | "jpeg" | "bmp") {
        im.resolution.write(&mut data);
    }
    if matches!(format, "png" | "png24" | "png32" | "png48" | "png64") {
        im.page.write(&mut data);
        super::magick_properties::write_png(&im.properties, &mut data);
    }
    if data.len() > limit {
        return Err("output byte limit exceeded");
    }
    Ok(data)
}

pub(super) fn sequence(path: &str) -> Result<Option<(usize, usize, usize)>, &'static str> {
    for (i, _) in path.match_indices('%') {
        let suffix = &path[i + 1..];
        let n = suffix.bytes().take_while(u8::is_ascii_digit).count();
        if suffix.as_bytes().get(n) != Some(&b'd') {
            continue;
        }
        let width = if n == 0 {
            0
        } else {
            suffix[..n]
                .parse::<usize>()
                .ok()
                .filter(|&w| w <= 4096)
                .ok_or("image sequence filename is too long")?
        };
        return Ok(Some((i, i + n + 2, width)));
    }
    Ok(None)
}

pub(super) struct ImageSequence {
    pub frames: Vec<Raster>,
    pub fps: f64,
}

impl ImageSequence {
    pub fn template_duration(&self) -> f64 {
        (90000. / self.fps).round().max(1.) / 90000.
    }
    pub fn read(
        fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget,
        cwd: &str,
        path: &str,
        pattern: (usize, usize, usize),
        start: Option<u64>,
        fps: f64,
        limit: usize,
    ) -> Result<Self, String> {
        let (i, j, width) = pattern;
        let mut index = start.unwrap_or(0);
        let mut frames = Vec::new();
        let mut used = 0;
        loop {
            let name = format!("{}{index:0width$}{}", &path[..i], &path[j..]);
            let full = crate::vfs::path::absolute_operand(cwd, &name);
            let bytes = match crate::vfs::fuse_runtime::run_fuse_future(crate::vfs::fuse_runtime::read_fuse_file(fs,
                &crate::vfs::stream_string_to_bytes(&full), &crate::vfs::fuse_runtime::FuseReadOptions {
                    resolution: budget.fuse_path_options(&full)?, max_bytes: Some(limit.saturating_sub(used)), ..Default::default()
                })) {
                Ok(b) => b,
                Err(e) if e.starts_with("ENOENT:") => {
                    if index == 0 && start.is_none() {
                        index += 1;
                        continue;
                    }
                    break;
                }
                Err(e) => return Err(e),
            };
            let remaining = limit.saturating_sub(used);
            if bytes.len() > remaining {
                return Err("image exceeds memory budget".into());
            }
            let frame = (if super::exr::signature(&bytes) {
                super::exr::Image::read(&bytes, remaining).and_then(|im| im.raster(remaining))
            } else if super::netpbm::signature(&bytes) {
                super::ffmpeg_pnm::Image::read(&bytes, remaining).map(|im| im.decode())
            } else {
                Raster::decode(&bytes, remaining)
            })
            .map_err(|e| match e {
                "Truncated PNG chunk" | "Truncated PNG image data" => "unexpected end of file",
                _ => e,
            })?;
            used += frame.pixels.len() * 4 + size_of::<Raster>();
            if used > limit {
                return Err("image exceeds memory budget".into());
            }
            frames.push(frame);
            index += 1;
        }
        if frames.is_empty() {
            return Err(format!("{path}: No matching image sequence files found"));
        }
        Ok(Self { frames, fps })
    }
    pub fn render(
        &self,
        opts: super::y4m::Options<'_>,
        emit: impl FnMut(super::y4m::Frame, super::y4m::TimedFrame) -> Result<(), &'static str>,
    ) -> Result<(usize, usize, u32), String> {
        let (w, h) = (self.frames[0].width, self.frames[0].height);
        super::y4m::render_frames(
            w,
            h,
            (f64::from(super::y4m::rate_ratio(self.fps).0), None),
            (0..self.frames.len()).map(|i| (i as f64 / self.fps, 1. / self.fps)),
            opts,
            |i| Ok(self.frames[i].clone()),
            emit,
        )?;
        Ok((w, h, 30))
    }
}

pub(super) fn still_info(
    bytes: &[u8],
    limit: usize,
) -> Result<(usize, usize, &'static [u8; 4]), &'static str> {
    if super::exr::signature(bytes) {
        let im = super::exr::Image::read(bytes, limit)?;
        return Ok((im.width, im.height, b"exr "));
    }
    if bytes.starts_with(b"qoif") {
        let im = super::qoi::Image::read(bytes, limit)?;
        return Ok((im.width, im.height, b"qoi "));
    }
    if super::webp::signature(bytes) {
        let (w, h) =
            super::webp::header(bytes).map_or((64, 64), |h| (h.width as usize, h.height as usize));
        if w.saturating_mul(h) > limit / 4 {
            return Err("image exceeds memory budget");
        }
        return Ok((w, h, b"webp"));
    }
    if super::jpeg_decode::signature(bytes) {
        let header = super::image_header::jpeg(bytes)?;
        let (w, h) = (header.width as usize, header.height as usize);
        if w.saturating_mul(h) > limit / 4 {
            return Err("image exceeds memory budget");
        }
        return Ok((w, h, b"mjpe"));
    }
    if super::netpbm::signature(bytes) {
        let image = super::ffmpeg_pnm::Image::read(bytes, limit)?;
        return Ok((image.width, image.height, image.codec()));
    }
    let header = if super::bmp::signature(bytes) {
        Some(super::bmp::Bmp::parse(bytes, limit).map(|im| (im.width, im.height, b"bmp ")))
    } else if super::tiff::signature(bytes) {
        Some(super::tiff::dimensions(bytes, limit).map(|(w, h)| (w, h, b"tiff")))
    } else {
        None
    };
    if let Some(header) = header {
        return match header {
            Err("Offset is outside the bounds of the DataView") if limit < 64 * 64 * 4 => {
                Err("image exceeds memory budget")
            }
            Err("Offset is outside the bounds of the DataView") => Ok((64, 64, b"png ")),
            other => other,
        };
    }
    // image2 retains the PNG dimensions for a damaged image.
    let dimension = |i| {
        bytes
            .get(i..i + 4)
            .map(|b| u32::from_be_bytes(b.try_into().unwrap()) as usize)
            .filter(|n| *n != 0)
            .unwrap_or(64)
    };
    let (w, h) = if bytes.len() >= 24 {
        (dimension(16), dimension(20))
    } else {
        (64, 64)
    };
    if w.saturating_mul(h) > limit / 4 {
        return Err("image exceeds memory budget");
    }
    Ok((w, h, b"png "))
}

pub(super) fn decode_still(bytes: &[u8], limit: usize) -> Result<Raster, &'static str> {
    if super::exr::signature(bytes) {
        return super::exr::Image::read(bytes, limit)?.raster(limit);
    }
    if super::netpbm::signature(bytes) {
        return super::ffmpeg_pnm::Image::read(bytes, limit).map(|im| im.decode());
    }
    if bytes.starts_with(b"qoif") {
        return Raster::decode(bytes, limit);
    }
    Ok(match Raster::decode(bytes, limit) {
        Ok(im) => im,
        Err("image exceeds memory budget") => return Err("image exceeds memory budget"),
        Err(_) => {
            let (w, h, _) = still_info(bytes, limit)?;
            Raster {
                page: Default::default(),
                quantum: None, properties: Default::default(),
                resolution: Default::default(),
                width: w,
                height: h,
                alpha: true,
                gray: false,
                density: 72,
                orientation: None,
                pixels: vec![[180; 4]; w * h],
            }
        }
    })
}

pub(super) fn still_sample(start: f64, end: f64) -> bool {
    (start.max(0.) * 25.).round() < 1. && (end.min(0.04) * 25.).round() >= 1.
}

pub(super) fn render_still(
    bytes: &[u8],
    opts: super::y4m::Options<'_>,
    seek: super::InputTime,
    reslice: bool,
    emit: impl FnMut(super::y4m::Frame, super::y4m::TimedFrame) -> Result<(), &'static str>,
) -> Result<(usize, usize, u32), String> {
    if bytes.starts_with(b"qoif") {return super::qoi::render(bytes,opts,seek,emit);}
    if super::netpbm::signature(bytes) {return super::ffmpeg_pnm::render(bytes,opts,seek,emit);}
    let im = decode_still(bytes, opts.limit)?;
    let (w, h) = (im.width, im.height);
    // A still has one 25 Hz sample. A sub-tick input cut may preserve
    // its decoded pixels but leave no packet duration for a second cut.
    let start = seek.start.unwrap_or(0.).max(0.);
    let end = seek.end().unwrap_or(0.04);
    let visible = start < 0.04 && end > 0.;
    let packet = still_sample(start, end);
    let count = if visible && (!reslice || packet) {
        seek.loops.saturating_add(1)
    } else {
        0
    };
    if count > opts.limit / size_of::<(f64, f64)>() {
        return Err("frame index exceeds memory budget".into());
    }
    let times = (0..count).map(|i| (i as f64 / 25., 0.04));
    super::y4m::render_frames(w, h, (25., None), times, opts, |_| Ok(im.clone()), emit)?;
    Ok((w, h, 30))
}

pub(super) fn render(
    fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget, limit: usize,
    cwd: &str,
    path: &str,
    image_format: Option<&str>,
    pattern: Option<(usize, usize, usize)>,
    mut index: u64,
    filters: &[String],
    png_channels: Option<usize>,
    gif_flags: u8,
    (pixel_format, linear, image_pipe): (Option<&str>, bool, bool),
    decode: impl FnOnce(
        bool,
        &mut dyn FnMut(super::y4m::Frame, super::y4m::TimedFrame) -> Result<(), &'static str>,
    ) -> Result<(usize, usize, u32), String>,
) -> Result<Option<Vec<u8>>, String> {
    let mut data = Vec::new();
    let mut failure = None;
    let mut total = 0usize;
    let mut geometry = None;
    let animation=image_format==Some("gif") && pattern.is_none();
    let mut gif_pixels=Vec::new();
    let mut delays=Vec::new();
    let mut previous=0u64;
    let raw = matches!(image_format, Some("rgb24" | "bgr24" | "rgba" | "bgra" | "gray" | "yuv420p"));
    let dims = decode(pattern.is_some() || animation || raw || image_pipe, &mut |im, frame| {
        if image_format == Some("yuv420p")
            && let super::y4m::Frame::Yuv420 { planes, .. } = &im
        {
            if planes.len() > limit.saturating_sub(data.len()) { return Err("output byte limit exceeded"); }
            data.try_reserve_exact(planes.len()).map_err(|_| "output exceeds memory budget")?;
            data.extend_from_slice(planes);
            return Ok(());
        }
        let mut im = im.into_raster();
        let duration = frame.duration;
        if animation {
            let (w,h)=*geometry.get_or_insert((im.width,im.height));
                let n = w.saturating_mul(h);
                if n == 0 {
                    return Err("GIF dimensions exceed 16-bit frame fields");
                }
                if im.pixels.len() > n {
                    return Err("offset is out of bounds");
                }
                let end = gif_pixels.len().saturating_add(n);
                if end.saturating_mul(4).saturating_add((delays.len()+1)*2)>limit {return Err("image exceeds memory budget");}
            gif_pixels.append(&mut im.pixels);
            gif_pixels.resize(end,[0;4]);
            let ticks=(frame.pts*100.).round() as u64;
            if let Some(delay)=delays.last_mut() { *delay=ticks.saturating_sub(previous) as u16; }
            delays.push((((frame.pts+duration)*100.).round() as u64).saturating_sub(ticks) as u16);
            previous=ticks;
        } else if raw {
            let format=image_format.unwrap();
                if format == "gray" {
                    if !im.gray {
                        super::video_filter::Filter::new("format", "gray")
                            .apply(&mut im, limit)
                            .map_err(|_| "gray conversion failed")?;
                    }
                    if im.pixels.len() > limit.saturating_sub(data.len()) {
                        return Err("output byte limit exceeded");
                    }
                    data.extend(im.pixels.iter().map(|p| p[0]));
                } else if format == "yuv420p" {
                    let (w, h) = (im.width, im.height);
                    let cw = w.div_ceil(2);
                    let chroma = cw * h.div_ceil(2);
                    let size = w
                        .checked_mul(h)
                        .and_then(|n| n.checked_add(2 * chroma))
                        .filter(|&n| n <= limit.saturating_sub(data.len()))
                        .ok_or("output byte limit exceeded")?;
                    let start = data.len();
                    data.try_reserve_exact(size)
                        .map_err(|_| "output byte limit exceeded")?;
                    data.resize(start + size, 0);
                    let (y, uv) = data[start..].split_at_mut(w * h);
                    let (u, v) = uv.split_at_mut(chroma);
                    for (i, p) in im.pixels.iter().enumerate() {
                        let [r, g, b, _] = p.map(i32::from);
                        let luma = (8414 * r + 16519 * g + 3208 * b + (16 << 15) + 256) >> 9;
                        y[i] = ((luma + 32) >> 6) as u8;
                    }
                    for row in 0..h.div_ceil(2) {
                        for col in 0..cw {
                            let (mut r, mut g, mut b) = (0, 0, 0);
                            for dy in 0..2 {
                                for dx in 0..2 {
                                    let p = im.pixels
                                        [(row * 2 + dy).min(h - 1) * w + (col * 2 + dx).min(w - 1)]
                                    .map(i32::from);
                                    r += p[0];
                                    g += p[1];
                                    b += p[2];
                                }
                            }
                            let i = row * cw + col;
                            // Chroma uses one final rounding after the 2x2 average.
                            u[i] = ((-4857 * r - 9535 * g + 14392 * b + 65536).div_euclid(131072)
                                + 128) as u8;
                            v[i] = ((14392 * r - 12052 * g - 2340 * b + 65536).div_euclid(131072)
                                + 128) as u8;
                        }
                    }
                } else {
                    let channels = if matches!(format, "rgba" | "bgra") {
                        4
                    } else {
                        3
                    };
                    let size = im
                        .pixels
                        .len()
                        .checked_mul(channels)
                        .filter(|&n| n <= limit.saturating_sub(data.len()))
                        .ok_or("output byte limit exceeded")?;
                    data.try_reserve_exact(size)
                        .map_err(|_| "output byte limit exceeded")?;
                    for p in &im.pixels {
                        if matches!(format, "bgr24" | "bgra") {
                            data.extend_from_slice(&[p[2], p[1], p[0]]);
                        } else {
                            data.extend_from_slice(&p[..3]);
                        }
                        if channels == 4 {
                            data.push(p[3]);
                        }
                    }
                }
            } else if let Some(fmt) = image_format {
                if fmt == "tiff" {
                    im.orientation = None;
                }
                let frame = if matches!(fmt, "pgm" | "pbm") {
                    super::ffmpeg_pnm::encode(
                        &im,
                        fmt == "pbm",
                        limit.saturating_sub(im.pixels.capacity() * 4),
                    )?
                } else if fmt == "qoi" {
                    let alpha = pixel_format.map_or(im.alpha, |f| {
                        matches!(f, "rgba" | "bgra" | "argb" | "abgr" | "ya8" | "yuva420p")
                    });
                    super::qoi::encode(
                        &im,
                        alpha,
                        linear,
                        limit.saturating_sub(im.pixels.capacity() * 4),
                    )?
                } else if fmt == "png" && png_channels == Some(3) {
                    super::pixel_png(im.width, im.height, super::PngEncoding::Ffmpeg, |x, y| {
                        let p = im.pixels[y * im.width + x];
                        [p[0], p[1], p[2]]
                    })
                } else if fmt == "png" && png_channels.is_some() {
                    super::pixel_png(im.width, im.height, super::PngEncoding::Ffmpeg, |x, y| {
                        im.pixels[y * im.width + x]
                    })
                } else {
                    encode(&im, fmt, 85., if fmt == "png" { 0 } else { 72 }, limit)?
                };
                if frame.len() > limit {
                    return Err("output byte limit exceeded");
                }
                if let Some((i, j, width)) = pattern {
                    total = total.saturating_add(frame.len());
                    if total > limit {
                        return Err("output byte limit exceeded");
                    }
                    let name = format!("{}{index:0width$}{}", &path[..i], &path[j..]);
                    if let Err(e) = super::write_ffmpeg_output(
                        fs, budget,
                        &crate::vfs::path::absolute_operand(cwd, &name),
                        &frame,
                    ) {
                        failure = Some(e);
                        return Err("writing image sequence");
                    }
                    index += 1;
                } else if image_pipe {
                    if frame.len() > limit.saturating_sub(data.len()) {
                        return Err("output byte limit exceeded");
                    }
                    data.extend_from_slice(&frame);
                } else {
                    data = frame;
                }
            } else {
            if data.is_empty() {
                data =
                    super::y4m::header(im.width, im.height, frame.rate);
            }
            let (w, h) = *geometry.get_or_insert((im.width, im.height));
            im.width = w;
                im.height = h;
                im.pixels.resize(w * h, [0; 4]);
                data.extend_from_slice(b"FRAME\n");
                super::y4m::append_planes(&mut data, &im, limit)?;
            }
            Ok(())
        },
    );
    let (w, h, fps) = dims.map_err(|e| failure.unwrap_or(e))?;
    if pattern.is_some() {
        return Ok(None);
    }
    if animation {
        // The GIF muxer reserves the track dimensions. Decoded AVC pixels
        // may still include padding; JavaScript rejects an oversized copy.
        let (fw, fh) = geometry.unwrap_or((w, h));
        let (w, h) = if filters.is_empty() { (w, h) } else { (fw, fh) };
        if fw.saturating_mul(fh) > w.saturating_mul(h) {
            return Err("offset is out of bounds".into());
        }
        if fw * fh < w * h && !delays.is_empty() {
            let n = w.saturating_mul(h);
            if n.saturating_mul(delays.len()) > limit / 4 {
                return Err("image exceeds memory budget".into());
            }
            gif_pixels.resize(n * delays.len(), [0; 4]);
            let src = fw * fh;
            for i in (0..delays.len()).rev() {
                gif_pixels.copy_within(i * src..(i + 1) * src, i * n);
                gif_pixels[i * n + src..(i + 1) * n].fill([0; 4]);
            }
        }
        if delays.is_empty() {
            if w.saturating_mul(h) > limit / 4 {
                return Err("image exceeds memory budget".into());
            }
            gif_pixels.resize(w * h, [0; 4]);
        }
        return Ok(Some(super::gif::encode(
            w,
            h,
            &gif_pixels,
            super::gif::Timing {
                flags: gif_flags,
                delays: &delays,
                explicit_delay: true,
                repeat: None,
            },
            limit,
        )?));
    }
    if data.is_empty() {
        if image_format.is_some() {
            return Ok((raw || image_pipe).then_some(data));
        }
        data = super::y4m::header(w, h, f64::from(fps));
    }
    Ok(Some(data))
}
