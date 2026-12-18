// Bounded JPEG 2000 raster decoding. The PDF color space takes precedence over
// the container; palette mappings and channel definitions belong to the samples.
use jpeg2000_decoder::{ConvertedChannelType, DecodeOptions, ResourceLimits, jp2};

pub(super) fn decode(
    data: &[u8],
    width: usize,
    height: usize,
    components: Option<usize>,
    limit: usize,
    memory: &crate::commands::archive::pdf_reader::Memory,
) -> Option<Vec<[u8; 4]>> {
    let count = width.checked_mul(height)?;
    if data.len() > limit || count > limit / 4 || !matches!(components, None | Some(1 | 3)) {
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
        if (
            file.header().image.width as usize,
            file.header().image.height as usize,
        ) != (width, height)
            || file.has_composition()
            || file.compositing_layer_count() != 0
        {
            return None;
        }
        Some(file)
    };
    let options = DecodeOptions::new(limits);
    let image = if container.is_some() {
        // This applies pclr/cmap and retains cdef, unlike decode_codestream.
        jpeg2000_decoder::decode_jp2(data, &options).ok()?
    } else {
        jpeg2000_decoder::decode_codestream(data, &options).ok()?
    };
    if image.width() as usize != width || image.height() as usize != height {
        return None;
    }
    let embedded = container.as_ref().map(|file| &file.header().color);
    let profile = if components.is_none() {
        embedded.and_then(|color| color.icc_profile())
    } else {
        None
    };
    let icc = if let Some(bytes) = profile {
        let bounds = moxcms::ParsingOptions::default();
        let profile = moxcms::ColorProfile::new_from_slice_with_options(
            bytes,
            moxcms::ParsingOptions {
                max_profile_size: (available / 64).min(bounds.max_profile_size),
                max_allowed_clut_size: (available / 64).min(bounds.max_allowed_clut_size),
                max_allowed_trc_size: (available / 256).min(bounds.max_allowed_trc_size),
            },
        )
        .ok()?;
        if profile.color_space != moxcms::DataColorSpace::Rgb {
            return None;
        }
        Some(
            profile
                .create_in_place_transform_8bit(
                    moxcms::Layout::Rgba,
                    &moxcms::ColorProfile::new_srgb(),
                    moxcms::TransformOptions::default(),
                )
                .ok()?,
        )
    } else {
        None
    };
    let explicit =
        components.map(|n| jp2::ColorSpecification::enumerated(if n == 1 { 17 } else { 16 }));
    let rgb = jp2::ColorSpecification::enumerated(16);
    let color = if icc.is_some() {
        &rgb
    } else {
        explicit.as_ref().or(embedded)?
    };
    let converted = jpeg2000_decoder::convert_jp2_color(&image, color, options.limits()).ok()?;
    let channels = converted.channels();
    // Embedded alpha still requires the PDF SMaskInData composition contract.
    if !matches!(channels.len(), 1 | 3)
        || channels
            .iter()
            .any(|c| matches!(c.channel_type(), ConvertedChannelType::Alpha { .. }))
        || channels.iter().any(|c| c.samples().len() != count)
    {
        return None;
    }
    let mut pixels = Vec::with_capacity(count);
    for i in 0..count {
        let sample = |c: usize| (channels[c].samples()[i] >> 8) as u8;
        pixels.push(if channels.len() == 1 {
            let value = sample(0);
            [value, value, value, 255]
        } else {
            [sample(0), sample(1), sample(2), 255]
        });
    }
    if let Some(icc) = icc {
        icc.transform(pixels.as_flattened_mut()).ok()?;
    }
    Some(pixels)
}
