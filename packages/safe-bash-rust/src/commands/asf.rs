use super::super::structured::JVal::{Number, Object, Str};
use super::media_probe::{self, Codec, Packet, ProbeOptions, StreamInfo};
use crate::ExecutionBudget;

pub(super) const SIGNATURE: &[u8] =
    b"\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c";
const DATA: &[u8] = b"\x36\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c";
const FILE: &[u8] = b"\xa1\xdc\xab\x8c\x47\xa9\xcf\x11\x8e\xe4\x00\xc0\x0c\x20\x53\x65";
const STREAM: &[u8] = b"\x91\x07\xdc\xb7\xb7\xa9\xcf\x11\x8e\xe6\x00\xc0\x0c\x20\x53\x65";
const VIDEO: &[u8] = b"\xc0\xef\x19\xbc\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b";

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, size: usize) -> Result<&'a [u8], String> {
        if size > self.bytes.len() - self.pos {
            return Err("Invalid ASF data bounds".into());
        }
        let data = &self.bytes[self.pos..self.pos + size];
        self.pos += size;
        Ok(data)
    }

    fn uint(&mut self, size: usize) -> Result<u64, String> {
        let mut value = [0; 8];
        value[..size].copy_from_slice(self.take(size)?);
        Ok(u64::from_le_bytes(value))
    }

    fn field(&mut self, kind: u8, default: usize) -> Result<usize, String> {
        let size = [0, 1, 2, 4][usize::from(kind & 3)];
        if size == 0 {
            Ok(default)
        } else {
            Ok(self.uint(size)? as usize)
        }
    }

    fn object(&mut self) -> Result<(&'a [u8], &'a [u8]), String> {
        let guid = self.take(16)?;
        let size = self
            .uint(8)?
            .checked_sub(24)
            .ok_or("Invalid ASF object size")?;
        let size = usize::try_from(size).map_err(|_| "Invalid ASF object size")?;
        Ok((guid, self.take(size)?))
    }
}

struct Track {
    id: u8,
    width: u32,
    height: u32,
    extra: usize,
    partial: Option<Partial>,
}

struct Sample {
    stream: usize,
    packet: Packet,
}

struct Partial {
    number: usize,
    written: usize,
    sample: Sample,
}

pub(super) struct Document {
    tracks: Vec<Track>,
    packets: Vec<Sample>,
    duration: f64,
}

