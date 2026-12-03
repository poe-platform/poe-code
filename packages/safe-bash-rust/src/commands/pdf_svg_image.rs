use super::*;

pub(super) fn document(source: &str, work: &mut usize, depth: usize) -> Result<SvgEl, String> {
    *work = work
        .checked_sub(source.len())
        .ok_or("Embedded SVG images exceed limit")?;
    let (header, data) = source
        .split_once(',')
        .ok_or("Expected an embedded SVG image")?;
    let bytes = match header {
        "data:image/svg+xml;base64" => super::super::super::base64_decode_strict(data)
            .map_err(|_| "Invalid SVG image base64")?,
        "data:image/svg+xml" | "data:image/svg+xml;charset=utf-8" => {
            let mut bytes = Vec::with_capacity(data.len());
            let mut source = data.as_bytes().iter().copied();
            while let Some(byte) = source.next() {
                if byte == b'%' {
                    let high = source.next().and_then(|b| char::from(b).to_digit(16));
                    let low = source.next().and_then(|b| char::from(b).to_digit(16));
                    bytes.push(
                        (high
                            .zip(low)
                            .map(|(a, b)| a * 16 + b)
                            .ok_or("Invalid SVG image URL escape")?) as u8,
                    );
                } else {
                    bytes.push(byte);
                }
            }
            bytes
        }
        _ => return Err("Unsupported SVG image source; expected SVG data URL".into()),
    };
    let source = std::str::from_utf8(&bytes).map_err(|_| "Invalid SVG image UTF-8")?;
    let root = parse_svg_xml_impl(source, false, 10_000, 128_usize.saturating_sub(depth))?;
    if root.name.rsplit(':').next() != Some("svg") {
        return Err("Expected SVG image document".into());
    }
    Ok(root)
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
