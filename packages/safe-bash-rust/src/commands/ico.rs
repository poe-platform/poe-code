use super::super::structured::JVal::{Number, Object, Str};
use super::{
    media_probe::{self, Codec, Packet, ProbeOptions, StreamInfo},
    png_pixels::Raster,
};
use std::borrow::Cow;

pub(super) fn signature(bytes: &[u8]) -> bool {
    bytes.len() >= 6 && bytes[..2] == [0, 0] && matches!(bytes[2], 1 | 2) && bytes[3] == 0
}

pub(super) struct Image<'a> {
    pub data: &'a [u8],
    pub tag: &'static [u8; 4],
    pub raster: Raster,
}

impl Image<'_> {
    fn packet(
        &self,
        directory_colors: u8,
        remaining: &mut usize,
    ) -> Result<Cow<'_, [u8]>, &'static str> {
        if self.tag == b"png " {
            return Ok(Cow::Borrowed(self.data));
        }
        let size = self
            .data
            .len()
            .checked_add(14)
            .filter(|&size| size <= u32::MAX as usize)
            .ok_or("image exceeds memory budget")?;
        *remaining = remaining
            .checked_sub(size)
            .ok_or("image exceeds memory budget")?;
        let mut colors = u32::from_le_bytes(self.data[32..36].try_into().unwrap());
        if colors == 0 {
            colors = u32::from(directory_colors);
        }
        let bits = u16::from_le_bytes(self.data[14..16].try_into().unwrap());
        let default_palette = bits <= 8 && colors == 0;
        if default_palette {
            colors = 1 << bits;
        }
        let offset = colors
            .checked_mul(4)
            .and_then(|n| n.checked_add(54))
            .ok_or("Invalid ICO palette")?;
        let mut packet = vec![0; size];
        packet[..2].copy_from_slice(b"BM");
        packet[2..6].copy_from_slice(&(size as u32).to_le_bytes());
        packet[10..14].copy_from_slice(&offset.to_le_bytes());
        packet[14..].copy_from_slice(self.data);
        packet[22..26].copy_from_slice(&(self.raster.height as i32).to_le_bytes());
        if default_palette {
            packet[46..50].copy_from_slice(&colors.to_le_bytes());
        }
        Ok(Cow::Owned(packet))
    }
}

pub(super) fn times(
    seek: super::InputTime,
    limit: usize,
) -> Result<impl Iterator<Item = (f64, f64)>, &'static str> {
    let count = seek
        .loops
        .checked_add(1)
        .filter(|&n| n <= limit / size_of::<(f64, f64)>())
        .ok_or("frame index exceeds memory budget")?;
    Ok((0..count).map(|i| (i as f64 / 25., 0.04)))
}