impl Document {
    pub fn read(bytes: &[u8], budget: &ExecutionBudget) -> Result<Self, String> {
        if bytes.len() > budget.limits.max_input_bytes {
            return Err("input byte limit exceeded".into());
        }
        let mut reader = Reader { bytes, pos: 0 };
        let (guid, header) = reader.object()?;
        if guid != SIGNATURE {
            return Err("Invalid ASF signature".into());
        }
        let mut header = Reader {
            bytes: header,
            pos: 0,
        };
        let count = header.uint(4)?;
        if header.take(2)? != [1, 2] {
            return Err("Invalid ASF header".into());
        }
        let mut doc = Self {
            tracks: Vec::new(),
            packets: Vec::new(),
            duration: 0.,
        };
        let mut remaining = budget.limits.max_memory_bytes;
        let (mut packet_size, mut preroll, mut file_id) = (0, 0i64, None);
        for _ in 0..count {
            budget.tick_loop()?;
            let (guid, data) = header.object()?;
            let mut r = Reader {
                bytes: data,
                pos: 0,
            };
            if guid == FILE {
                if file_id.is_some() {
                    return Err("Duplicate ASF file properties".into());
                }
                file_id = Some(r.take(16)?);
                r.take(24)?; // File size, creation time, transport packet count.
                let play = r.uint(8)?;
                r.take(8)?; // Send duration.
                preroll = i64::try_from(r.uint(8)?).map_err(|_| "Invalid ASF preroll")?;
                doc.duration = (play as f64 / 10000. - preroll as f64).max(0.);
                let flags = r.uint(4)?;
                let minimum = r.uint(4)?;
                packet_size = r.uint(4)? as usize;
                r.take(4)?;
                if flags & 1 != 0 || minimum != packet_size as u64 || packet_size == 0 {
                    return Err("Unsupported ASF packet size or broadcast stream".into());
                }
            } else if guid == STREAM {
                let kind = r.take(16)?;
                r.take(24)?; // Error correction type and time offset.
                let type_size = r.uint(4)? as usize;
                let correction_size = r.uint(4)? as usize;
                let flags = r.uint(2)?;
                let id = (flags & 127) as u8;
                r.take(4)?;
                let data = r.take(type_size)?;
                r.take(correction_size)?;
                if id == 0 || doc.tracks.iter().any(|t| t.id == id) {
                    return Err("Invalid ASF stream id".into());
                }
                if kind != VIDEO || flags & 0x8000 != 0 {
                    return Err("Unsupported ASF stream type or encryption".into());
                }
                let mut video = Reader {
                    bytes: data,
                    pos: 0,
                };
                video.take(9)?;
                let format_size = video.uint(2)? as usize;
                let mut bitmap = Reader {
                    bytes: video.take(format_size)?,
                    pos: 0,
                };
                let size = bitmap.uint(4)? as usize;
                if size < 40 || size > bitmap.bytes.len() {
                    return Err("Invalid ASF bitmap header".into());
                }
                let width = bitmap.uint(4)? as i32;
                let height = bitmap.uint(4)? as i32;
                if width <= 0 || height == 0 || height == i32::MIN {
                    return Err("Invalid ASF video dimensions".into());
                }
                bitmap.take(4)?;
                if bitmap.take(4)? != b"WMV2" {
                    return Err("Unsupported ASF video codec".into());
                }
                if doc.tracks.len() >= 32 {
                    return Err("input stream count exceeds limit".into());
                }
                remaining = remaining
                    .checked_sub(size_of::<Track>())
                    .ok_or("ASF streams exceed memory budget")?;
                doc.tracks
                    .try_reserve_exact(1)
                    .map_err(|_| "ASF streams exceed memory budget")?;
                doc.tracks.push(Track {
                    id,
                    width: width as u32,
                    height: height.unsigned_abs(),
                    extra: format_size - 40,
                    partial: None,
                });
            }
        }
        if header.pos != header.bytes.len() || doc.tracks.is_empty() || file_id.is_none() {
            return Err("Invalid ASF header or missing properties".into());
        }
        let mut found_data = false;
        while reader.pos < bytes.len() {
            budget.tick_loop()?;
            let start = reader.pos;
            let (guid, data) = reader.object()?;
            if guid != DATA {
                continue;
            }
            if found_data {
                return Err("Duplicate ASF data object".into());
            }
            found_data = true;
            let mut data = Reader {
                bytes: data,
                pos: 0,
            };
            if Some(data.take(16)?) != file_id {
                return Err("Invalid ASF data file id".into());
            }
            let count = data.uint(8)?;
            if data.take(2)? != [1, 1] {
                return Err("Invalid ASF data header".into());
            }
            if (data.bytes.len() - data.pos) as u64
                != count
                    .checked_mul(packet_size as u64)
                    .ok_or("Invalid ASF packet count")?
            {
                return Err("Invalid ASF packet count".into());
            }
            for _ in 0..count {
                budget.tick_loop()?;
                let pos = start + 24 + data.pos;
                let mut packet = Reader {
                    bytes: data.take(packet_size)?,
                    pos: 0,
                };
                let mut flags = packet.uint(1)? as u8;
                if flags & 128 != 0 {
                    if flags & 0x70 != 0 {
                        return Err("Unsupported ASF error correction".into());
                    }
                    packet.take(usize::from(flags & 15))?;
                    flags = packet.uint(1)? as u8;
                }
                let properties = packet.uint(1)? as u8;
                if properties >> 6 != 1 || flags & 128 != 0 {
                    return Err("Unsupported ASF packet properties".into());
                }
                let length = packet.field(flags >> 5, packet_size)?;
                packet.field(flags >> 1, 0)?; // Sequence number.
                let padding = packet.field(flags >> 3, 0)?;
                let send_time = packet.uint(4)? as i64;
                packet.take(2)?; // Transport duration is not the media object duration.
                let segments = if flags & 1 != 0 {
                    packet.uint(1)? as u8
                } else {
                    1
                };
                let payload_end = length
                    .checked_sub(padding)
                    .filter(|&n| n >= packet.pos && n <= packet_size)
                    .ok_or("Invalid ASF packet padding")?;
                if length != packet_size || segments & 63 == 0 {
                    return Err("Invalid ASF packet length or payload count".into());
                }
                packet.bytes = &packet.bytes[..payload_end];
                for _ in 0..segments & 63 {
                    budget.tick_loop()?;
                    let stream = packet.uint(1)? as u8;
                    let index = doc
                        .tracks
                        .iter()
                        .position(|t| t.id == stream & 127)
                        .ok_or("Invalid ASF payload stream")?;
                    let number = packet.field(properties >> 4, 0)?;
                    let offset = packet.field(properties >> 2, 0)?;
                    let replicated = packet.field(properties, 0)?;
                    let replica = packet.take(replicated)?;
                    let (size, pts) = if replica.len() >= 8 {
                        (
                            u32::from_le_bytes(replica[..4].try_into().unwrap()) as usize,
                            i64::from(u32::from_le_bytes(replica[4..8].try_into().unwrap()))
                                - preroll,
                        )
                    } else if replica.len() == 1 {
                        (0, offset as i64 - preroll)
                    } else if replica.is_empty() {
                        (0, send_time - preroll)
                    } else {
                        return Err("Invalid ASF replicated data".into());
                    };
                    let length = if flags & 1 != 0 {
                        packet.field(segments >> 6, 0)?
                    } else {
                        payload_end - packet.pos
                    };
                    let payload = packet.take(length)?;
                    let sample = |size, pts| Sample {
                        stream: index,
                        packet: Packet {
                            pts,
                            dts: pts,
                            ticks: 0.,
                            size: size as u64,
                            pos: pos as u64,
                            key: stream & 128 != 0,
                        },
                    };
                    if replicated == 1 {
                        if doc.tracks[index].partial.is_some() {
                            return Err("Invalid ASF fragment sequence".into());
                        }
                        let mut payload = Reader {
                            bytes: payload,
                            pos: 0,
                        };
                        let mut pts = pts;
                        while payload.pos < payload.bytes.len() {
                            budget.tick_loop()?;
                            let size = payload.uint(1)? as usize;
                            payload.take(size)?;
                            doc.push(sample(size, pts), &mut remaining)?;
                            pts += i64::from(replica[0]);
                        }
                    } else if offset == 0 && (size == 0 || size == length) {
                        if doc.tracks[index].partial.is_some() {
                            return Err("Invalid ASF fragment sequence".into());
                        }
                        doc.push(sample(length, pts), &mut remaining)?;
                    } else {
                        let track = &mut doc.tracks[index];
                        if offset == 0 {
                            if track.partial.is_some() || size == 0 || size > bytes.len() {
                                return Err("Invalid ASF media object size".into());
                            }
                            // Probing needs only boundaries; do not allocate or copy media objects.
                            track.partial = Some(Partial {
                                number,
                                written: 0,
                                sample: sample(size, pts),
                            });
                        }
                        let partial = track
                            .partial
                            .as_mut()
                            .ok_or("Invalid ASF fragment sequence")?;
                        if number != partial.number
                            || offset != partial.written
                            || length > (partial.sample.packet.size as usize).saturating_sub(offset)
                            || size != 0 && size as u64 != partial.sample.packet.size
                        {
                            return Err("Invalid ASF fragment sequence".into());
                        }
                        partial.written += length;
                        if partial.written as u64 == partial.sample.packet.size {
                            let sample = track.partial.take().unwrap().sample;
                            doc.push(sample, &mut remaining)?;
                        }
                    }
                }
                if packet.pos != payload_end {
                    return Err("Invalid ASF payload bounds".into());
                }
            }
        }
        if !found_data || doc.tracks.iter().any(|t| t.partial.is_some()) {
            return Err("Truncated ASF data".into());
        }
        Ok(doc)
    }

