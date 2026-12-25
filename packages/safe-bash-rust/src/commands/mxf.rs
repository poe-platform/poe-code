use super::media_probe::{self, Codec, Packet, ProbeOptions};
use std::collections::BTreeMap;

const HEADER: &[u8] = &[6, 14, 43, 52, 2, 5, 1, 1, 13, 1, 2, 1, 1, 2];
const METADATA: &[u8] = &[6, 14, 43, 52, 2, 83, 1, 1, 13, 1, 1, 1, 1, 1];
const ESSENCE: &[u8] = &[6, 14, 43, 52, 1, 2, 1, 1, 13, 1, 3, 1];

pub(super) fn header_offset(bytes: &[u8]) -> Option<usize> {
    // SMPTE 377 permits at most 64 KiB of run-in before the header partition.
    bytes
        .windows(16)
        .take(65536)
        .position(|key| key.starts_with(HEADER))
}

fn take<'a>(bytes: &'a [u8], pos: &mut usize, size: usize) -> Result<&'a [u8], &'static str> {
    let end = pos.checked_add(size).ok_or("Invalid MXF data bounds")?;
    let value = bytes.get(*pos..end).ok_or("Invalid MXF data bounds")?;
    *pos = end;
    Ok(value)
}

struct Klvs<'a> {
    bytes: &'a [u8],
    pos: usize,
}
impl<'a> Iterator for Klvs<'a> {
    type Item = Result<(usize, &'a [u8], &'a [u8]), &'static str>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.pos == self.bytes.len() {
            return None;
        }
        let result = (|| {
            let offset = self.pos;
            let key = take(self.bytes, &mut self.pos, 16)?;
            if !key.starts_with(&[6, 14, 43, 52]) {
                return Err("Invalid MXF KLV key");
            }
            let first = take(self.bytes, &mut self.pos, 1)?[0];
            let mut length = usize::from(first);
            if first & 128 != 0 {
                let count = usize::from(first & 127);
                if count == 0 || count > 8 {
                    return Err("Invalid MXF BER length");
                }
                length = 0;
                for &byte in take(self.bytes, &mut self.pos, count)? {
                    length = length
                        .checked_mul(256)
                        .and_then(|n| n.checked_add(usize::from(byte)))
                        .ok_or("Invalid MXF BER length")?;
                }
            }
            Ok((offset, key, take(self.bytes, &mut self.pos, length)?))
        })();
        if result.is_err() {
            self.pos = self.bytes.len();
        }
        Some(result)
    }
}

struct LocalSet<'a> {
    kind: u8,
    bytes: &'a [u8],
}
impl<'a> LocalSet<'a> {
    fn field(&self, tag: u16) -> Option<&'a [u8]> {
        // Each local set is bounds-checked before it enters the metadata map.
        let mut pos = 0;
        while pos < self.bytes.len() {
            let field = u16::from_be_bytes(self.bytes[pos..pos + 2].try_into().unwrap());
            let size = usize::from(u16::from_be_bytes(
                self.bytes[pos + 2..pos + 4].try_into().unwrap(),
            ));
            pos += 4;
            if field == tag {
                return Some(&self.bytes[pos..pos + size]);
            }
            pos += size;
        }
        None
    }

    fn integer(&self, tag: u16) -> Result<Option<u32>, &'static str> {
        self.field(tag)
            .map(|bytes| {
                if !matches!(bytes.len(), 1 | 2 | 4) {
                    return Err("Invalid MXF integer field");
                }
                Ok(bytes.iter().fold(0u32, |n, &b| n * 256 + u32::from(b)))
            })
            .transpose()
    }

    fn references(&self, tag: u16) -> Result<std::slice::Iter<'a, [u8; 16]>, &'static str> {
        let Some(bytes) = self.field(tag) else {
            return Ok([].iter());
        };
        let mut pos = 0;
        let count = u32::from_be_bytes(take(bytes, &mut pos, 4)?.try_into().unwrap()) as usize;
        let size = u32::from_be_bytes(take(bytes, &mut pos, 4)?.try_into().unwrap());
        if size != 16 || count > (bytes.len() - pos) / 16 {
            return Err("Invalid MXF references");
        }
        Ok(bytes[pos..pos + count * 16].as_chunks::<16>().0.iter())
    }
}

struct Track {
    number: [u8; 4],
    width: u32,
    height: u32,
    rate: u32,
    denominator: u32,
    count: usize,
    delay: i64,
}