pub(super) fn read<'a>(
    bytes: &'a [u8],
    remaining: &mut usize,
) -> Result<Vec<Image<'a>>, &'static str> {
    if !signature(bytes) {
        return Err("Invalid ICO directory");
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let directory = 6 + count * 16;
    if count == 0 || directory > bytes.len() {
        return Err("Truncated ICO directory");
    }
    if count > 32 {
        return Err("input stream count exceeds limit");
    }
    *remaining = remaining
        .checked_sub(count * size_of::<Image>())
        .ok_or("image exceeds memory budget")?;
    let mut images = Vec::with_capacity(count);
    for entry in bytes[6..directory].as_chunks::<16>().0 {
        let word = |i| u32::from_le_bytes(entry[i..i + 4].try_into().unwrap()) as u64;
        let (offset, length) = (word(12), word(8));
        if length < 8 || offset < directory as u64 || offset + length > bytes.len() as u64 {
            return Err("Invalid ICO image range");
        }
        let data = &bytes[offset as usize..(offset + length) as usize];
        let mut width = if entry[0] == 0 {
            256
        } else {
            usize::from(entry[0])
        };
        let mut height = if entry[1] == 0 {
            256
        } else {
            usize::from(entry[1])
        };
        let png = data.starts_with(b"\x89PNG\r\n\x1a\n");
        if !png {
            if data.len() < 40 {
                return Err("Truncated ICO DIB");
            }
            let w = i32::from_le_bytes(data[4..8].try_into().unwrap());
            let h = i32::from_le_bytes(data[8..12].try_into().unwrap());
            if w < 1
                || h < 2
                || h % 2 != 0
                || w % 256 != i32::from(entry[0])
                || h / 2 % 256 != i32::from(entry[1])
            {
                return Err("Unsupported ICO DIB dimensions");
            }
            width = w as usize;
            height = h as usize / 2;
        }
        let size = width
            .checked_mul(height)
            .and_then(|n| n.checked_mul(4))
            .ok_or("image exceeds memory budget")?;
        if size > *remaining {
            return Err("image exceeds memory budget");
        }
        let mut raster = if png {
            let image = Raster::decode(data, *remaining)?;
            if image.width != width || image.height != height {
                return Err("ICO PNG dimensions disagree with directory");
            }
            image
        } else {
            dib(data, width, height)?
        };
        raster.alpha = true;
        raster.gray = false;
        raster.density = 72;
        raster.resolution = Default::default();
        raster.orientation = None;
        *remaining -= size;
        images.push(Image {
            data,
            tag: if png { b"png " } else { b"bmp " },
            raster,
        });
    }
    Ok(images)
}

fn dib(data: &[u8], width: usize, height: usize) -> Result<Raster, &'static str> {
    let word = |i| u32::from_le_bytes(data[i..i + 4].try_into().unwrap()) as u64;
    let header = word(0);
    let bits = u16::from_le_bytes(data[14..16].try_into().unwrap()) as usize;
    if header < 40
        || header > data.len() as u64
        || data[12..14] != [1, 0]
        || word(16) != 0
        || !matches!(bits, 1 | 4 | 8 | 24 | 32)
    {
        return Err("Unsupported ICO DIB layout");
    }
    let colors = if bits <= 8 {
        let n = word(32);
        if n == 0 { 1 << bits } else { n }
    } else {
        0
    };
    if colors > 1 << bits {
        return Err("Invalid ICO palette");
    }
    let start = header + colors * 4;
    let stride = (width as u64 * bits as u64).div_ceil(32) * 4;
    let mask_stride = (width as u64).div_ceil(32) * 4;
    let mask = start + stride * height as u64;
    let end = mask + mask_stride * height as u64;
    if mask > data.len() as u64
        || (bits != 32 || mask < data.len() as u64) && end > data.len() as u64
    {
        return Err("Truncated ICO bitmap");
    }
    let mut pixels = Vec::with_capacity(width * height);
    let mut alpha = false;
    for y in 0..height {
        let row = (start + (height - 1 - y) as u64 * stride) as usize;
        for x in 0..width {
            let pixel = if bits <= 8 {
                let index = (data[row + x * bits / 8] >> (8 - bits - x * bits % 8)) as u64
                    & ((1 << bits) - 1);
                if index >= colors {
                    return Err("Invalid ICO palette index");
                }
                (header + index * 4) as usize
            } else {
                row + x * (bits / 8)
            };
            let a = if bits == 32 { data[pixel + 3] } else { 255 };
            alpha |= bits == 32 && a != 0;
            pixels.push([data[pixel + 2], data[pixel + 1], data[pixel], a]);
        }
    }
    for y in 0..height {
        for x in 0..width {
            let pixel = &mut pixels[y * width + x];
            if bits == 32 && !alpha {
                pixel[3] = 255;
            }
            if end <= data.len() as u64
                && data[(mask + (height - 1 - y) as u64 * mask_stride) as usize + x / 8]
                    & (128 >> (x % 8))
                    != 0
            {
                pixel[3] = 0;
            }
        }
    }
    Ok(Raster {
        page: Default::default(),
        quantum: None,
        properties: Default::default(),
        resolution: Default::default(),
        width,
        height,
        pixels,
        alpha: true,
        gray: false,
        density: 72,
        orientation: None,
    })
}

