//! Shared embedded-image admission for SVG layout and pixel/vector export.
use image_codecs_rust::{bmp, gif, image::DecodedImage, image_header, jpeg, png};
fn input<'a>(url: &'a str, remaining: &mut usize) -> Result<(&'a str, Vec<u8>), &'static str> {
    *remaining = remaining
        .checked_sub(url.len())
        .ok_or("SVG operation limit exceeded")?;
    let (media, payload) = url
        .strip_prefix("data:")
        .and_then(|v| v.split_once(','))
        .ok_or("SVG images require embedded data URLs")?;
    let media = media
        .strip_suffix(";base64")
        .ok_or("SVG image data must use base64")?;
    if url.len() > 2 * 1024 * 1024 {
        return Err("SVG image input byte limit exceeded");
    }
    let bytes = mcp_protocol_rust::formats::base64_decode(payload)
        .map_err(|_| "invalid SVG image base64")?;
    Ok((media, bytes))
}
fn size(media: &str, bytes: &[u8]) -> Result<[usize; 2], &'static str> {
    let dimensions = match media {
        "image/png" => {
            let h = image_header::Png::read(bytes, |_| Ok(()))?;
            let h = h.ihdr.ok_or("Invalid PNG header")?;
            [
                u32::from_be_bytes(h[..4].try_into().unwrap()) as usize,
                u32::from_be_bytes(h[4..8].try_into().unwrap()) as usize,
            ]
        }
        "image/jpeg" | "image/jpg" => {
            let h = image_header::jpeg(bytes)?;
            [h.width as usize, h.height as usize]
        }
        "image/gif" => {
            let (w, h) = gif::dimensions(bytes)?;
            [w as usize, h as usize]
        }
        "image/bmp" | "image/x-ms-bmp" => {
            let h = bmp::Bmp::parse(bytes, usize::MAX)?;
            [h.width, h.height]
        }
        _ => return Err("unsupported SVG image format"),
    };
    if dimensions.contains(&0) {
        return Err("Invalid image dimensions");
    }
    Ok(dimensions)
}
pub fn dimensions(url: &str, remaining: &mut usize) -> Result<[f64; 2], &'static str> {
    let (media, bytes) = input(url, remaining)?;
    Ok(size(media, &bytes)?.map(|v| v as f64))
}
pub(crate) fn decode(
    url: &str,
    remaining: &mut usize,
    pixel_bytes: usize,
) -> Result<DecodedImage, &'static str> {
    let (media, bytes) = input(url, remaining)?;
    let [width, height] = size(media, &bytes)?;
    let pixels = width
        .checked_mul(height)
        .filter(|&n| n <= pixel_bytes / 4)
        .ok_or("SVG image exceeds pixel budget")?;
    *remaining = remaining
        .checked_sub(pixels.saturating_mul(64))
        .ok_or("SVG operation limit exceeded")?;
    // PNG 16-bit samples and decoder rows can coexist with the RGBA output.
    let limit = pixels
        .saturating_mul(12)
        .saturating_add(bytes.len())
        .saturating_add(65536);
    match media {
        "image/png" => png::decode_srgb(&bytes, limit),
        "image/jpeg" | "image/jpg" => jpeg::decode(&bytes, limit),
        "image/gif" => gif::decode(&bytes, 1, limit, |_, _| Ok(())),
        "image/bmp" | "image/x-ms-bmp" => bmp::decode(&bytes, limit),
        _ => Err("unsupported SVG image format"),
    }
}
