use super::super::media_probe::{self, Codec, Packet, ProbeOptions, StreamInfo};
use super::{audio_config, h264};

#[derive(Clone, Copy)]
struct Tag<'a> {
    codec: &'static [u8; 4],
    config: bool,
    key: bool,
    dts: i64,
    pos: u64,
    cts: i32,
    payload: &'a [u8],
}

fn tags(mut bytes: &[u8]) -> impl Iterator<Item = Tag<'_>> {
    let total = bytes.len();
    std::iter::from_fn(move || {
        loop {
            let pos = (total - bytes.len()) as u64;
            let h = bytes.get(..11)?;
            let n = u32::from_be_bytes([0, h[1], h[2], h[3]]) as usize;
            let end = 11 + n;
            let body = bytes.get(11..end)?;
            bytes = bytes.get(end.saturating_add(4)..).unwrap_or_default();
            let (codec, config, cts, key, payload) = match (h[0], body) {
                (9, [v, payload @ ..])
                    if v & 15 == 2 && matches!(v >> 4, 1..=4) && !payload.is_empty() =>
                {
                    (b"flv1", false, 0, v >> 4 == 1, payload)
                }
                (9, [v, packet_type, a, b, c, payload @ ..])
                    if v & 15 == 7
                        && ((*packet_type == 0 && payload.len() >= 7)
                            || (*packet_type == 1 && !payload.is_empty())) =>
                {
                    (
                        b"avc1",
                        *packet_type == 0,
                        i32::from_be_bytes([*a, *b, *c, 0]) >> 8,
                        v >> 4 == 1,
                        payload,
                    )
                }
                (8, [a, packet_type, payload @ ..])
                    if a >> 4 == 10
                        && ((*packet_type == 0 && payload.len() >= 2)
                            || (*packet_type == 1 && !payload.is_empty())) =>
                {
                    (b"mp4a", *packet_type == 0, 0, true, payload)
                }
                _ => continue,
            };
            return Some(Tag {
                codec,
                config,
                pos,
                key,
                cts,
                payload,
                dts: u32::from_be_bytes([h[7], h[4], h[5], h[6]]).into(),
            });
        }
    })
}

pub(super) fn packets(bytes: &[u8], video: bool) -> impl Iterator<Item = (Packet, &[u8])> + '_ {
    let mut samples = tags(bytes)
        .filter(move |t| (t.codec != b"mp4a") == video && !t.config)
        .peekable();
    std::iter::from_fn(move || {
        let tag = samples.next()?;
        let ticks = if video {
            samples
                .peek()
                .map_or(33, |n| (n.dts - tag.dts).max(1) as u64)
        } else {
            23
        };
        let size = tag.payload.len() as u64;
        let packet = Packet {
            pts: tag.dts + i64::from(tag.cts),
            dts: tag.dts,
            ticks: ticks as f64,
            size,
            pos: tag.pos,
            key: tag.key,
        };
        Some((packet, tag.payload))
    })
}

pub(super) struct Movie<'a> {
    pub bytes: &'a [u8],
    pub avc_config: Option<&'a [u8]>,
    pub tracks: Vec<(bool, StreamInfo)>,
}

pub(in super::super) fn tag_bytes(input: &[u8]) -> Result<&[u8], &'static str> {
    if input.len() < 9 || !input.starts_with(b"FLV\x01") {
        return Err("Invalid FLV file: missing FLV header signature");
    }
    let start = (super::u32_at(input, 5) as usize).saturating_add(4);
    Ok(input.get(start..).unwrap_or_default())
}

pub(super) fn timestamps(bytes: &[u8], video: bool) -> impl Iterator<Item = u32> + '_ {
    tags(bytes)
        .filter(move |t| !t.config && (t.codec != b"mp4a") == video)
        .map(|t| t.dts as u32)
}

fn sorenson_size(payload: &[u8]) -> Option<(u32, u32)> {
    let mut at = 0;
    let mut read = |n| {
        let mut value = 0;
        for _ in 0..n {
            value = value << 1 | u32::from((payload.get(at / 8)? >> (7 - at % 8)) & 1);
            at += 1;
        }
        Some(value)
    };
    if read(17)? != 1 || read(5)? > 1 {
        return None;
    }
    read(8)?; // Temporal reference precedes the picture-size code.
    let size = match read(3)? {
        0 => (read(8)?, read(8)?),
        1 => (read(16)?, read(16)?),
        2 => (352, 288),
        3 => (176, 144),
        4 => (128, 96),
        5 => (320, 240),
        6 => (160, 120),
        _ => return None,
    };
    (size.0 != 0 && size.1 != 0).then_some(size)
}