    fn push(&mut self, sample: Sample, remaining: &mut usize) -> Result<(), String> {
        if self.packets.len() == self.packets.capacity() {
            let count = (*remaining / size_of::<Sample>()).min(self.packets.capacity().max(4));
            if count == 0 {
                return Err("ASF packet index exceeds memory budget".into());
            }
            self.packets
                .try_reserve_exact(count)
                .map_err(|_| "ASF packet index exceeds memory budget")?;
            *remaining -= count * size_of::<Sample>();
        }
        self.packets.push(sample);
        Ok(())
    }

    pub fn report(
        &self,
        filename: &str,
        bytes: usize,
        explicit: bool,
        opts: ProbeOptions<'_>,
    ) -> Result<String, &'static str> {
        if opts.counts.0 || opts.show.contains("frame") || opts.show.contains("packet_frame") {
            return Err("WMV2 frame decoding is not supported");
        }
        let select = opts.select;
        let enabled = move |i| media_probe::selected(select, "video", i, i);
        let counts = (false, opts.counts.1 || opts.show.contains("packet"));
        let optional = !matches!(opts.writer, "json" | "xml");
        let codec = |track: &Track| Codec::Video {
            tag: b"WMV2",
            width: Some(track.width.into()),
            height: Some(track.height),
        };
        media_probe::report(opts, |section| match section {
            "stream" => Box::new(
                self.tracks
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| enabled(*i))
                    .map(|(i, t)| {
                        let mut packets = self.packets.iter().filter(|p| p.stream == i);
                        let first = packets.next();
                        let count = usize::from(first.is_some()) + packets.count();
                        let mut row = StreamInfo {
                            codec: codec(t),
                            scale: 1000,
                            start: first.map_or(0, |p| p.packet.pts),
                            ticks: self.duration,
                            sample_ticks: self.duration,
                            id: t.id.into(),
                            language: "und".into(),
                            profile: None,
                            count,
                            payload_bytes: 0,
                            has_cts: false,
                        }
                        .stream(i, counts);
                        row.retain(|(k, _)| {
                            !matches!(
                                *k,
                                "id" | "bit_rate"
                                    | "nb_frames"
                                    | "tags"
                                    | "color_range"
                                    | "color_space"
                            )
                        });
                        for (key, value) in &mut row {
                            *value = match *key {
                                "codec_name" => Str("wmv2".into()),
                                "codec_long_name" => Str("Windows Media Video 8".into()),
                                "codec_tag" => Str("0x32564d57".into()),
                                "pix_fmt" => Str("yuv420p".into()),
                                "disposition" => Object(media_probe::disposition(false)),
                                _ => continue,
                            };
                        }
                        if t.extra != 0 {
                            row.push(("extradata_size", Number(t.extra as f64, None)));
                        }
                        row
                    }),
            ),
            "packet" => Box::new(self.packets.iter().filter(|p| enabled(p.stream)).map(|p| {
                let packet = &p.packet;
                let mut row = codec(&self.tracks[p.stream]).record(
                    p.stream,
                    1000,
                    Packet {
                        pts: packet.pts,
                        dts: packet.dts,
                        ticks: 0.,
                        size: packet.size,
                        pos: packet.pos,
                        key: packet.key,
                    },
                    false,
                );
                row.retain_mut(|(key, value)| {
                    if matches!(*key, "duration" | "duration_time") {
                        *value = Str("N/A".into());
                        optional
                    } else {
                        true
                    }
                });
                row
            })),
            "format" => {
                let mut row = media_probe::format_row(
                    filename,
                    bytes,
                    ("asf", "ASF (Advanced / Active Streaming Format)"),
                    self.tracks.len(),
                    self.duration / 1000.,
                    vec![],
                );
                if explicit
                    && let Some((_, value)) = row.iter_mut().find(|(k, _)| *k == "probe_score")
                {
                    *value = Number(0., None);
                }
                Box::new(std::iter::once(row))
            }
            _ => Box::new(std::iter::empty()),
        })
    }
}