pub(super) fn write(images: &[Raster], limit: usize) -> Result<Vec<u8>, &'static str> {
    if images.is_empty() || images.len() > 65535 {
        return Err("ICO requires between 1 and 65535 images");
    }
    let mut size = 6 + images.len() * 16;
    if size > limit {
        return Err("output byte limit exceeded");
    }
    let mut payloads = Vec::new();
    for image in images {
        if image.width == 0 || image.height == 0 || image.width > 256 || image.height > 256 {
            return Err("ICO dimensions must be between 1 and 256");
        }
        let png = super::frame_output::encode(image, "png", 100., 0, limit - size)?;
        size = size
            .checked_add(png.len())
            .filter(|&n| n <= limit && n <= u32::MAX as usize)
            .ok_or("output byte limit exceeded")?;
        payloads.push(png);
    }
    let mut bytes = vec![0; 6 + images.len() * 16];
    bytes[2] = 1;
    bytes[4..6].copy_from_slice(&(images.len() as u16).to_le_bytes());
    for (i, (image, png)) in images.iter().zip(payloads).enumerate() {
        let p = 6 + i * 16;
        bytes[p] = image.width as u8;
        bytes[p + 1] = image.height as u8;
        bytes[p + 4] = 1;
        bytes[p + 6] = 32;
        bytes[p + 8..p + 12].copy_from_slice(&(png.len() as u32).to_le_bytes());
        let offset = bytes.len() as u32;
        bytes[p + 12..p + 16].copy_from_slice(&offset.to_le_bytes());
        bytes.extend_from_slice(&png);
    }
    Ok(bytes)
}