pub(super) fn parse(input: &[u8]) -> Result<Movie<'_>, &'static str> {
    let bytes = tag_bytes(input)?;
    let video_codec = tags(bytes)
        .find(|t| t.codec != b"mp4a")
        .map_or(b"avc1", |t| t.codec);
    let (mut width, mut height) = if video_codec == b"flv1" {
        (None, None)
    } else {
        (Some(320), Some(240))
    };
    let (mut rate, mut channels) = (44100, 2);
    let mut avc_config = None;
    for tag in tags(bytes) {
        if tag.codec == b"flv1" && width.is_none() {
            if let Some((w, h)) = sorenson_size(tag.payload) {
                (width, height) = (Some(w), Some(h));
            }
        }
        if !tag.config {
            continue;
        }
        if tag.codec == b"avc1" {
            avc_config = Some(tag.payload);
            if let Some(sps) = h264::Sequence::from_config(tag.payload) {
                if sps.width != 0 {
                    width = Some(sps.width);
                }
                if sps.height != 0 {
                    height = Some(sps.height);
                }
            } else if tag.payload[5] & 31 != 0 {
                // The production bit reader fills missing SPS fields with zero bits.
                (width, height) = (Some(16), Some(32));
            }
        } else {
            (_, rate, channels) = audio_config(tag.payload);
        }
    }
    let mut tracks = Vec::new();
    for (video, codec) in [
        (
            true,
            Codec::Video {
                tag: video_codec,
                width: width.map(i64::from),
                height,
            },
        ),
        (
            false,
            Codec::Audio {
                rate,
                channels: channels.into(),
                bits: 16,
                tag: b"mp4a",
                profile: false,
            },
        ),
    ] {
        let mut info = StreamInfo {
            codec,
            scale: 1000,
            start: 0,
            ticks: 0.,
            sample_ticks: 0.,
            id: tracks.len() as u64 + 1,
            language: "und".into(),
            profile: None,
            count: 0,
            payload_bytes: 0,
            has_cts: false,
        };
        for (p, _) in packets(bytes, video) {
            if info.count == 0 {
                info.start = p.pts;
            }
            info.count += 1;
            info.ticks += p.ticks;
            info.sample_ticks = info.ticks;
            info.payload_bytes += p.size;
            info.has_cts |= p.dts != p.pts;
        }
        if info.count != 0 || (video && avc_config.is_some()) {
            tracks.push((video, info));
        }
    }
    Ok(Movie {
        bytes,
        avc_config,
        tracks,
    })
}

pub(in super::super) fn report(
    input: &[u8],
    name: &str,
    opts: ProbeOptions<'_>,
) -> Result<String, &'static str> {
    let movie = parse(input)?;
    let tracks = &movie.tracks;
    let (counts, select) = (opts.counts, opts.select);
    let duration = tracks.iter().map(|(_, t)| t.ticks).fold(0., f64::max) / 1000.;
    media_probe::report(opts, |section| match section {
        "packet" | "frame" => {
            let bytes = movie.bytes;
            Box::new(tracks.iter().enumerate().flat_map(move |(i, (video, t))| {
                packets(bytes, *video).map(move |(mut p, _)| {
                    p.pos += (input.len() - bytes.len()) as u64;
                    t.codec.record(i, 1000, p, section == "frame")
                })
            }))
        }
        "stream" => Box::new(
            tracks
                .iter()
                .enumerate()
                .filter(move |(i, (video, _))| {
                    media_probe::selected(select, if *video { "video" } else { "audio" }, *i, 0)
                })
                .map(|(i, (_, t))| t.stream(i, counts)),
        ),
        "format" => Box::new(std::iter::once(media_probe::format_row(
            name,
            input.len(),
            ("flv", "FLV (Flash Video)"),
            tracks.len(),
            duration,
            vec![],
        ))),
        _ => Box::new(std::iter::empty()),
    })
}
