// Strict JPEG 2000 raster admission. The PDF supplies the color space; embedded
// profiles, palette/channel mappings, alpha and subsampled components are not
// qualified by this path. Decode arrays are bounded before pixel allocation.
use jpeg2000_decoder::{DecodeOptions, ResourceLimits, TypedSamples, codestream, jp2};

pub(super) fn decode(
    data: &[u8],
    width: usize,
    height: usize,
    components: usize,
    limit: usize,
    memory: &crate::commands::archive::pdf_reader::Memory,
) -> Option<Vec<[u8; 4]>> {
    let count = width.checked_mul(height)?;
    if data.len() > limit || count > limit / 4 || !matches!(components, 1 | 3) {
        return None;
    }
    if let Some(memory) = memory {
        memory.reserve(count.checked_mul(4)?).ok()?;
    }
    // The decoder bounds individual metadata, coefficient and output arrays.
    // Admit their overlap, packet records and transform scratch together, then
    // release that admission on every return, retaining only the RGBA pixels.
    let available = memory
        .as_ref()
        .map_or(limit, |m| limit.min(m.remaining_bytes()));
    let bytes = (available / 64) as u64;
    let _workspace = memory
        .as_ref()
        .map(|m| m.reserve_temporary(available))
        .transpose()
        .ok()?;
    let hard = ResourceLimits::HARDENED;
    let limits = hard
        .with_maximum_input_bytes((limit as u64).min(hard.maximum_input_bytes()))
        .ok()?
        .with_maximum_decoded_bytes(bytes.min(hard.maximum_decoded_bytes()))
        .ok()?
        .with_maximum_metadata_bytes(bytes.min(hard.maximum_metadata_bytes()))
        .ok()?
        .with_maximum_packet_header_bytes(bytes.min(hard.maximum_packet_header_bytes()))
        .ok()?
        .with_maximum_code_block_bytes(bytes.min(hard.maximum_code_block_bytes()))
        .ok()?
        .with_maximum_code_blocks((bytes / 1024).min(hard.maximum_code_blocks()))
        .ok()?
        .with_maximum_packets((bytes / 128).min(hard.maximum_packets()))
        .ok()?
        .with_maximum_tile_parts((bytes / 1024).min(u64::from(hard.maximum_tile_parts())) as u32)
        .ok()?
        .with_maximum_codestreams(1)
        .ok()?
        .with_maximum_work_units(
            (limit as u64)
                .saturating_mul(4)
                .min(hard.maximum_work_units()),
        )
        .ok()?;
    let container = if data.starts_with(b"\xff\x4f") {
        None
    } else {
        let file = jp2::parse(data, &limits).ok()?;
        let header = file.header();
        if (
            header.image.width as usize,
            header.image.height as usize,
            usize::from(header.image.components),
        ) != (width, height, components)
            || header.image.bit_depth
                != (jp2::ComponentBitDepth::Uniform {
                    bits: 8,
                    signed: false,
                })
            || header.color.method
                != (jp2::ColorMethod::Enumerated {
                    color_space: if components == 1 { 17 } else { 16 },
                })
            || header.palette.is_some()
            || !header.component_mappings.is_empty()
            || !header.channel_definition_records.is_empty()
            || file.has_composition()
            || file.compositing_layer_count() != 0
        {
            return None;
        }
        Some(file)
    };
    let encoded = match &container {
        Some(file) => file.codestream(0).ok()?.data(),
        None => data,
    };
    let info = codestream::parse(encoded, &limits).ok()?;
    let size = &info.image_size;
    if (
        size.width as usize,
        size.height as usize,
        usize::from(size.components),
    ) != (width, height, components)
        || size.x_origin != 0
        || size.y_origin != 0
        || size.uniform_bit_depth != Some(8)
        || size.uniform_signed != Some(false)
    {
        return None;
    }
    for c in 0..size.components {
        let info = size.component(c).ok()?;
        if info.x_subsampling != 1
            || info.y_subsampling != 1
            || info.x_registration != 0
            || info.y_registration != 0
        {
            return None;
        }
    }
    let image = jpeg2000_decoder::decode_codestream(encoded, &DecodeOptions::new(limits)).ok()?;
    if image.width() as usize != width
        || image.height() as usize != height
        || image.components().len() != components
    {
        return None;
    }
    let mut planes = Vec::with_capacity(components);
    for component in image.components() {
        let TypedSamples::Unsigned(samples) = component.samples() else {
            return None;
        };
        if samples.len() != count {
            return None;
        }
        planes.push(samples);
    }
    let mut pixels = Vec::with_capacity(count);
    for i in 0..count {
        let sample = |c: usize| u8::try_from(planes[c][i]).ok();
        pixels.push(if components == 1 {
            let v = sample(0)?;
            [v, v, v, 255]
        } else {
            [sample(0)?, sample(1)?, sample(2)?, 255]
        });
    }
    Some(pixels)
}
