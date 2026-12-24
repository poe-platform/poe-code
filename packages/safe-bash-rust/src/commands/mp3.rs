use super::{
    InputTime,
    ffmpeg_pcm::Format,
    ffmpeg_wave::{Input, Wave},
    mp4::mux::Remux,
};
use std::io::{Cursor, ErrorKind};
use symphonia_bundle_mp3::{MpaDecoder, MpaReader};
use symphonia_core::{
    audio::{AudioBufferRef, Signal},
    codecs::{CODEC_TYPE_MP3, Decoder},
    errors::Error,
    formats::{FormatReader, util::trim_packet},
    io::{MediaSourceStream, ReadOnlySource},
};

pub(super) fn decode(mut bytes: &[u8], opts: Remux<'_>) -> Result<Vec<u8>, String> {
    // Skip ID3 as a bounded slice, without allocating/parsing embedded artwork.
    while bytes.starts_with(b"ID3") {
        let header = bytes.get(..10).ok_or("Truncated MP3 ID3 header")?;
        if header[6..10].iter().any(|b| b & 128 != 0) {
            return Err("Invalid MP3 ID3 size".into());
        }
        let size = header[6..10]
            .iter()
            .fold(0usize, |n, b| n << 7 | usize::from(*b));
        let footer = if header[3] == 4 && header[5] & 16 != 0 {
            10
        } else {
            0
        };
        bytes = bytes
            .get(10 + size + footer..)
            .ok_or("Truncated MP3 ID3 data")?;
    }
    if bytes.len() >= 128 && bytes[bytes.len() - 128..].starts_with(b"TAG") {
        bytes = &bytes[..bytes.len() - 128];
    }
    // The reader has a 64 KiB ring; layer III has two 1152-sample channels,
    // fixed synthesis/overlap buffers, a 2 KiB reservoir and bounded codebooks.
    // Reserve 512 KiB for those buffers, packet copies and decoder scratch,
    // plus the owned input required by MediaSourceStream, before construction.
    let available = opts
        .limit
        .checked_sub((512 * 1024usize).saturating_sub(opts.decoder_scratch))
        .and_then(|n| n.checked_sub(bytes.len()))
        .ok_or("MP3 decoder exceeds memory budget")?;
    let source = MediaSourceStream::new(
        Box::new(ReadOnlySource::new(Cursor::new(bytes.to_vec()))),
        Default::default(),
    );
    // Read declared duration before trimming: malformed Xing delay/padding must
    // be checked, and EOF must not silently hide a truncated declared stream.
    let mut reader = MpaReader::try_new(source, &Default::default())
        .map_err(|e| format!("Invalid MP3 stream: {e}"))?;
    let params = &reader.tracks()[0].codec_params;
    if params.codec != CODEC_TYPE_MP3 {
        return Err("MP3 decoding requires MPEG audio layer III".into());
    }
    let rate = params.sample_rate.ok_or("Missing MP3 sample rate")?;
    let channels = params.channels.ok_or("Missing MP3 channels")?.count();
    let delay = params.delay.unwrap_or(0);
    let padding = params.padding.unwrap_or(0);
    let total = params.n_frames;
    let samples = total
        .map(|n| {
            n.checked_sub(u64::from(delay) + u64::from(padding))
                .ok_or("Invalid MP3 delay or padding")
        })
        .transpose()?;
    let mut decoder = MpaDecoder::try_new(params, &Default::default())
        .map_err(|e| format!("Invalid MP3 decoder: {e}"))?;
    let mut pcm = Vec::new();
    let mut decoded = 0u64;
    loop {
        let mut packet = match reader.next_packet() {
            Ok(packet) => packet,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(format!("Invalid MP3 packet: {e}")),
        };
        decoded = decoded
            .checked_add(packet.dur)
            .ok_or("MP3 sample count overflow")?;
        trim_packet(&mut packet, delay, samples);
        let AudioBufferRef::F32(frame) = decoder
            .decode(&packet)
            .map_err(|e| format!("Invalid MP3 frame: {e}"))?
        else {
            return Err("MP3 decoder did not produce floating-point samples".into());
        };
        let size = frame.frames() * channels * 4;
        if size > available.saturating_sub(pcm.len()) {
            return Err("MP3 PCM exceeds memory budget".into());
        }
        pcm.try_reserve_exact(size)
            .map_err(|_| "MP3 PCM exceeds memory budget")?;
        for sample in 0..frame.frames() {
            for channel in 0..channels {
                pcm.extend_from_slice(&frame.chan(channel)[sample].to_le_bytes());
            }
        }
    }
    if decoded == 0 || total.is_some_and(|n| n != decoded) {
        return Err("Truncated MP3 samples".into());
    }
    drop(decoder);
    drop(reader);
    Input::Wave(Wave::raw(
        Format::Float(32, false),
        &pcm,
        rate,
        channels as u32,
    )?)
    .render(
        InputTime::default(),
        &Remux {
            format: "wav",
            audio_codec: Some("pcm_f32le"),
            limit: opts.limit.saturating_sub(pcm.capacity()),
            ..opts
        },
    )
}
