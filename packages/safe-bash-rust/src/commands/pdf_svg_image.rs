use super::*;

pub(super) enum Source {
    Svg(SvgEl),
    Raster(super::super::pdf_image::Image),
}
pub(super) fn read(source: &str, work: &mut usize, depth: usize) -> Result<Source, String> {
    *work = work
        .checked_sub(source.len())
        .ok_or("Embedded SVG images exceed limit")?;
    let (header, data) = source
        .split_once(',')
        .ok_or("Expected an embedded SVG image")?;
    let mut parts = header.split(';');
    let mime = parts.next().unwrap_or("");
    let svg = mime.eq_ignore_ascii_case("data:image/svg+xml");
    if !svg
        && ![
            "data:image/png",
            "data:image/jpeg",
            "data:image/gif",
            "data:image/webp",
            "data:image/bmp",
            "data:image/tiff",
        ]
        .iter()
        .any(|m| mime.eq_ignore_ascii_case(m))
    {
        return Err("Unsupported SVG image source; expected an image data URL".into());
    }
    let mut base64 = false;
    for part in parts {
        if !base64 && part.eq_ignore_ascii_case("base64") {
            base64 = true;
        } else if !base64 && part.eq_ignore_ascii_case("charset=utf-8") {
        } else {
            return Err("Unsupported SVG image data encoding".into());
        }
    }
    let mut bytes = Vec::with_capacity(data.len());
    let mut encoded = data.as_bytes().iter().copied();
    while let Some(byte) = encoded.next() {
        if byte == b'%' {
            let high = encoded.next().and_then(|b| char::from(b).to_digit(16));
            let low = encoded.next().and_then(|b| char::from(b).to_digit(16));
            bytes.push(
                high.zip(low)
                    .map(|(a, b)| (a * 16 + b) as u8)
                    .ok_or("Invalid SVG image URL escape")?,
            );
        } else {
            bytes.push(byte);
        }
    }
    if base64 {
        bytes = super::super::super::base64_decode_strict(
            std::str::from_utf8(&bytes).map_err(|_| "Invalid SVG image base64")?,
        )
        .map_err(|_| "Invalid SVG image base64")?;
    }
    if !svg {
        use super::super::super::png_pixels::Raster;
        let mut raster = match super::super::super::png_pixels::still_format(&bytes) {
            Some("png") => terminal_png_rust::png::decode_srgb(&bytes, *work / 4).map(Raster::from),
            Some("jpeg" | "gif" | "bmp" | "tiff" | "webp") => Raster::decode(&bytes, *work / 4),
            _ => Err("Unsupported SVG image format"),
        }
        .map_err(str::to_owned)?;
        let cost = raster
            .pixels
            .len()
            .checked_mul(16)
            .ok_or("SVG image pixels exceed limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG image pixels exceed limit")?;
        // Account for orientation, RGB/alpha planes and compressed resources.
        if let Some(orientation) = raster.orientation {
            raster.orient(orientation);
        }
        return Ok(Source::Raster(super::super::pdf_image::Image::from_raster(
            raster,
        )));
    }
    let source = std::str::from_utf8(&bytes).map_err(|_| "Invalid SVG image UTF-8")?;
    let root = parse_svg_xml_impl(source, false, 10_000, 128_usize.saturating_sub(depth))?;
    if root.name.rsplit(':').next() != Some("svg") {
        return Err("Expected SVG image document".into());
    }
    Ok(Source::Svg(root))
}

pub(super) fn intrinsic_size(
    attrs: &BTreeMap<String, String>,
    bounds: Option<&[f64]>,
) -> Result<[f64; 2], String> {
    let dimension = |key| {
        attrs
            .get(key)
            .map(String::as_str)
            .filter(|v| v.trim() != "auto" && !v.trim().ends_with('%'))
            .map(|v| parse_svg_length_px(Some(v), 0.))
            .transpose()
    };
    let (width, height) = (dimension("width")?, dimension("height")?);
    Ok(match (width, height, bounds) {
        (Some(width), None, Some(b)) => [width, width / b[2] * b[3]],
        (None, Some(height), Some(b)) => [height / b[3] * b[2], height],
        (None, None, Some(b)) => [b[2], b[3]],
        _ => [width.unwrap_or(300.), height.unwrap_or(150.)],
    })
}