pub(super) fn report(
    bytes: &[u8],
    filename: &str,
    limit: usize,
    opts: ProbeOptions<'_>,
) -> Result<String, &'static str> {
    use super::super::structured::JVal::{Number, Str};
    if bytes.len() > limit {
        return Err("MXF input exceeds memory budget");
    }
    let start = header_offset(bytes).ok_or("Invalid MXF header partition")?;
    let mut remaining = limit;
    let mut sets = BTreeMap::new();
    for klv in (Klvs { bytes, pos: start }) {
        let (_, key, data) = klv?;
        if !key.starts_with(METADATA) {
            continue;
        }
        let mut pos = 0;
        while pos < data.len() {
            let field = take(data, &mut pos, 4)?;
            let size = usize::from(u16::from_be_bytes(field[2..].try_into().unwrap()));
            take(data, &mut pos, size)?;
        }
        let set = LocalSet {
            kind: key[14],
            bytes: data,
        };
        if let Some(id) = set.field(0x3c0a) {
            if id.len() != 16 {
                return Err("Invalid MXF instance ID");
            }
            if !sets.contains_key(id) {
                // Include the B-tree node overhead; payloads stay borrowed.
                remaining = remaining
                    .checked_sub(256)
                    .ok_or("MXF metadata exceeds memory budget")?;
            }
            sets.insert(id, set);
        }
    }
    let mut tracks: Vec<Track> = Vec::new();
    for source in sets.values().filter(|set| set.kind == 0x37) {
        let descriptor = source
            .field(0x4701)
            .and_then(|id| sets.get(id))
            .ok_or("Missing MXF essence descriptor")?;
        for id in source.references(0x4403)? {
            let track = sets.get(id.as_slice()).ok_or("Missing MXF source track")?;
            let Some(number) = track.field(0x4804) else {
                continue;
            };
            let number: [u8; 4] = number.try_into().map_err(|_| "Invalid MXF track number")?;
            if number == [0; 4] || tracks.iter().any(|t| t.number == number) {
                continue;
            }
            let track_id = track.integer(0x4801)?.ok_or("Missing MXF track ID")?;
            let mut desc = descriptor;
            if descriptor.kind == 0x44 {
                desc = descriptor
                    .references(0x3f01)?
                    .filter_map(|id| sets.get(id.as_slice()))
                    .find(|desc| desc.integer(0x3006) == Ok(Some(track_id)))
                    .ok_or("Missing MXF linked descriptor")?;
            } else if desc.integer(0x3006)?.is_some_and(|id| id != track_id) {
                return Err("Invalid MXF linked track ID");
            }
            let coding = desc.field(0x3201).ok_or("Unsupported MXF essence codec")?;
            // The UL registry-version byte is not part of codec identity.
            if coding.len() != 16
                || coding.get(8..13) != Some(&[4, 1, 2, 2, 1])
                || !matches!(coding[13], 1..=4)
            {
                return Err("Unsupported MXF essence codec");
            }
            let width = desc
                .integer(0x3209)?
                .or(desc.integer(0x3203)?)
                .filter(|&n| n > 0)
                .ok_or("Invalid MXF width")?;
            let height = desc
                .integer(0x3208)?
                .or(desc.integer(0x3202)?)
                .filter(|&n| n > 0)
                .ok_or("Invalid MXF height")?;
            let rate = track
                .field(0x4b01)
                .filter(|data| data.len() == 8)
                .ok_or("Invalid MXF edit rate")?;
            let numerator = u32::from_be_bytes(rate[..4].try_into().unwrap());
            let denominator = u32::from_be_bytes(rate[4..].try_into().unwrap());
            if numerator == 0
                || denominator == 0
                || numerator > i32::MAX as u32
                || denominator > i32::MAX as u32
            {
                return Err("Invalid MXF edit rate");
            }
            if tracks.len() == 32 {
                return Err("MXF stream count exceeds limit");
            }
            remaining = remaining
                .checked_sub(size_of::<Track>())
                .ok_or("MXF tracks exceed memory budget")?;
            tracks
                .try_reserve_exact(1)
                .map_err(|_| "MXF tracks exceed memory budget")?;
            tracks.push(Track {
                number,
                width,
                height,
                rate: numerator,
                denominator,
                count: 0,
                delay: 0,
            });
        }
    }
    if tracks.is_empty() {
        return Err("Missing MXF essence descriptors");
    }
    let mut packets: Vec<(usize, Packet)> = Vec::new();
    for klv in (Klvs { bytes, pos: start }) {
        let (offset, key, data) = klv?;
        if !key.starts_with(ESSENCE) {
            continue;
        }
        let Some((index, track)) = tracks
            .iter_mut()
            .enumerate()
            .find(|(_, t)| t.number == key[12..])
        else {
            continue;
        };
        let mut keyframe = false;
        // Sequence extensions precede the picture. Retain low_delay when later
        // edit units omit the sequence header, including all-I MPEG-2 streams.
        for (i, code) in data.windows(4).enumerate() {
            if code[..3] != [0, 0, 1] {
                continue;
            }
            if code[3] == 0xb5 && data.get(i + 4).is_some_and(|b| b >> 4 == 1) {
                let flags = *data
                    .get(i + 9)
                    .ok_or("Invalid MXF MPEG-2 sequence extension")?;
                track.delay = i64::from(flags & 0x80 == 0);
            }
            if code[3] <= 0xaf {
                if code[3] == 0 {
                    keyframe = data.get(i + 5).is_some_and(|b| (b >> 3) & 7 == 1);
                }
                break;
            }
        }
        if packets.len() == packets.capacity() {
            let additional = packets
                .capacity()
                .max(16)
                .min(remaining / size_of::<(usize, Packet)>());
            if additional == 0 {
                return Err("MXF packet index exceeds memory budget");
            }
            packets
                .try_reserve_exact(additional)
                .map_err(|_| "MXF packet index exceeds memory budget")?;
            remaining -= additional * size_of::<(usize, Packet)>();
        }
        let pts = i64::try_from(track.count).map_err(|_| "Invalid MXF timestamp")?;
        packets.push((
            index,
            Packet {
                pts,
                dts: pts - track.delay,
                ticks: 1.,
                size: data.len() as u64,
                pos: offset as u64,
                key: keyframe,
            },
        ));
        track.count += 1;
    }
    if opts.show.contains("frame") || opts.counts.0 {
        return Err("MXF MPEG-2 frame decoding is not supported");
    }
    let select = opts.select;
    let enabled = |index| media_probe::selected(select, "video", index, index);
    let count_packets = opts.counts.1;
    let duration = tracks
        .iter()
        .map(|t| t.count as f64 * f64::from(t.denominator) / f64::from(t.rate))
        .fold(0., f64::max);
    media_probe::report(opts, |section| match section {
        "stream" => Box::new(
            tracks
                .iter()
                .enumerate()
                .filter(move |(i, _)| enabled(*i))
                .map(move |(index, track)| {
                    let mut row = vec![
                        ("index", Number(index as f64, None)),
                        ("codec_name", Str("mpeg2video".into())),
                        ("codec_long_name", Str("MPEG-2 video".into())),
                        ("codec_type", Str("video".into())),
                        ("width", Number(track.width.into(), None)),
                        ("height", Number(track.height.into(), None)),
                        (
                            "r_frame_rate",
                            Str(media_probe::ratio(
                                track.rate.into(),
                                track.denominator.into(),
                                '/',
                            )),
                        ),
                        (
                            "avg_frame_rate",
                            Str(media_probe::ratio(
                                track.rate.into(),
                                track.denominator.into(),
                                '/',
                            )),
                        ),
                        (
                            "time_base",
                            Str(media_probe::ratio(
                                track.denominator.into(),
                                track.rate.into(),
                                '/',
                            )),
                        ),
                        ("start_pts", Number(0., None)),
                        ("start_time", Str("0.000000".into())),
                        ("duration_ts", Number(track.count as f64, None)),
                        (
                            "duration",
                            Str(format!(
                                "{:.6}",
                                track.count as f64 * f64::from(track.denominator)
                                    / f64::from(track.rate)
                            )),
                        ),
                    ];
                    if count_packets {
                        row.push(("nb_read_packets", Str(track.count.to_string())));
                    }
                    row
                }),
        ),
        "packet" => Box::new(packets.iter().filter(|(index, _)| enabled(*index)).map(
            |&(index, packet)| {
                let track = &tracks[index];
                let mut row = Codec::Video {
                    tag: b"mp2v",
                    width: Some(track.width.into()),
                    height: Some(track.height),
                }
                .record(index, track.rate, packet, false);
                // Packet timestamps are edit units; seconds retain the rational rate.
                for (key, value) in &mut row {
                    let ticks = match *key {
                        "pts_time" => packet.pts as f64,
                        "dts_time" => packet.dts as f64,
                        "duration_time" => 1.,
                        _ => continue,
                    };
                    *value = Str(format!(
                        "{:.6}",
                        ticks * f64::from(track.denominator) / f64::from(track.rate)
                    ));
                }
                row
            },
        )),
        "format" => Box::new(std::iter::once(media_probe::format_row(
            filename,
            bytes.len(),
            ("mxf", "MXF (Material eXchange Format)"),
            tracks.len(),
            duration,
            Vec::new(),
        ))),
        _ => Box::new(std::iter::empty()),
    })
}
