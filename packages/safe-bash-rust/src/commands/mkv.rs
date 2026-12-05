use super::super::{atoms, child, decoder_config, u16_at, u32_at};
use super::{Options, Track, audio_specific_config, h264};
use std::collections::BTreeMap;

type Result<T> = std::result::Result<T, &'static str>;

fn opus_config(bytes: &[u8], mp4: bool) -> Result<Vec<u8>> {
    let fields = if mp4 {
        bytes.strip_prefix(b"OpusHead\x01").ok_or("Invalid Opus identification header")?
    } else {
        bytes.strip_prefix(&[0]).ok_or("Invalid MP4 Opus configuration")?
    };
    if fields.len() < 10 || fields[0] == 0
        || fields[9] == 0 && fields[0] > 2
        || fields[9] != 0 && fields.len() < 12 + usize::from(fields[0])
    {
        return Err("Invalid Opus channel configuration");
    }
    let mut out = if mp4 { vec![0] } else { b"OpusHead\x01".to_vec() };
    out.extend_from_slice(fields);
    let start = out.len() - fields.len();
    out[start + 1..start + 3].reverse(); // pre-skip
    out[start + 3..start + 7].reverse(); // input sample rate
    out[start + 7..start + 9].reverse(); // output gain
    Ok(out)
}

struct Ebml {
    bytes: Vec<u8>,
    limit: usize,
    crc: bool,
}

fn size(n: usize) -> ([u8; 8], usize) {
    let n = n as u64;
    let width = (1..8).find(|w| n < (1 << (w * 7)) - 1).unwrap_or(8);
    ((n | 1 << (width * 7)).to_be_bytes(), 8 - width)
}

impl Ebml {
    fn append(&mut self, bytes: &[u8]) -> Result<()> {
        if bytes.len() > self.limit - self.bytes.len() {
            return Err("output byte limit exceeded");
        }
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    fn id(&mut self, id: u32) -> Result<()> {
        self.append(&id.to_be_bytes()[(id.leading_zeros() / 8) as usize..])
    }

    fn element(&mut self, id: u32, payload: &[u8]) -> Result<()> {
        self.id(id)?;
        let crc = self.crc
            && matches!(
                id,
                0x1549a966 | 0x1654ae6b | 0x1254c367 | 0x1f43b675 | 0x114d9b74 | 0x1c53bb6b | 0x1043a770
            );
        let (len, start) = size(payload.len() + if crc { 6 } else { 0 });
        self.append(&len[start..])?;
        if crc {
            self.append(&[0xbf, 0x84])?;
            self.append(&super::super::super::crc32_ieee(payload).to_le_bytes())?;
        }
        self.append(payload)
    }

    fn uint(&mut self, id: u32, n: u64) -> Result<()> {
        self.element(
            id,
            &n.to_be_bytes()[(n.leading_zeros() / 8).min(7) as usize..],
        )
    }

    fn group(&mut self, id: u32, children: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        self.id(id)?;
        let pos = self.bytes.len();
        self.append(&[0])?;
        let crc = self.crc
            && matches!(
                id,
                0x1549a966 | 0x1654ae6b | 0x1254c367 | 0x1f43b675 | 0x114d9b74 | 0x1c53bb6b | 0x1043a770
            );
        if crc {
            self.append(&[0xbf, 0x84, 0, 0, 0, 0])?;
        }
        children(self)?;
        if crc {
            let checksum = super::super::super::crc32_ieee(&self.bytes[pos + 7..]);
            self.bytes[pos + 3..pos + 7].copy_from_slice(&checksum.to_le_bytes());
        }
        let (len, start) = size(self.bytes.len() - pos - 1);
        if 7 - start > self.limit - self.bytes.len() {
            return Err("output byte limit exceeded");
        }
        self.bytes
            .splice(pos..pos + 1, len[start..].iter().copied());
        Ok(())
    }
}

struct Block<'a> {
    ms: i64,
    duration: u64,
    track: usize,
    key: bool,
    data: std::borrow::Cow<'a, [u8]>,
}

