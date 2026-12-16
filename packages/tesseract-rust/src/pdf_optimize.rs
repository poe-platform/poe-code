//! Bounded, in-process PDF image optimization. Keep original bytes unless smaller.
use super::PdfOptions;
use crate::{Options, remaining_time};
use flate2::{Compression, read::ZlibDecoder, write::ZlibEncoder};
use lopdf::{Document, Object, Stream};
use std::{
    collections::BTreeSet,
    io::{Read, Write},
    time::Instant,
};

pub(super) fn optimize(
    doc: &mut Document,
    pdf: &PdfOptions,
    options: &Options<'_>,
    started: Instant,
) -> Result<(), String> {
    // Alpha and explicit masks may be recompressed losslessly, never quantized.
    let masks: BTreeSet<_> = doc
        .objects
        .values()
        .filter_map(|o| o.as_stream().ok())
        .flat_map(|s| {
            [b"SMask".as_slice(), b"Mask"]
                .into_iter()
                .filter_map(|key| s.dict.get(key).and_then(Object::as_reference).ok())
        })
        .collect();
    let ids: Vec<_> = doc.objects.keys().copied().collect();
    for id in ids {
        remaining_time(options, started)?;
        let Ok(stream) = doc.get_object(id).and_then(Object::as_stream) else {
            continue;
        };
        if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Image") {
            continue;
        }
        let matte = stream
            .dict
            .get(b"SMask")
            .ok()
            .and_then(|o| doc.dereference(o).ok())
            .and_then(|(_, o)| o.as_stream().ok())
            .is_some_and(|s| s.dict.has(b"Matte"));
        if matte || stream.dict.has(b"Decode") {
            continue;
        }
        let lossless = masks.contains(&id)
            || stream.dict.has(b"Mask")
            || stream
                .dict
                .get(b"ImageMask")
                .and_then(Object::as_bool)
                .unwrap_or(false);
        let Some(candidate) = optimize_image(doc, stream, pdf, options, started, lossless)? else {
            continue;
        };
        // A new palette can use two PDF bytes per color byte plus its dictionary.
        let palette_overhead = match candidate.dict.get(b"ColorSpace") {
            Ok(Object::Array(parts))
                if stream.dict.get(b"ColorSpace").ok()
                    != candidate.dict.get(b"ColorSpace").ok() =>
            {
                parts
                    .last()
                    .and_then(|p| p.as_str().ok())
                    .map_or(0, |p| p.len() * 2 + 100)
            }
            _ => 0,
        };
        if candidate.content.len() + palette_overhead < stream.content.len() {
            doc.objects.insert(id, Object::Stream(candidate));
        }
    }
    doc.prune_objects();
    doc.compress();
    remaining_time(options, started)?;
    Ok(())
}