pub(super) fn report(
    bytes: &[u8],
    filename: &str,
    limit: usize,
    mut opts: ProbeOptions<'_>,
) -> Result<String, &'static str> {
    let mut remaining = limit;
    let images = read(bytes, &mut remaining)?;
    remaining = remaining
        .checked_sub(images.len() * size_of::<Cow<'_, [u8]>>())
        .ok_or("image exceeds memory budget")?;
    let mut packets = Vec::with_capacity(images.len());
    for (i, image) in images.iter().enumerate() {
        packets.push(image.packet(bytes[6 + i * 16 + 2], &mut remaining)?);
    }
    if opts.writer == "json" && opts.show.contains("frame") && opts.show.contains("packet") {
        opts.show.remove("frame");
        opts.show.remove("packet");
        opts.show.insert("packet_frame");
    }
    let select = opts.select;
    let counts = opts.counts;
    media_probe::report(opts, |section| {
        let rows = images
            .iter()
            .zip(&packets)
            .enumerate()
            .filter(move |(i, _)| media_probe::selected(select, "video", *i, *i))
            .flat_map(move |(i, (image, data))| {
                let codec = Codec::Video {
                    tag: image.tag,
                    width: Some(image.raster.width as i64),
                    height: Some(image.raster.height as u32),
                };
                let packet = Packet {
                    pts: 0,
                    dts: 0,
                    ticks: 1.,
                    size: data.len() as u64,
                    pos: u32::from_le_bytes(bytes[18 + i * 16..22 + i * 16].try_into().unwrap())
                        as u64,
                    key: true,
                };
                let stream = || {
                    StreamInfo {
                        codec,
                        scale: 25,
                        start: 0,
                        ticks: 1.,
                        sample_ticks: 1.,
                        id: i as u64 + 1,
                        language: "und".into(),
                        profile: None,
                        count: 1,
                        payload_bytes: image.data.len() as u64,
                        has_cts: false,
                    }
                    .stream(i, counts)
                };
                let record = |frame| {
                    let mut row = codec.record(i, 25, packet, frame);
                    if !frame {
                        // The ICO demuxer supplies no packet timestamps or duration.
                        row.retain(|(key, _)| {
                            !matches!(
                                *key,
                                "pts"
                                    | "pts_time"
                                    | "dts"
                                    | "dts_time"
                                    | "duration"
                                    | "duration_time"
                            )
                        });
                    }
                    row
                };
                let mut rows = match section {
                    "stream" => vec![stream()],
                    "packet" | "frame" => vec![record(section == "frame")],
                    "packet_frame" => [false, true]
                        .into_iter()
                        .map(|frame| {
                            let mut row = record(frame);
                            row.insert(
                                0,
                                ("type", Str(if frame { "frame" } else { "packet" }.into())),
                            );
                            row
                        })
                        .collect(),
                    _ => Vec::new(),
                };
                for row in &mut rows {
                    row.retain(|(key, _)| {
                        // Reconstructed BMP packets have no source file position.
                        if *key == "pos" && image.tag == b"bmp " {
                            return false;
                        }
                        !matches!(
                            *key,
                            "sample_aspect_ratio"
                                | "display_aspect_ratio"
                                | "color_range"
                                | "color_space"
                                | "pict_type"
                        )
                    });
                    for (key, value) in row {
                        match *key {
                            "time_base" => *value = Str("1/90000".into()),
                            "pix_fmt" => *value = Str("rgba".into()),
                            "codec_tag" => {
                                *value = Str(format!("0x{:08x}", u32::from_le_bytes(*image.tag)))
                            }
                            "flags" => *value = Str("K__".into()),
                            "disposition" => {
                                if let Object(values) = value {
                                    values.extend(
                                        [
                                            "non_diegetic",
                                            "captions",
                                            "descriptions",
                                            "metadata",
                                            "dependent",
                                            "still_image",
                                            "multilayer",
                                        ]
                                        .map(|key| (key.into(), Number(0., None))),
                                    );
                                }
                            }
                            _ => {}
                        }
                    }
                }
                rows
            });
        if section == "format" {
            let mut row = media_probe::format_row(
                filename,
                bytes.len(),
                ("ico", "Microsoft Windows ICO"),
                images.len(),
                0.04,
                vec![],
            );
            row.insert(3, ("nb_stream_groups", Number(0., None)));
            Box::new(std::iter::once(row))
        } else {
            Box::new(rows)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::super::structured::{JVal, parse_json_stream};
    use crate::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
    use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
    use std::sync::Arc;

    #[test]
    fn native_ico_packet_positions_match_recorded_ffprobe() {
        // FFprobe WASM 5.1.4: reconstructed BMP packets have no file position;
        // PNG packets retain their directory offsets in either image order.
        let JVal::Array(cases) = parse_json_stream(include_str!(
            "../../tests/fixtures/ico-packet-positions.json"
        ))
        .unwrap()
        .remove(0) else {
            panic!("recorded cases")
        };
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for case in cases {
            let JVal::Object(fields) = case else {
                panic!("recorded case")
            };
            let field = |name| &fields.iter().find(|(key, _)| key == name).unwrap().1;
            let JVal::Str(input) = field("inputHex") else {
                panic!("recorded input")
            };
            let bytes: Vec<_> = input
                .as_bytes()
                .as_chunks::<2>().0.iter()
                .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
                .collect();
            run_fuse_future(write_fuse_file(
                &*fs,
                b"/in.ico",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            let JVal::Array(packets) = field("packets") else {
                panic!("recorded packets")
            };
            for format in ["", "-f ico"] {
                for selected in [None, Some(0), Some(1)] {
                    let selection = selected
                        .map(|i| format!("-select_streams v:{i}"))
                        .unwrap_or_default();
                    let result = shell.exec(&format!(
                        "ffprobe -v error {format} {selection} -show_entries packet=stream_index,pos -of json /in.ico"
                    )).unwrap();
                    assert_eq!(result.exit_code, 0, "{}", result.stderr);
                    assert!(!result.used_typescript_bridge);
                    let expected = JVal::Object(vec![(
                        "packets".into(),
                        JVal::Array(
                            packets
                                .iter()
                                .enumerate()
                                .filter(|(i, _)| selected.is_none_or(|selected| selected == *i))
                                .map(|(_, packet)| packet.clone())
                                .collect(),
                        ),
                    )]);
                    assert_eq!(
                        parse_json_stream(&result.stdout).unwrap(),
                        vec![expected],
                        "{:?}: {format} {selection}",
                        field("name")
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod packet_tests {
    use super::*;

    #[test]
    fn ico_packet_headers_preserve_pixels_masks_and_png_bytes() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/ico-bmp-packets.json"))
                .unwrap();
        for case in cases {
            let input = case["inputHex"].as_str().unwrap();
            let bytes: Vec<_> = input
                .as_bytes()
                .as_chunks::<2>().0.iter()
                .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
                .collect();
            let images = read(&bytes, &mut { usize::MAX }).unwrap();
            for (i, image) in images.iter().enumerate() {
                let size = case["sizes"][i].as_u64().unwrap() as usize;
                let mut remaining = size;
                let packet = image.packet(bytes[8 + i * 16], &mut remaining).unwrap();
                assert_eq!(packet.len(), size);
                if image.tag == b"png " {
                    assert!(matches!(packet, Cow::Borrowed(_)));
                    assert_eq!(&*packet, image.data);
                    assert_eq!(remaining, size);
                } else {
                    assert_eq!(remaining, 0);
                    assert!(image.packet(0, &mut (size - 1)).is_err());
                    assert_eq!(&packet[..2], b"BM");
                    assert_eq!(&packet[2..6], &(size as u32).to_le_bytes());
                    assert_eq!(&packet[6..10], &[0; 4]);
                    assert_eq!(&packet[10..14], &54u32.to_le_bytes());
                    assert_eq!(&packet[22..26], &(image.raster.height as u32).to_le_bytes());
                    assert_eq!(&packet[14..22], &image.data[..8]);
                    assert_eq!(&packet[26..], &image.data[12..]);
                }
            }
            assert_eq!(
                bytes.iter().map(|b| format!("{b:02x}")).collect::<String>(),
                input
            );
            assert!(read(&bytes, &mut 63).is_err());
            if case["name"] == "bmp" {
                let settings = Default::default();
                let options = || ProbeOptions {
                    show: ["packet"].into_iter().collect(),
                    entries: None,
                    select: None,
                    counts: (false, false),
                    writer: "json",
                    settings: &settings,
                    limit: 4096,
                };
                let memory = size_of::<Image>() + 64 + size_of::<Cow<'_, [u8]>>() + 134;
                assert_eq!(
                    report(&bytes, "in.ico", memory - 1, options()),
                    Err("image exceeds memory budget")
                );
                assert!(report(&bytes, "in.ico", memory, options()).is_ok());
                let mut oversized = bytes.clone();
                oversized[26..30].copy_from_slice(&260i32.to_le_bytes());
                oversized[30..34].copy_from_slice(&520i32.to_le_bytes());
                assert!(matches!(
                    read(&oversized, &mut 1024),
                    Err("image exceeds memory budget")
                ));
            }
        }
    }

    #[test]
    fn ico_indexed_packet_retains_palette_and_mask() {
        let mut bytes = vec![0; 78];
        bytes[2] = 1;
        bytes[4] = 1;
        bytes[6..8].copy_from_slice(&[1, 1]);
        bytes[10] = 1;
        bytes[12] = 1;
        bytes[14] = 56;
        bytes[18] = 22;
        bytes[22] = 40;
        bytes[26] = 1;
        bytes[30] = 2;
        bytes[34] = 1;
        bytes[36] = 1;
        bytes[66..69].fill(255);
        bytes[70] = 128;
        bytes[74] = 128;
        let images = read(&bytes, &mut 1024).unwrap();
        let packet = images[0].packet(0, &mut 70).unwrap();
        assert_eq!(&packet[10..14], &62u32.to_le_bytes());
        assert_eq!(&packet[46..50], &2u32.to_le_bytes());
        assert_eq!(&packet[54..], &bytes[62..]);
        assert_eq!(images[0].raster.pixels[0][3], 0);
        assert_eq!(&bytes[54..58], &[0; 4]);
    }
}
