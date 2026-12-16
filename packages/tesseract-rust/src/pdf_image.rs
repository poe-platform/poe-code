//! Wrap a bounded PNG/JPEG scan in a PDF page before the existing OCR pipeline.
use crate::Options;
use image::{ImageFormat, ImageReader};
use lopdf::{Document, Object, Stream, dictionary};
use std::io::Cursor;

pub(super) fn document(
    bytes: &[u8],
    options: &Options<'_>,
    dpi: Option<u32>,
) -> Result<Document, String> {
    let invalid = |error: image::ImageError| format!("Invalid input image: {error}");
    let format = image::guess_format(bytes).map_err(invalid)?;
    let reader = || ImageReader::with_format(Cursor::new(bytes), format);
    let (width, height) = reader().into_dimensions().map_err(invalid)?;
    if width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > options.limits.max_pixels as u64
    {
        return Err("OCR pixel limit exceeded".into());
    }
    let density = if let Some(dpi) = dpi {
        [f64::from(dpi); 2]
    } else {
        density(bytes, format, options.limits.max_input_bytes)?
            .filter(|dpi| dpi.iter().all(|v| *v > 96. && *v <= 5000.))
            .ok_or("Invalid input image: missing or implausible resolution; use --image-dpi")?
    };
    let mut reader = reader();
    let mut limits = image::Limits::default();
    limits.max_alloc = Some((options.limits.max_pixels as u64).saturating_mul(8));
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    reader.limits(limits);
    let decoded = reader.decode().map_err(invalid)?;
    if decoded.color().has_alpha() {
        return Err("Invalid input image: remove the alpha channel before OCR".into());
    }
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let mut image = Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => width, "Height" => height,
            "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
        },
        decoded.into_rgb8().into_raw(),
    );
    image.compress().map_err(|e| e.to_string())?;
    let image_id = doc.add_object(image);
    let (width, height) = (
        f64::from(width) * 72. / density[0],
        f64::from(height) * 72. / density[1],
    );
    let content = doc.add_object(Stream::new(
        dictionary! {},
        format!("q {width} 0 0 {height} 0 0 cm /Scan Do Q").into_bytes(),
    ));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages,
        "MediaBox" => vec![0.into(), 0.into(), Object::Real(width as f32), Object::Real(height as f32)],
        "Resources" => dictionary! { "XObject" => dictionary! { "Scan" => image_id } },
        "Contents" => content,
    });
    doc.objects.insert(
        pages,
        dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }
            .into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    Ok(doc)
}

fn density(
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