pub(super) fn write(
    tracks: &[Track<'_>],
    seconds: f64,
    movie_scale: u32,
    webm: bool,
    write_crc: bool,
    metadata: &BTreeMap<String, String>,
    stream_metadata: &[(&str, &str, &str)],
    audio: &Options,
    source_tags: &[super::Original<'_>],
    chapters: &[super::super::super::ffmpeg_input::Chapter],
) -> Result<Vec<u8>> {
    let mut out = Ebml {
        bytes: Vec::new(),
        limit: audio.limit,
        crc: write_crc && !webm,
    };
    let mut blocks = Vec::new();
    let mut packet_bytes = 0usize;
    let mut duration = (seconds * 1000.).round() as u64;
    let mut packet_end = i64::MIN;
    let mut first_timestamp = 0i64;
    let mut entries = Ebml {
        bytes: Vec::new(),
        limit: audio.limit,
        crc: false,
    };
    for (i, t) in tracks.iter().enumerate() {
        let (fourcc, entry) = atoms(t.stsd.get(8..).unwrap_or_default())
            .next()
            .unwrap_or((b"    ", &[]));
        let original = match source_tags[i] {
            super::Original::Matroska(t) => Some(t),
            _ => None,
        };
        let mut channels = 2;
        let mut codec_delay_ns = 0;
        let mut timescale = original.map_or(t.scale, |o| o.info.scale);
        entries.group(0xae, |w| {
            w.uint(0xd7, i as u64 + 1)?;
            w.uint(0x73c5, i as u64 + 1)?;
            w.uint(
                0x83,
                match t.kind {
                    "video" => 1,
                    "audio" => 2,
                    _ => 17,
                },
            )?;
            let offset = match u16_at(entry, 8) {
                1 => 44,
                2 => 64,
                _ => 28,
            };
            let (indication, asc) =
                decoder_config(child(entry.get(offset..).unwrap_or_default(), b"esds"));
            let codec: &[u8] = match (t.kind, fourcc) {
                ("video", b"png ") => b"V_MS/VFW/FOURCC",
                ("video", b"vp08") => b"V_VP8",
                ("video", b"vp09") => b"V_VP9",
                ("video", b"av01") => b"V_AV1",
                ("video", b"hvc1" | b"hev1") => b"V_MPEGH/ISO/HEVC",
                ("video", _) => b"V_MPEG4/ISO/AVC",
                ("audio", b"wvpk") => b"A_WAVPACK4",
                ("audio", _) if audio.clear_samples => b"A_AAC",
                ("audio", _) if original.is_some_and(|t| t.codec_id.starts_with("A_PCM/")) => {
                    original.unwrap().codec_id.as_bytes()
                }
                ("audio", b"\x01\0\0\0") => b"A_PCM/INT/LIT",
                ("audio", b"\x03\0\0\0") => b"A_PCM/FLOAT/IEEE",
                ("audio", b"vorb") => b"A_VORBIS",
                ("audio", b"Opus") => b"A_OPUS",
                ("audio", b"fLaC") => b"A_FLAC",
                ("audio", b".mp3") => b"A_MPEG/L3",
                ("audio", b"mp4a") if matches!(indication, 0x69 | 0x6b) => b"A_MPEG/L3",
                ("audio", _) => b"A_AAC",
                ("subtitle", b"ass ") => b"S_TEXT/ASS",
                ("subtitle", b"wvtt") => b"D_WEBVTT/SUBTITLES",
                _ if webm => b"S_TEXT/WEBVTT",
                _ => b"S_TEXT/UTF8",
            };
            w.element(0x86, codec)?;
            if codec == b"A_OPUS" {
                let head = if let Some(original) = original {
                    std::borrow::Cow::Borrowed(original.private)
                } else {
                    std::borrow::Cow::Owned(opus_config(child(entry.get(offset..).unwrap_or_default(), b"dOps"), false)?)
                };
                if head.len() < 19 { return Err("Invalid Opus identification header"); }
                w.element(0x63a2, &head)?;
                codec_delay_ns = original.map_or_else(
                    || u64::from(u16::from_le_bytes([head[10], head[11]])) * 1_000_000_000 / 48000,
                    |o| o.codec_delay_ns,
                );
                w.uint(0x56aa, codec_delay_ns)?;
                w.uint(0x56bb, original.map_or(80_000_000, |o| o.seek_preroll_ns))?;
            } else if !audio.clear_samples
                && let Some(original) = original
                && original.codec_delay_ns != 0
            {
                codec_delay_ns = original.codec_delay_ns;
                w.uint(0x56aa, codec_delay_ns)?;
            }
            if codec == b"S_TEXT/ASS" {
                w.element(0x63a2, entry.get(8..).unwrap_or_default())?;
            }
            let lang = [10, 5, 0].map(|shift| ((t.language >> shift) & 31) as u8 + 96);
            let mut language = original.map_or(lang.as_slice(), |t| t.info.language.as_bytes());
            let mut title = original.and_then(|t| t.title.as_deref());
            let ordinal = tracks[..i].iter().filter(|track| track.kind == t.kind).count();
            for &(spec, key, value) in stream_metadata {
                if !super::super::super::media_probe::selected(Some(spec), t.kind, i, ordinal) {
                    continue;
                }
                if key.eq_ignore_ascii_case("language") {
                    language = if value.is_empty() { b"und" } else { value.as_bytes() };
                } else if key.eq_ignore_ascii_case("title") {
                    title = Some(value);
                }
            }
            w.element(0x22b59c, language)?;
            if let Some(title) = title.filter(|s| !s.is_empty()) {
                w.element(0x536e, title.as_bytes())?;
            }
            if !matches!(codec, b"A_AAC" | b"A_OPUS" | b"A_WAVPACK4" | b"V_MPEG4/ISO/AVC" | b"V_MS/VFW/FOURCC")
                && t.kind != "subtitle"
                && let Some(o) = original
                && !o.private.is_empty()
            {
                w.element(0x63a2, o.private)?;
            }
            w.uint(0x88, u64::from(t.enabled))?;
            if codec == b"A_WAVPACK4" {
                w.element(0x63a2, original.map_or_else(|| t.samples.first().and_then(|s|s.data.get(8..10)).unwrap_or(&[0x10, 0x04]), |t| t.private))?;
            }
            if t.kind == "video" {
                if codec == b"V_MS/VFW/FOURCC" {
                    if let Some(first)=t.samples.first().filter(|s|s.duration>0) && t.samples.iter().all(|s|s.duration==first.duration) {
                        w.uint(0x23e383,u64::from(first.duration)*1_000_000_000/u64::from(t.scale))?;
                    }
                    let mut header = [0u8;40];
                    header[..4].copy_from_slice(&40u32.to_le_bytes());
                    header[4..8].copy_from_slice(&t.width.to_le_bytes());
                    header[8..12].copy_from_slice(&t.height.to_le_bytes());
                    header[12..14].copy_from_slice(&1u16.to_le_bytes());
                    header[14..16].copy_from_slice(&24u16.to_le_bytes());
                    header[16..20].copy_from_slice(b"png ");
                    w.element(0x63a2,&header)?;
                }
                if codec == b"V_MPEG4/ISO/AVC" {
                    let avcc = if matches!(fourcc, b"avc1" | b"avc3") {
                        source_tags[i].avcc(entry).unwrap_or_default()
                    } else {
                        &[]
                    };
                    let generated;
                    let avcc = if avcc.is_empty() {
                        generated = h264::configuration(i64::from(t.width), t.height, 30)?;
                        &generated
                    } else {
                        avcc
                    };
                    w.element(0x63a2, avcc)?;
                }
                w.group(0xe0, |w| {
                    w.uint(
                        0xb0,
                        source_tags[i]
                            .avi()
                            .map_or(t.width, |a| a.width.max(0) as u32)
                            .into(),
                    )?;
                    w.uint(0xba, u64::from(t.height))?;
                    if let Some(order) = original.map_or_else(
                        || {
                            if source_tags[i].avi().is_some() {
                                None
                            } else {
                                t.field_order
                            }
                        },
                        |t| t.field_order,
                    ) {
                        w.uint(0x9a, if order == "progressive" { 2 } else { 1 })?;
                        if order != "progressive" {
                            w.uint(
                                0x9d,
                                match order {
                                    "tt" => 1,
                                    "bb" => 6,
                                    "tb" => 9,
                                    _ => 14,
                                },
                            )?;
                        }
                    }
                    Ok(())
                })?;
            } else if t.kind == "audio" {
                let (rate, ch) = asc
                    .map(|b| {
                        let (_, r, c) = super::super::audio_config(b);
                        (r, u32::from(c))
                    })
                    .unwrap_or_else(|| {
                        (
                            if matches!(fourcc, b"wvpk" | b"\x01\0\0\0" | b"\x03\0\0\0") {
                                t.scale
                            } else {
                                u32_at(entry, 24) >> 16
                            },
                            u32::from(u16_at(entry, 16)),
                        )
                    });
                let (ch, bits) = match original
                    .filter(|_| codec.starts_with(b"A_PCM/"))
                    .map(|t| t.info.codec)
                {
                    Some(super::super::super::media_probe::Codec::Audio { channels, bits, .. }) => (channels, bits),
                    _ => (ch, u32::from(u16_at(entry, 18))),
                };
                let rate = audio
                    .rate
                    .unwrap_or(original.map_or(rate, |t| t.sample_rate.unwrap_or(t.info.scale)));
                channels = audio.channels.unwrap_or(ch);
                if audio.clear_samples {
                    timescale = rate;
                }
                if codec == b"A_AAC" {
                    let fallback = audio_specific_config(
                        original.map_or(rate, |o| audio.rate.or(o.sample_rate).unwrap_or(44100)),
                        channels,
                        2,
                    );
                    w.element(
                        0x63a2,
                        if audio.clear_samples || matches!(source_tags[i], super::Original::Flv(_))
                        {
                            &fallback
                        } else {
                            asc.unwrap_or(&fallback)
                        },
                    )?;
                }
                w.group(0xe1, |w| {
                    w.element(0xb5, &f64::from(rate).to_be_bytes())?;
                    w.uint(0x9f, u64::from(channels))?;
                    w.uint(0x6264, u64::from(bits))
                })?;
            }
            Ok(())
        })?;
        // MP4 materialization represents seek preroll with edit offsets. Keep
        // the relative presentation times until all streams can be shifted
        // together to nonnegative Matroska timestamps.
        let mut offset_ms = 0.;
        if matches!(source_tags[i], super::Original::None) {
            for edit in &t.edits {
                if edit[1] == u32::MAX {
                    offset_ms += f64::from(edit[0]) / f64::from(movie_scale) * 1000.;
                } else {
                    offset_ms -= f64::from(edit[1]) / f64::from(t.scale) * 1000.;
                    break;
                }
            }
        }
        let mut sample = |pts: f64, ticks: f64, data, key| -> Result<()> {
            let data = if fourcc == b"wvpk" && original.is_none() {
                let packet = super::super::super::wavpack::pack_matroska(data, audio.limit.saturating_sub(packet_bytes))?;
                if let std::borrow::Cow::Owned(bytes) = &packet { packet_bytes += bytes.capacity(); }
                packet
            } else { std::borrow::Cow::Borrowed(data) };
            if blocks.len() >= audio.limit / size_of::<Block>() {
                return Err("sample index exceeds memory budget");
            }
            let scale = f64::from(timescale.max(1));
            let delay_ms = (codec_delay_ns as f64 / 1e6).round() as i64;
            // Original blocks include CodecDelay; MP4 samples carry packet PTS.
            // Normalize all streams together using the audible timestamp.
            let ms = ((pts / scale * 1000. + offset_ms).round() as i64)
                .saturating_sub(if original.is_some() { delay_ms } else { 0 });
            first_timestamp = first_timestamp.min(ms);
            packet_end = packet_end.max(((pts + ticks) / scale * 1000. + offset_ms).round() as i64);
            blocks.push(Block {
                ms: ms.saturating_add(delay_ms),
                duration: ((ticks / scale * 1000.).round() as u64)
                    .max(u64::from(t.kind != "subtitle")),
                track: i,
                key,
                data,
            });
            Ok(())
        };
        if t.kind == "audio" && audio.clear_samples {
            sample(0., 1024., super::super::super::adts::silent(channels), true)?;
        } else if let super::Original::Transport(source) = source_tags[i]
            && !source.packets.is_empty()
        {
            for (s, p) in t.samples.iter().zip(&source.packets) {
                sample(p.pts as f64, p.ticks, &s.data, s.key)?;
            }
        } else if let Some(o) = original {
            for b in o.blocks.iter().take(t.samples.len()) {
                sample(b.dts as f64, b.ticks, b.data, b.key)?;
            }
        } else {
            let mut dts = t.first_dts;
            let mut source_ms = source_tags[i].timestamps(t.kind == "video");
            for s in &t.samples {
                sample(
                    source_ms.next().map_or(dts as f64, |n| n as f64) + s.cts as f64,
                    s.duration.into(),
                    s.data.as_ref(),
                    s.key,
                )?;
                dts += u64::from(s.duration);
            }
        }
    }
    out.limit = out.limit.checked_sub(packet_bytes).ok_or("WavPack packets exceed memory budget")?;
    blocks.sort_by_key(|b| (b.ms, b.track));
    let shift = first_timestamp.saturating_neg();
    for block in &mut blocks {
        block.ms = block.ms.saturating_add(shift);
    }
    duration = duration.max(packet_end.saturating_add(shift).max(0) as u64);
    out.group(0x1a45dfa3, |w| {
        for (id, n) in [(0x4286, 1), (0x42f7, 1), (0x42f2, 4), (0x42f3, 8)] {
            w.uint(id, n)?;
        }
        w.element(0x4282, if webm { b"webm" } else { b"matroska" })?;
        w.uint(0x4287, 4)?;
        w.uint(0x4285, 2)
    })?;
    let cue_count = blocks
        .iter()
        .filter(|b| b.key && tracks[b.track].kind == "video")
        .count();
    let cue_bytes = cue_count
        .checked_mul(size_of::<(u64, usize, usize, usize)>())
        .ok_or("sample index exceeds memory budget")?;
    out.limit = out
        .limit
        .checked_sub(cue_bytes)
        .ok_or("sample index exceeds memory budget")?;
    let mut cues = Vec::with_capacity(cue_count);
    out.group(0x18538067, |w| {
        let segment_start = w.bytes.len();
        let mut seek_payload = 0;
        let mut seek_position = 0;
        if cue_count > 0 {
            w.group(0x114d9b74, |w| {
                seek_payload = w.bytes.len();
                w.group(0x4dbb, |w| {
                    w.element(0x53ab, &0x1c53bb6bu32.to_be_bytes())?;
                    w.element(0x53ac, &[0; 8])?;
                    seek_position = w.bytes.len() - 8;
                    Ok(())
                })
            })?;
        }
        w.group(0x1549a966, |w| {
            w.uint(0x2ad7b1, 1000000)?;
            w.element(0x4489, &(duration.max(1) as f64).to_be_bytes())?;
            w.element(0x4d80, b"@poe-code/mp4-ast")?;
            w.element(
                0x5741,
                metadata
                    .get("encoder")
                    .map_or(b"@poe-code/mp4-ast", String::as_bytes),
            )?;
            if let Some(title) = metadata.get("title").filter(|s| !s.is_empty()) {
                w.element(0x7ba9, title.as_bytes())?;
            }
            Ok(())
        })?;
        w.element(0x1654ae6b, &entries.bytes)?;
        if !chapters.is_empty() {
            let new_ids = chapters.iter().any(|c| c.id == 0);
            w.group(0x1043a770, |w| w.group(0x45b9, |w| {
                if !webm { w.uint(0x45db, 1)?; }
                for (i, c) in chapters.iter().enumerate() {
                    let start = super::super::super::lrc::rescale(c.start, (1, i64::from(c.scale)), 1_000_000_000);
                    let end = super::super::super::lrc::rescale(c.end, (1, i64::from(c.scale)), 1_000_000_000);
                    if start < 0 || end < start { return Err("Invalid chapter start or end"); }
                    w.group(0xb6, |w| {
                        w.uint(0x73c4, if new_ids {i as u64 + 1} else {c.id as u64})?;
                        w.uint(0x91, start as u64)?;
                        w.uint(0x92, end as u64)?;
                        if let Some(title) = &c.title {
                            w.group(0x80, |w| {
                                w.element(0x85, title.as_bytes())?;
                                w.element(0x437c, b"und")
                            })?;
                        }
                        Ok(())
                    })?;
                }
                Ok(())
            }))?;
        }
        let mut tags = ["artist", "album", "date", "comment", "genre", "encoder"]
            .into_iter()
            .filter_map(|k| metadata.get(k).filter(|v| !v.is_empty()).map(|v| (k, v)))
            .peekable();
        if tags.peek().is_some() {
            w.group(0x1254c367, |w| {
                w.group(0x7373, |w| {
                    w.element(0x63c0, &[])?;
                    for (key, value) in tags {
                        w.group(0x67c8, |w| {
                            w.element(0x45a3, key.to_ascii_uppercase().as_bytes())?;
                            w.element(0x4487, value.as_bytes())
                        })?;
                    }
                    Ok(())
                })
            })?;
        }
        let mut blocks = blocks.into_iter().peekable();
        while let Some(first) = blocks.peek() {
            let start = first.ms;
            let cluster_position = w.bytes.len() - segment_start;
            w.group(0x1f43b675, |w| {
                let cluster_start = w.bytes.len() - if w.crc { 6 } else { 0 };
                w.uint(0xe7, start as u64)?;
                while let Some(b) = blocks.next_if(|b| b.ms - start <= 5000) {
                    if b.key && tracks[b.track].kind == "video" {
                        cues.push((
                            b.ms,
                            b.track + 1,
                            cluster_position,
                            w.bytes.len() - cluster_start,
                        ));
                    }
                    let sub = tracks[b.track].kind == "subtitle";
                    let block = |w: &mut Ebml| {
                        w.group(if sub { 0xa1 } else { 0xa3 }, |w| {
                            let [a, c] = ((b.ms - start) as u16).to_be_bytes();
                            w.append(&[
                                0x80 | ((b.track + 1) as u8 & 127),
                                a,
                                c,
                                if b.key && !sub { 128 } else { 0 },
                            ])?;
                            if tracks[b.track].stsd.get(12..16) == Some(b"wvtt")
                                && !source_tags[b.track]
                                    .matroska()
                                    .is_some_and(|t| t.codec_id.starts_with("D_WEBVTT/"))
                            {
                                w.append(b"\n\n")?;
                            }
                            w.append(&b.data)
                        })
                    };
                    if sub {
                        w.group(0xa0, |w| {
                            block(w)?;
                            w.uint(0x9b, b.duration)
                        })?;
                    } else {
                        block(w)?;
                    }
                }
                Ok(())
            })?;
        }
        if cue_count > 0 {
            let position = (w.bytes.len() - segment_start) as u64;
            w.bytes[seek_position..seek_position + 8].copy_from_slice(&position.to_be_bytes());
            if w.crc {
                let crc =
                    super::super::super::crc32_ieee(&w.bytes[seek_payload..seek_position + 8]);
                w.bytes[seek_payload - 4..seek_payload].copy_from_slice(&crc.to_le_bytes());
            }
            cues.sort_by_key(|&(time, track, _, _)| (time, track));
            w.group(0x1c53bb6b, |w| {
                for (time, track, position, relative) in cues {
                    w.group(0xbb, |w| {
                        w.uint(0xb3, time as u64)?;
                        w.group(0xb7, |w| {
                            w.uint(0xf7, track as u64)?;
                            w.uint(0xf1, position as u64)?;
                            w.uint(0xf0, relative as u64)
                        })
                    })?;
                }
                Ok(())
            })?;
        }
        Ok(())
    })?;
    Ok(out.bytes)
}

pub(super) fn as_mp4(
    movie: &super::super::mkv_input::Document<'_>,
    limit: usize,
) -> Result<Vec<u8>> {
    use super::super::super::media_probe::Codec;
    use super::{MATRIX, Sample, VideoCodec, audio_sample_entry, subtitle_entry, video_entry};
    use std::borrow::Cow;

    let mut remaining = limit;
    let mut tracks = Vec::with_capacity(movie.tracks.len());
    // Preserve A/V offsets when the source begins with codec priming before zero.
    let start = movie.tracks.iter().map(|t| t.info.start as f64 / f64::from(t.info.scale))
        .reduce(f64::min).unwrap_or(0.).min(0.);
    for t in &movie.tracks {
        let info = &t.info;
        remaining = remaining
            .checked_sub(
                info.count
                    .saturating_mul(size_of::<Sample>())
                    .saturating_add(size_of::<Track>()),
            )
            .ok_or("sample index exceeds memory budget")?;
        let (kind, handler, name, stsd, width, height) = match info.codec {
            Codec::Video { tag, width, height } => {
                let (w, h) = (width.unwrap_or(320) as u32, height.unwrap_or(240));
                let codec = if tag != b"avc1" {
                    VideoCodec::Still(tag)
                } else if t.private.len() >= 7 {
                    VideoCodec::Config(t.private)
                } else {
                    VideoCodec::Avc(30)
                };
                (
                    "video",
                    *b"vide",
                    b"VideoHandler".as_slice(),
                    video_entry(w as usize, h as usize, codec)?,
                    w,
                    h,
                )
            }
            Codec::Audio {
                tag,
                channels,
                bits,
                ..
            } => {
                let rate = t.sample_rate.unwrap_or(44100);
                let fallback = audio_specific_config(rate, channels, 2);
                let opus = if tag == b"Opus" { Some(opus_config(t.private, true)?) } else { None };
                (
                    "audio",
                    *b"soun",
                    b"SoundHandler".as_slice(),
                    if matches!(tag, b"fl32" | b"fl64") {
                        super::pcm_entry(
                            super::super::super::ffmpeg_pcm::Format::Float(bits as u16, false),
                            rate, channels, &[], true,
                        )?
                    } else {
                        audio_sample_entry(
                            tag,
                            rate,
                            channels,
                            bits,
                            if let Some(opus) = &opus {
                                opus
                            } else if t.private.is_empty() {
                                &fallback
                            } else {
                                t.private
                            },
                        )
                    },
                    0,
                    0,
                )
            }
            Codec::Subtitle { name } => (
                "subtitle",
                *b"sbtl",
                b"SubtitleHandler".as_slice(),
                subtitle_entry(name, t.private),
                0,
                0,
            ),
        };
        let language = info
            .language
            .to_lowercase()
            .encode_utf16()
            .chain(std::iter::repeat(u16::from(b'u')))
            .take(3)
            .fold(0, |n, c| (n << 5) | c.saturating_sub(96).clamp(1, 26));
        let mut samples = Vec::with_capacity(info.count);
        let wavpack = t.codec_id == "A_WAVPACK4";
        let track_scale = if wavpack { t.sample_rate.unwrap_or(44100) } else { info.scale };
        let mut wavpack_index = 0u32;
        let mut decode_time = 0i64;
        let ordered_video = kind == "video" && t.blocks.windows(2).all(|pair| pair[0].dts < pair[1].dts);
        let mut packets = t.packets().peekable();
        while let Some((p, data)) = packets.next() {
            let data = if t.codec_id == "A_WAVPACK4" {
                let mut packet = Vec::new();
                let count = super::super::super::wavpack::unpack_matroska(data, t.private, &mut packet, remaining)?;
                wavpack_index = wavpack_index.checked_add(count).ok_or("WavPack sample count exceeds limit")?;
                remaining = remaining.checked_sub(packet.capacity()).ok_or("sample index exceeds memory budget")?;
                Cow::Owned(packet)
            } else if t.codec_id.starts_with("D_WEBVTT/") {
                Cow::Borrowed(
                    data.splitn(3, |&b| b == b'\n')
                        .nth(2)
                        .ok_or("invalid Matroska WebVTT packet")?,
                )
            } else if p.size > data.len() as u64 {
                remaining = remaining
                    .checked_sub(p.size as usize)
                    .ok_or("sample index exceeds memory budget")?;
                let mut v = Vec::with_capacity(p.size as usize);
                v.extend_from_slice(&(data.len() as u16).to_be_bytes());
                v.extend_from_slice(data);
                Cow::Owned(v)
            } else {
                Cow::Borrowed(data)
            };
            let duration = if wavpack {
                u32::from_le_bytes(data[20..24].try_into().unwrap())
            } else if ordered_video && let Some((next, _)) = packets.peek() {
                // Advance to the observed next frame, rather than repeatedly
                // rounding DefaultDuration and admitting a frame past a cut.
                u32::try_from(next.pts - p.pts).map_err(|_| "track duration exceeds limit")?
            } else {
                p.ticks.round() as u32
            };
            samples.push(Sample {
                data,
                duration,
                // MP4 sample durations form a contiguous decode clock. Matroska
                // timestamps are presentation times and may contain gaps,
                // reordered frames, or fractional default frame durations.
                cts: ((p.pts as f64 / f64::from(info.scale) - start) * f64::from(track_scale))
                    .round() as i64 - decode_time,
                key: p.key,
                description: 1,
            });
            decode_time += i64::from(duration);
        }
        let ticks = if wavpack { f64::from(wavpack_index) } else if info.count == 0 {
            info.ticks
        } else {
            decode_time as f64
        };
        tracks.push(Track {
            id: info.id as u32,
            scale: track_scale,
            media_ticks: ticks as u32,
            movie_ticks: (ticks / f64::from(track_scale) * 1000.).round() as u32,
            samples,
            first_dts: (info.start as f64 / f64::from(info.scale) * f64::from(track_scale)).round() as u64,
            fragment_sample_size: None,
            stsd: stsd.into(),
            edits: vec![],
            kind,
            handler,
            name,
            width,
            height,
            volume: if kind == "audio" { 256 } else { 0 },
            enabled: t.default,
            field_order: None,
            language,
            matrix: MATRIX,
        });
    }
    super::write(
        &tracks,
        1000,
        b"isom\0\0\x02\0isomiso2avc1mp41",
        &movie
            .tags
            .iter()
            .map(|(k, v)| ((*k).into(), v.clone()))
            .collect(),
        &[],
        false,
        true,
        limit,
    )
}