fn optimize_image(
    doc: &Document,
    stream: &Stream,
    pdf: &PdfOptions,
    options: &Options<'_>,
    started: Instant,
    lossless: bool,
) -> Result<Option<Stream>, String> {
    let integer = |name| {
        stream
            .dict
            .get(name)
            .and_then(Object::as_i64)
            .ok()
            .and_then(|v| u32::try_from(v).ok())
    };
    let (Some(width), Some(height), Some(bits)) = (
        integer(b"Width"),
        integer(b"Height"),
        integer(b"BitsPerComponent"),
    ) else {
        return Ok(None);
    };
    if width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > options.limits.max_pixels as u64
        || ![1, 2, 4, 8].contains(&bits)
    {
        return Ok(None);
    }
    let Some(colorspace) = stream
        .dict
        .get(b"ColorSpace")
        .ok()
        .and_then(|o| doc.dereference(o).ok())
        .map(|(_, o)| o)
    else {
        return Ok(None);
    };
    let channels = match colorspace {
        Object::Name(name) if name == b"DeviceRGB" => 3,
        Object::Name(name) if name == b"DeviceGray" => 1,
        Object::Array(parts) if parts.len() == 4 && parts[0].as_name().ok() == Some(b"Indexed") => {
            1
        }
        _ => return Ok(None),
    };
    let indexed = matches!(colorspace, Object::Array(_));
    let filters = if stream.dict.has(b"Filter") {
        match stream.filters() {
            Ok(filters) => filters,
            Err(_) => return Ok(None),
        }
    } else {
        Vec::new()
    };
    let mut candidate = stream.clone();
    if filters == [b"DCTDecode".as_slice()]
        && bits == 8
        && !indexed
        && pdf.optimize >= 2
        && !lossless
        && !stream.dict.has(b"DecodeParms")
    {
        let mut reader = image::ImageReader::with_format(
            std::io::Cursor::new(&stream.content),
            image::ImageFormat::Jpeg,
        );
        let mut limits = image::Limits::default();
        limits.max_alloc = Some((options.limits.max_pixels as u64).saturating_mul(8));
        limits.max_image_width = Some(width);
        limits.max_image_height = Some(height);
        reader.limits(limits);
        let Ok(image) = reader.decode() else {
            return Ok(None);
        };
        if image.width() != width || image.height() != height {
            return Ok(None);
        }
        let quality = if pdf.jpeg_quality != 0 {
            pdf.jpeg_quality
        } else if pdf.optimize == 3 {
            40
        } else {
            75
        };
        let mut encoded = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut encoded, quality);
        if channels == 1 {
            encoder.encode_image(&image.to_luma8())
        } else {
            encoder.encode_image(&image.to_rgb8())
        }
        .map_err(|e| e.to_string())?;
        candidate.set_content(encoded);
        return Ok(Some(candidate));
    }
    if !filters.is_empty() && filters != [b"FlateDecode".as_slice()] {
        return Ok(None);
    }
    let row_bytes = (width as usize * channels * bits as usize).div_ceil(8);
    let Some(pixels) = pixels(doc, stream, row_bytes, channels, bits, width, height) else {
        return Ok(None);
    };
    let mut encoded = ZlibEncoder::new(Vec::new(), Compression::best());
    encoded.write_all(&pixels).map_err(|e| e.to_string())?;
    candidate.set_content(encoded.finish().map_err(|e| e.to_string())?);
    candidate.dict.set("Filter", "FlateDecode");
    candidate.dict.remove(b"DecodeParms");
    // Index/color-key relationships and alpha samples remain untouched.
    if pdf.optimize >= 2 && bits == 8 && !indexed && !lossless {
        let quality = if pdf.png_quality != 0 {
            pdf.png_quality
        } else if pdf.optimize == 3 {
            30
        } else {
            70
        };
        quantize(&mut candidate, &pixels, channels, quality, options, started)?;
    }
    Ok(Some(candidate))
}

fn pixels(
    doc: &Document,
    stream: &Stream,
    row_bytes: usize,
    channels: usize,
    bits: u32,
    width: u32,
    height: u32,
) -> Option<Vec<u8>> {
    let expected = row_bytes.checked_mul(height as usize)?;
    if !stream.dict.has(b"Filter") {
        return (stream.content.len() == expected).then(|| stream.content.clone());
    }
    let params = match stream.dict.get(b"DecodeParms") {
        Ok(object) => match doc.dereference(object).ok().map(|(_, o)| o) {
            Some(Object::Dictionary(params)) => Some(params),
            Some(Object::Null) => None,
            _ => return None,
        },
        Err(_) => None,
    };
    let value = |key, default| {
        params
            .and_then(|p| p.get(key).ok())
            .and_then(|o| o.as_i64().ok())
            .unwrap_or(default)
    };
    let predictor = value(b"Predictor", 1);
    if predictor != 1
        && (value(b"Colors", 1) != channels as i64
            || value(b"Columns", 1) != i64::from(width)
            || value(b"BitsPerComponent", 8) != i64::from(bits))
    {
        return None;
    }
    if predictor != 1 && predictor != 2 && !(10..=15).contains(&predictor) {
        return None;
    }
    if predictor == 2 && bits != 8 {
        return None;
    }
    let limit = expected.checked_add(if predictor >= 10 { height as usize } else { 0 })?;
    let probe = limit.checked_add(1)?;
    let mut decoded = Vec::new();
    if ZlibDecoder::new(stream.content.as_slice())
        .take(probe as u64)
        .read_to_end(&mut decoded)
        .is_err()
    {
        return None;
    }
    if decoded.len() != limit {
        return None;
    }
    if predictor >= 10 {
        let mut pixels = Vec::with_capacity(expected);
        let mut previous = vec![0; row_bytes];
        for row in decoded.chunks_exact_mut(row_bytes + 1) {
            let Ok(filter) = lopdf::filters::png::FilterType::try_from(row[0]) else {
                return None;
            };
            let row = &mut row[1..];
            lopdf::filters::png::decode_row(
                filter,
                (channels * bits as usize).div_ceil(8),
                &previous,
                row,
            );
            pixels.extend_from_slice(row);
            previous.copy_from_slice(row);
        }
        decoded = pixels;
    } else if predictor == 2 {
        for row in decoded.chunks_exact_mut(row_bytes) {
            for i in channels..row.len() {
                row[i] = row[i].wrapping_add(row[i - channels]);
            }
        }
    }
    Some(decoded)
}

