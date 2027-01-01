//! Dependency-free RGBA PNG publication with optional physical resolution.
use crate::{raster::Image, zlib};
fn chunk(output: &mut Vec<u8>, name: &[u8; 4], bytes: &[u8]) {
    output.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    output.extend_from_slice(name);
    output.extend_from_slice(bytes);
    let crc = image_codecs_rust::png::crc32(name.iter().chain(bytes).copied());
    output.extend_from_slice(&crc.to_be_bytes());
}
pub(crate) fn validate(image: &Image) -> Result<usize, &'static str> {
    let pixels = (image.width as usize)
        .checked_mul(image.height as usize)
        .filter(|p| *p > 0 && *p <= 32 * 1024 * 1024)
        .ok_or("image dimensions exceed pixel limit")?;
    if pixels.checked_mul(4) != Some(image.rgba.len()) {
        return Err("RGBA length does not match image dimensions");
    }
    Ok(pixels)
}
pub fn encode(
    image: &Image,
    max_output_bytes: usize,
    ppi: Option<f64>,
) -> Result<Vec<u8>, &'static str> {
    validate(image)?;
    let resolution = ppi
        .map(|ppi| {
            let pixels_per_meter = (ppi / 0.0254).round();
            if !ppi.is_finite() || ppi <= 0. || pixels_per_meter > u32::MAX as f64 {
                return Err("PNG resolution must be positive and finite");
            }
            Ok(pixels_per_meter as u32)
        })
        .transpose()?;
    let raw_size = image.rgba.len() + image.height as usize;
    let overhead = 57 + if resolution.is_some() { 21 } else { 0 };
    if overhead > max_output_bytes {
        return Err("PNG output byte limit exceeded");
    }
    let mut raw = Vec::with_capacity(raw_size);
    for row in image.rgba.chunks_exact(image.width as usize * 4) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    let compressed = zlib::encode(&raw, max_output_bytes - overhead)?;
    let mut output = Vec::with_capacity(overhead + compressed.len());
    output.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&image.width.to_be_bytes());
    header.extend_from_slice(&image.height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(&mut output, b"IHDR", &header);
    if let Some(resolution) = resolution {
        let mut data = Vec::with_capacity(9);
        data.extend_from_slice(&resolution.to_be_bytes());
        data.extend_from_slice(&resolution.to_be_bytes());
        data.push(1);
        chunk(&mut output, b"pHYs", &data);
    }
    chunk(&mut output, b"IDAT", &compressed);
    chunk(&mut output, b"IEND", &[]);
    Ok(output)
}
