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

pub(super) fn encode(
    inputs: &[super::MediaInput],
    opts: Remux<'_>,
    budget: &crate::ExecutionBudget,
) -> Result<Vec<u8>, String> {
    budget.check_cancelled()?;
    if !matches!(opts.audio_codec, None | Some("flac")) {
        return Err("FLAC output requires the FLAC encoder".into());
    }
    let limit = opts.limit;
    // Reuse stream selection, filters and PCM admission without changing input decoding.
    let pcm = super::mp4::mux::remux(
        inputs,
        Remux {
            format: "wav",
            audio_codec: Some("pcm_s16le"),
            ..opts
        },
        0,
        &mut Vec::new(),
    )?;
    let wave = Wave::read(&pcm)?;
    if wave.channels != 1 || wave.bits != 16 || wave.tag != 1 {
        return Err("FLAC encoding requires mono PCM16 audio".into());
    }
    if wave.rate == 0 || wave.rate > 655350 {
        return Err("FLAC sample rate is out of range".into());
    }
    let samples = wave.data.len() / 2;
    if samples as u64 >= 1 << 36 {
        return Err("FLAC sample count is out of range".into());
    }
    // Verbatim subframes bound both work and storage, including incompressible PCM.
    // Each 4096-sample frame needs at most 16 bytes of framing.
    let size = samples
        .div_ceil(4096)
        .checked_mul(16)
        .and_then(|n| n.checked_add(wave.data.len()))
        .and_then(|n| n.checked_add(42))
        .filter(|&n| n <= limit.saturating_sub(pcm.capacity()))
        .ok_or("FLAC output exceeds memory budget")?;
    let mut output = Vec::new();
    output
        .try_reserve_exact(size)
        .map_err(|_| "FLAC output exceeds memory budget")?;
    output.extend_from_slice(b"fLaC\x80\0\0\x22");
    output.extend_from_slice(&4096u16.to_be_bytes());
    output.extend_from_slice(&4096u16.to_be_bytes());
    output.extend_from_slice(&[0; 6]); // Unknown minimum/maximum encoded frame size.
    let info = (u64::from(wave.rate) << 44) | (15u64 << 36) | samples as u64;
    output.extend_from_slice(&info.to_be_bytes());
    output.extend_from_slice(&[0; 16]);
    let mut md5 = safe_bash_checksum_engine::Digest::checksum("md5", 128).unwrap();
    for (number, block) in wave.data.chunks(4096 * 2).enumerate() {
        budget.check_cancelled()?;
        let start = output.len();
        // Fixed-block stream; explicit block length; rate and PCM width in STREAMINFO.
        output.extend_from_slice(&[0xff, 0xf8, 0x70, 0x08]);
        if number < 128 {
            output.push(number as u8);
        } else {
            let width = (usize::BITS - number.leading_zeros() - 1).div_ceil(5) as usize;
            output.push((0xffu8 << (8 - width)) | (number >> (6 * (width - 1))) as u8);
            for shift in (0..width - 1).rev() {
                output.push(0x80 | ((number >> (shift * 6)) & 0x3f) as u8);
            }
        }
        output.extend_from_slice(&((block.len() / 2 - 1) as u16).to_be_bytes());
        let mut crc = 0u8;
        for byte in &output[start..] {
            crc ^= byte;
            for _ in 0..8 {
                crc = (crc << 1) ^ if crc & 0x80 != 0 { 0x07 } else { 0 };
            }
        }
        output.push(crc);
        output.push(0x02); // Verbatim mono subframe, no wasted bits.
        for sample in block.as_chunks::<2>().0 {
            output.extend_from_slice(&[sample[1], sample[0]]);
        }
        let mut crc = 0u16;
        for byte in &output[start..] {
            crc ^= u16::from(*byte) << 8;
            for _ in 0..8 {
                crc = (crc << 1) ^ if crc & 0x8000 != 0 { 0x8005 } else { 0 };
            }
        }
        output.extend_from_slice(&crc.to_be_bytes());
        md5.update(block);
    }
    md5.finish(&mut output[26..42]);
    budget.check_cancelled()?;
    if output.len() > budget.remaining_output_bytes() {
        return Err("FLAC output byte limit exceeded".into());
    }
    Ok(output)
}
