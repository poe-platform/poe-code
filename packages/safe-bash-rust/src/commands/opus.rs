use super::{
    InputTime,
    ffmpeg_pcm::Format,
    ffmpeg_wave::{Input, Wave},
    mp4::mux::Remux,
};
use opus_pure::{MAX_PACKET_SAMPLES, OggOpusReader, OggPacket, Trim};

pub(super) fn render(
    bytes: &[u8],
    seek: InputTime,
    opts: &Remux<'_>,
    budget: &crate::ExecutionBudget,
) -> Result<Vec<u8>, String> {
    budget.check_cancelled()?;
    if opts.audio_codec == Some("copy") {
        return Err("Opus stream copy to PCM output is not supported".into());
    }
    if opts.strip_audio
        || super::mp4::mux::select_tracks(opts.maps, 1, |_| 1, |_, _| "audio")?.len() != 1
    {
        return Err(super::ffmpeg_pcm::STREAMS_ERROR.into());
    }
    // The decoder has fixed mono/stereo state and at most 120 ms of packet
    // scratch. Also reserve for Ogg page/packet capacity and decoded comments
    // (including a String for each four-byte empty comment length).
    let scratch = bytes
        .len()
        .checked_mul(16)
        .and_then(|n| n.checked_add(4 * 1024 * 1024))
        .ok_or("Opus decoder exceeds memory budget")?;
    let available = opts
        .limit
        .checked_sub(scratch.saturating_sub(opts.decoder_scratch))
        .ok_or("Opus decoder exceeds memory budget")?;
    let mut reader =
        OggOpusReader::new_strict(bytes).map_err(|e| format!("Invalid Ogg Opus: {e}"))?;
    let channels = usize::from(reader.head().channel_count);
    let mut decoder = reader
        .head()
        .decoder(48000)
        .map_err(|e| format!("Unsupported Opus: {e}"))?;
    let mut trim = Trim::new(reader.head(), 48000, channels).map_err(|e| e.to_string())?;
    let mut block = vec![0.0f32; MAX_PACKET_SAMPLES * channels];
    let mut packet = OggPacket::default();
    let mut pcm = Vec::new();
    let mut position = 0u64;
    let mut page_end = None;
    let mut remaining = reader.get_ref().len();
    loop {
        budget.check_cancelled()?;
        if !reader
            .read_packet_into(&mut packet)
            .map_err(|e| format!("Invalid Ogg Opus: {e}"))?
        {
            break;
        }
        if remaining != reader.get_ref().len() {
            if page_end.is_some_and(|end| end != position) {
                return Err("Discontinuous Opus timestamps are not supported".into());
            }
            remaining = reader.get_ref().len();
        }
        let count = decoder
            .decode(&packet.data, MAX_PACKET_SAMPLES, &mut block)
            .map_err(|e| format!("Invalid Opus packet: {e}"))?;
        position += count as u64;
        page_end = u64::try_from(packet.page_granule).ok();
        if page_end.is_none() || packet.end_of_stream && page_end.is_some_and(|end| end > position)
        {
            return Err("Invalid Opus granule position".into());
        }
        let samples = trim.keep(&packet, &block[..count * channels]);
        if samples.is_empty() {
            continue;
        }
        let size = samples.len() * 4;
        if pcm.len().checked_add(size).is_none_or(|n| n > available) {
            return Err("Opus PCM exceeds memory budget".into());
        }
        pcm.try_reserve_exact(size)
            .map_err(|_| "Opus PCM exceeds memory budget")?;
        for &sample in samples {
            if !sample.is_finite() {
                return Err("Invalid Opus sample".into());
            }
            pcm.extend_from_slice(&sample.to_le_bytes());
        }
    }
    if !reader.get_ref().is_empty() {
        return Err("Chained Ogg Opus streams are not supported".into());
    }
    drop(reader);
    drop(decoder);
    drop(block);
    drop(packet);
    budget.check_cancelled()?;
    // After pre-skip, ordinary Opus has a continuous 48 kHz timeline starting
    // at zero. The PCM path derives timestamps directly from sample offsets.
    let wave = Wave::raw(Format::Float(32, false), &pcm, 48000, channels as u32)?;
    Input::Wave(wave).render(
        seek,
        &Remux {
            limit: opts.limit.saturating_sub(pcm.capacity()),
            hls: None,
            concat: None,
            ..*opts
        },
    )
}
