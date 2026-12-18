use super::{
    InputTime,
    ffmpeg_pcm::Format,
    ffmpeg_wave::{Input, Wave},
    mp4::mux::Remux,
};

pub(super) fn decode(bytes: &[u8], opts: Remux<'_>) -> Result<Vec<u8>, String> {
    let limit = opts.limit;
    // A FLAC frame has at most 65535 samples in each of eight channels.
    // Reserve both the old and replacement buffer before reading frame headers.
    let available = limit
        .checked_sub(2 * 65535 * 8 * 4 + 8192)
        .ok_or("FLAC decoder exceeds memory budget")?;
    if bytes.get(..8) != Some(b"fLaC\0\0\0\x22") && bytes.get(..8) != Some(b"fLaC\x80\0\0\x22") {
        return Err("Invalid FLAC stream information".into());
    }
    let claxon::metadata::MetadataBlock::StreamInfo(info) = claxon::metadata::read_metadata_block(
        &mut claxon::input::BufferedReader::new(
            bytes
                .get(8..42)
                .ok_or("Truncated FLAC stream information")?,
        ),
        0,
        34,
    )
    .map_err(|e| format!("Invalid FLAC stream: {e}"))?
    else {
        return Err("Invalid FLAC stream information".into());
    };
    let mut at = 4usize;
    loop {
        let header = bytes.get(at..at + 4).ok_or("Truncated FLAC metadata")?;
        let size =
            usize::from(header[1]) << 16 | usize::from(header[2]) << 8 | usize::from(header[3]);
        at = at
            .checked_add(4 + size)
            .filter(|&n| n <= bytes.len())
            .ok_or("Truncated FLAC metadata")?;
        if header[0] & 128 != 0 {
            break;
        }
    }
    let mut frames =
        claxon::frame::FrameReader::new(claxon::input::BufferedReader::new(&bytes[at..]));
    let mut buffer = Vec::new();
    let mut pcm = Vec::new();
    let mut count = 0u64;
    while let Some(block) = frames
        .read_next_or_eof(buffer)
        .map_err(|e| format!("Invalid FLAC frame: {e}"))?
    {
        if block.channels() != info.channels {
            return Err("Changing FLAC channel configuration".into());
        }
        let size = block.len() as usize * 4;
        if size > available.saturating_sub(pcm.len()) {
            return Err("FLAC PCM exceeds memory budget".into());
        }
        pcm.try_reserve_exact(size)
            .map_err(|_| "FLAC PCM exceeds memory budget")?;
        for frame in 0..block.duration() {
            for channel in 0..info.channels {
                pcm.extend_from_slice(
                    &(block.sample(channel, frame) << (32 - info.bits_per_sample)).to_le_bytes(),
                );
            }
        }
        count += u64::from(block.duration());
        buffer = block.into_buffer();
    }
    if info.samples.is_some_and(|n| n != count) {
        return Err("Truncated FLAC samples".into());
    }
    let wave = Wave::raw(
        Format::Signed(32, false),
        &pcm,
        info.sample_rate,
        info.channels,
    )?;
    Input::Wave(wave).render(
        InputTime::default(),
        &Remux {
            format: "wav",
            audio_codec: Some("pcm_s32le"),
            limit: limit.saturating_sub(pcm.capacity()),
            ..opts
        },
    )
}