fn quantize(
    candidate: &mut Stream,
    pixels: &[u8],
    channels: usize,
    quality: u8,
    options: &Options<'_>,
    started: Instant,
) -> Result<(), String> {
    let color = |p: &[u8]| {
        exoquant::Color::new(
            p[0],
            p[if channels == 1 { 0 } else { 1 }],
            p[if channels == 1 { 0 } else { 2 }],
            255,
        )
    };
    // Bound the training histogram independently of image size; inspect every
    // remapped pixel against the requested fidelity before accepting the result.
    let histogram: exoquant::Histogram = pixels
        .chunks_exact(channels)
        .step_by((pixels.len() / channels).div_ceil(65536))
        .map(color)
        .collect();
    let space = exoquant::SimpleColorSpace::default();
    let mut quantizer = exoquant::Quantizer::new(&histogram, &space);
    let colors = (16 + usize::from(quality) * 240 / 100).min(histogram.iter().count());
    while quantizer.num_colors() < colors {
        remaining_time(options, started)?;
        quantizer.step();
    }
    let palette = quantizer.colors(&space);
    let dither = exoquant::ditherer::None;
    let remapper = exoquant::Remapper::new(&palette, &space, &dither);
    let mut indices = Vec::with_capacity(pixels.len() / channels);
    let mut error = 0_u64;
    for (i, index) in remapper
        .remap_iter(
            Box::new(pixels.chunks_exact(channels).map(color)),
            pixels.len() / channels,
        )
        .enumerate()
    {
        if i % 4096 == 0 {
            remaining_time(options, started)?;
        }
        let original = color(&pixels[i * channels..][..channels]);
        let mapped = palette[index as usize];
        for (a, b) in [
            (original.r, mapped.r),
            (original.g, mapped.g),
            (original.b, mapped.b),
        ] {
            error += i64::from(a).abs_diff(i64::from(b)).pow(2);
        }
        indices.push(index);
    }
    // Quality 100 requires exact colors. Lower levels allow bounded mean error.
    let allowed = u64::from(100 - quality).pow(2) * indices.len() as u64 * 3 / 25;
    if error > allowed {
        return Ok(());
    }
    let palette: Vec<u8> = palette
        .iter()
        .flat_map(|c| [c.r, c.g, c.b].into_iter().take(channels))
        .collect();
    let mut encoded = ZlibEncoder::new(Vec::new(), Compression::best());
    encoded.write_all(&indices).map_err(|e| e.to_string())?;
    let encoded = encoded.finish().map_err(|e| e.to_string())?;
    if encoded.len() + palette.len() * 2 + 100 < candidate.content.len() {
        candidate.set_content(encoded);
        candidate.dict.set(
            "ColorSpace",
            vec![
                "Indexed".into(),
                if channels == 1 {
                    "DeviceGray".into()
                } else {
                    "DeviceRGB".into()
                },
                ((palette.len() / channels - 1) as i64).into(),
                Object::String(palette, lopdf::StringFormat::Hexadecimal),
            ],
        );
    }
    Ok(())
}
