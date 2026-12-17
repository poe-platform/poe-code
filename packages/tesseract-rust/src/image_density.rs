//! Resolution metadata without decoding a second pixel buffer.
use image::ImageFormat;
use std::io::Cursor;

pub(crate) fn density(
    bytes: &[u8],
    format: ImageFormat,
    max_bytes: usize,
) -> Result<Option<[f64; 2]>, String> {
    if format == ImageFormat::Png {
        let decoder =
            png::Decoder::new_with_limits(Cursor::new(bytes), png::Limits { bytes: max_bytes });
        let reader = decoder
            .read_info()
            .map_err(|e| format!("Invalid input image: {e}"))?;
        return Ok(reader
            .info()
            .pixel_dims
            .filter(|d| d.unit == png::Unit::Meter)
            .map(|d| [f64::from(d.xppu) * 0.0254, f64::from(d.yppu) * 0.0254]));
    }
    if format == ImageFormat::Tiff {
        use tiff::tags::Tag;
        let mut decoder = tiff::decoder::Decoder::new(Cursor::new(bytes))
            .map_err(|e| format!("Invalid input image: {e}"))?;
        let unit = match decoder
            .get_tag_unsigned::<u16>(Tag::ResolutionUnit)
            .unwrap_or(2)
        {
            2 => 1.,
            3 => 2.54,
            _ => return Ok(None),
        };
        let mut density = [0.; 2];
        for (index, tag) in [Tag::XResolution, Tag::YResolution].into_iter().enumerate() {
            let Ok(tiff::decoder::ifd::Value::Rational(numerator, denominator)) =
                decoder.get_tag(tag)
            else {
                return Ok(None);
            };
            if denominator == 0 {
                return Ok(None);
            }
            density[index] = f64::from(numerator) / f64::from(denominator) * unit;
        }
        return Ok(Some(density));
    }
    if format == ImageFormat::Bmp {
        // Windows DIB headers store signed pixels per meter; OS/2's 12-byte
        // header has no resolution fields. Pixels were already decoded safely.
        return Ok(bytes
            .get(14..18)
            .filter(|size| u32::from_le_bytes((*size).try_into().unwrap()) >= 40)
            .and_then(|_| bytes.get(38..46))
            .map(|density| {
                [
                    f64::from(i32::from_le_bytes(density[..4].try_into().unwrap())) * 0.0254,
                    f64::from(i32::from_le_bytes(density[4..].try_into().unwrap())) * 0.0254,
                ]
            }));
    }
    if format != ImageFormat::Jpeg {
        return Ok(None);
    }
    // JPEG metadata is a sequence of length-prefixed marker segments. Stop at
    // the scan; entropy-coded bytes are not marker metadata.
    let mut rest = &bytes[2..];
    while rest.first() == Some(&0xff) {
        rest = &rest[1..];
        if rest.first() == Some(&0xff) {
            continue;
        }
        let Some((&marker, segment)) = rest.split_first() else {
            break;
        };
        if marker == 0xda || marker == 0xd9 {
            break;
        }
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            rest = segment;
            continue;
        }
        let Some(length) = segment.get(..2) else {
            break;
        };
        let length = usize::from(u16::from_be_bytes([length[0], length[1]]));
        if length < 2 || length > segment.len() {
            break;
        }
        let data = &segment[2..length];
        if marker == 0xe0 && data.starts_with(b"JFIF\0") && data.len() >= 12 {
            let unit = match data[7] {
                1 => 1.,
                2 => 2.54,
                _ => return Ok(None),
            };
            return Ok(Some([
                f64::from(u16::from_be_bytes([data[8], data[9]])) * unit,
                f64::from(u16::from_be_bytes([data[10], data[11]])) * unit,
            ]));
        }
        rest = &segment[length..];
    }
    Ok(None)
}
