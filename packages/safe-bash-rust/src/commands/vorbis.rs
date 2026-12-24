use super::{
    InputTime,
    ffmpeg_pcm::Format,
    ffmpeg_wave::{Frame, Input, Wave},
    mp4::mux::Remux,
};
use lewton::{
    audio::{PreviousWindowRight, get_decoded_sample_count, read_audio_packet_generic},
    header::{read_header_ident, read_header_setup},
};

struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl Bits<'_> {
    fn read(&mut self, width: u32) -> Result<u32, String> {
        if width > 32 || width as usize > self.bytes.len().saturating_mul(8).saturating_sub(self.at)
        {
            return Err("Truncated Vorbis setup".into());
        }
        let mut value = 0;
        for bit in 0..width {
            value |= u32::from(self.bytes[self.at / 8] >> (self.at % 8) & 1) << bit;
            self.at += 1;
        }
        Ok(value)
    }
}

// Lewton expands codebooks before decoding. Admit their Huffman trees and VQ
// vectors before calling it; encoded packet size alone does not bound them.
fn setup_memory(packet: &[u8], mut available: usize) -> Result<usize, String> {
    if packet.get(..7) != Some(b"\x05vorbis") {
        return Err("Invalid Vorbis setup".into());
    }
    let initial = available;
    let mut bits = Bits {
        bytes: packet,
        at: 56,
    };
    for _ in 0..=bits.read(8)? {
        if bits.read(24)? != 0x564342 {
            return Err("Invalid Vorbis codebook".into());
        }
        let dimensions = bits.read(16)?;
        let entries = bits.read(24)?;
        if dimensions == 0 || entries == 0 {
            return Err("Invalid Vorbis codebook dimensions".into());
        }
        let size = (entries as usize)
            .checked_mul(128 + dimensions as usize * 8)
            .and_then(|n| n.checked_add(4096))
            .ok_or("Vorbis codebooks exceed memory budget")?;
        available = available
            .checked_sub(size)
            .ok_or("Vorbis codebooks exceed memory budget")?;
        if bits.read(1)? == 0 {
            let sparse = bits.read(1)? != 0;
            for _ in 0..entries {
                if !sparse || bits.read(1)? != 0 {
                    bits.read(5)?;
                }
            }
        } else {
            let mut length = bits.read(5)? + 1;
            let mut remaining = entries;
            while remaining > 0 {
                if length > 32 {
                    return Err("Invalid Vorbis codeword length".into());
                }
                let count = bits.read(u32::BITS - remaining.leading_zeros())?;
                remaining = remaining
                    .checked_sub(count)
                    .ok_or("Invalid Vorbis codeword count")?;
                length += 1;
            }
        }
        match bits.read(4)? {
            0 => {}
            lookup @ (1 | 2) => {
                bits.read(32)?;
                bits.read(32)?;
                let width = bits.read(4)? + 1;
                bits.read(1)?;
                let count = if lookup == 1 {
                    // Largest integer whose dimensions-th power fits in entries.
                    let (mut low, mut high) = (1u32, entries);
                    while low < high {
                        let mid = low + (high - low).div_ceil(2);
                        if mid.checked_pow(dimensions).is_some_and(|v| v <= entries) {
                            low = mid;
                        } else {
                            high = mid - 1;
                        }
                    }
                    low as usize
                } else {
                    entries as usize * dimensions as usize
                };
                let skip = count
                    .checked_mul(width as usize)
                    .ok_or("Truncated Vorbis lookup")?;
                if skip > packet.len().saturating_mul(8).saturating_sub(bits.at) {
                    return Err("Truncated Vorbis lookup".into());
                }
                bits.at += skip;
            }
            _ => return Err("Invalid Vorbis lookup type".into()),
        }
    }
    Ok(initial - available)
}

pub(super) fn render(
    bytes: &[u8],
    seek: InputTime,
    opts: &Remux<'_>,
    budget: &crate::ExecutionBudget,
) -> Result<Vec<u8>, String> {
    budget.check_cancelled()?;
    if opts.audio_codec == Some("copy") {
        return Err("Vorbis stream copy to PCM output is not supported".into());
    }
    if opts.strip_audio
        || super::mp4::mux::select_tracks(opts.maps, 1, |_| 1, |_, _| "audio")?.len() != 1
            && !opts.maps.is_empty()
    {
        return Err(super::ffmpeg_pcm::STREAMS_ERROR.into());
    }
    // Bound page queues, continued packets, decoder tables and block scratch.
    // Only one logical stream is accepted; reject chaining/multiplexing before
    // the Ogg reader can allocate a queue for each stream serial.
    let scratch = bytes
        .len()
        .checked_mul(3)
        .and_then(|n| n.checked_add(4 * 1024 * 1024))
        .ok_or("Vorbis decoder exceeds memory budget")?;
    let mut available = opts
        .limit
        .checked_sub(scratch.saturating_sub(opts.decoder_scratch))
        .ok_or("Vorbis decoder exceeds memory budget")?;
    let mut at = 0;
    let mut serial = None;
    let mut ended = false;
    while at < bytes.len() {
        budget.check_cancelled()?;
        let header = bytes.get(at..at + 27).ok_or("Truncated Ogg page")?;
        if &header[..5] != b"OggS\0" || ended {
            return Err("Invalid or chained Ogg stream".into());
        }
        let current = u32::from_le_bytes(header[14..18].try_into().unwrap());
        if serial
            .replace(current)
            .is_some_and(|previous| previous != current)
        {
            return Err("Multiplexed Ogg streams are not supported".into());
        }
        let segments = bytes
            .get(at + 27..at + 27 + usize::from(header[26]))
            .ok_or("Truncated Ogg lacing")?;
        at += 27 + segments.len() + segments.iter().map(|&n| usize::from(n)).sum::<usize>();
        if at > bytes.len() {
            return Err("Truncated Ogg payload".into());
        }
        ended = header[5] & 4 != 0;
    }
    if !ended {
        return Err("Truncated Ogg stream".into());
    }
    let mut packets = ogg::reading::PacketReader::new(std::io::Cursor::new(bytes));
    let mut next = || {
        packets
            .read_packet()
            .map_err(|e| format!("Invalid Ogg stream: {e}"))?
            .ok_or_else(|| "Truncated Vorbis headers".to_string())
    };
    let ident = read_header_ident(&next()?.data)
        .map_err(|e| format!("Invalid Vorbis identification: {e}"))?;
    if ident.audio_channels > 2 {
        return Err("Vorbis decoding supports mono and stereo audio".into());
    }
    // Comments do not affect PCM. Do not allocate from their untrusted counts.
    if next()?.data.get(..7) != Some(b"\x03vorbis") {
        return Err("Invalid Vorbis comments".into());
    }
    let setup_packet = next()?;
    available -= setup_memory(&setup_packet.data, available)?;
    let setup = read_header_setup(
        &setup_packet.data,
        ident.audio_channels,
        (ident.blocksize_0, ident.blocksize_1),
    )
    .map_err(|e| format!("Invalid Vorbis setup: {e}"))?;
    drop(setup_packet);
    let mut previous = PreviousWindowRight::new();
    let mut pcm = Vec::new();
    let mut frames = Vec::new();
    let mut position = 0u64;
    let mut timestamped = false;
    let stride = usize::from(ident.audio_channels) * 4;
    while let Some(packet) = packets
        .read_packet()
        .map_err(|e| format!("Invalid Ogg packet: {e}"))?
    {
        budget.check_cancelled()?;
        let first = previous.is_empty();
        let decoded: Vec<Vec<f32>> =
            read_audio_packet_generic(&ident, &setup, &packet.data, &mut previous)
                .map_err(|e| format!("Invalid Vorbis audio: {e}"))?;
        if first {
            // FFmpeg timestamps the priming packet even though it emits no PCM.
            // A long block's window count is always greater than a short
            // block's, including transitions between the two block sizes.
            let count = get_decoded_sample_count(&ident, &setup, &packet.data)
                .map_err(|e| format!("Invalid Vorbis window: {e}"))?;
            let block = if count == 1 << (ident.blocksize_0 - 1) {
                ident.blocksize_0
            } else {
                ident.blocksize_1
            };
            position = 1 << (block - 1);
            if packet.last_in_page() && !packet.last_in_stream() && packet.absgp_page() != u64::MAX
            {
                position = packet.absgp_page();
                timestamped = true;
            }
            continue;
        }
        let mut count = decoded[0].len();
        if packet.last_in_stream() {
            if packet.absgp_page() < position
                || packet.absgp_page() > position.saturating_add(count as u64)
            {
                return Err("Invalid final Vorbis timestamp".into());
            }
            count = count.min(packet.absgp_page().saturating_sub(position) as usize);
        }
        let size = count
            .checked_mul(stride)
            .ok_or("Vorbis PCM exceeds memory budget")?;
        if pcm
            .len()
            .checked_add(size)
            .and_then(|n| n.checked_add((frames.len() + 1) * size_of::<Frame>()))
            .is_none_or(|n| n > available)
        {
            return Err("Vorbis PCM exceeds memory budget".into());
        }
        pcm.try_reserve_exact(size)
            .map_err(|_| "Vorbis PCM exceeds memory budget")?;
        frames
            .try_reserve_exact(1)
            .map_err(|_| "Vorbis timeline exceeds memory budget")?;
        frames.push(Frame {
            start: pcm.len() / stride,
            len: count,
            pts: i128::from(position),
        });
        for i in 0..count {
            for channel in &decoded {
                let sample = channel[i];
                if !sample.is_finite() {
                    return Err("Invalid Vorbis sample".into());
                }
                pcm.extend_from_slice(&sample.to_le_bytes());
            }
        }
        position += count as u64;
        if packet.last_in_page()
            && !packet.last_in_stream()
            && packet.absgp_page() != u64::MAX
            && packet.absgp_page() != position
        {
            if timestamped {
                return Err("Discontinuous Vorbis timestamps are not supported".into());
            }
            let offset = i128::from(packet.absgp_page()) - i128::from(position);
            for frame in &mut frames {
                frame.pts += offset;
            }
            position = packet.absgp_page();
        }
        if packet.last_in_page() && !packet.last_in_stream() && packet.absgp_page() != u64::MAX {
            timestamped = true;
        }
    }
    drop(setup);
    drop(previous);
    drop(packets);
    let rate = ident.audio_sample_rate;
    let channels = u32::from(ident.audio_channels);
    drop(ident);
    let wave = Wave {
        frames: &frames,
        ..Wave::raw(Format::Float(32, false), &pcm, rate, channels)?
    };
    budget.check_cancelled()?;
    let origin = frames
        .first()
        .map_or(0., |frame| frame.pts as f64 / f64::from(rate));
    let seek = InputTime {
        start: seek.start.map(|start| (start - origin).max(0.)),
        to: seek.to.map(|end| (end - origin).max(0.)),
        ..seek
    };
    Input::Wave(wave).render(
        seek,
        &Remux {
            limit: opts
                .limit
                .saturating_sub(pcm.capacity() + frames.capacity() * size_of::<Frame>()),
            hls: None,
            concat: None,
            ..*opts
        },
    )
}
