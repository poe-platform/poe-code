use super::{
    InputTime, MediaInput,
    ffmpeg_pcm::Format,
    ffmpeg_wave::{Input, Wave},
    mp4::mux::{self, Remux},
};

pub(super) struct Graph<'a> {
    inputs: Vec<String>,
    output: Option<&'a str>,
    merge: bool,
    normalize: bool,
    duration: &'a str,
    dropout_transition: f32,
    weights: Vec<f32>,
}

impl<'a> Graph<'a> {
    pub fn parse(graph: &'a str) -> Result<Option<Self>, String> {
        if !graph.split([',', ';']).any(|mut node| {
            node = node.trim();
            while let Some(label) = node.strip_prefix('[') {
                let Some((_, tail)) = label.split_once(']') else {
                    return false;
                };
                node = tail.trim_start();
            }
            matches!(
                node.split(['=', '[']).next().unwrap_or("").trim(),
                "amerge" | "amix"
            )
        }) {
            return Ok(None);
        }
        let invalid = "Unsupported audio filter graph: expected one amerge or amix filter";
        let mut rest = graph.trim();
        let mut inputs = Vec::new();
        while let Some(label) = rest.strip_prefix('[') {
            let (label, tail) = label.split_once(']').ok_or(invalid)?;
            let (index, stream) = label.split_once(':').unwrap_or((label, "a"));
            index.parse::<usize>().map_err(|_| invalid)?;
            if !matches!(stream, "a" | "a:0" | "0") {
                return Err(invalid.into());
            }
            inputs.push(format!("{index}:{stream}"));
            if inputs.len() > 64 {
                return Err("Audio graph input limit exceeded".into());
            }
            rest = tail.trim_start();
        }
        let (filter, output) = if let Some((filter, label)) = rest.split_once('[') {
            let label = label.strip_suffix(']').ok_or(invalid)?;
            if label.is_empty() || label.contains(['[', ']', ';', ',']) {
                return Err(invalid.into());
            }
            (filter.trim(), Some(&rest[filter.len()..]))
        } else {
            (rest, None)
        };
        let (name, args) = filter.split_once('=').unwrap_or((filter, ""));
        let merge = match name.trim() {
            "amerge" => true,
            "amix" => false,
            _ => return Err(invalid.into()),
        };
        let (mut count, mut normalize, mut duration) = (2usize, true, "longest");
        let mut dropout_transition = 2.0f32;
        let mut weight_list = "1";
        for (i, option) in args.split(':').filter(|s| !s.is_empty()).enumerate() {
            let (key, value) = option.split_once('=').unwrap_or((
                match i {
                    0 => "inputs",
                    1 if !merge => "duration",
                    _ => "",
                },
                option,
            ));
            match key.trim() {
                "inputs" => count = input_count(value).ok_or("Invalid audio graph input count")?,
                "normalize" if !merge => {
                    normalize = match value.trim() {
                        "0" | "false" | "off" => false,
                        "1" | "true" | "on" => true,
                        _ => return Err("Invalid amix normalization".into()),
                    }
                }
                "dropout_transition" if !merge => {
                    let (numerator, denominator) = value.split_once('/').unwrap_or((value, "1"));
                    dropout_transition = numerator
                        .trim()
                        .parse::<f32>()
                        .ok()
                        .zip(denominator.trim().parse::<f32>().ok())
                        .filter(|(n, d)| n.is_finite() && d.is_finite())
                        .map(|(n, d)| n / d)
                        .filter(|n| n.is_finite() && *n >= 0. && *n <= i32::MAX as f32)
                        .ok_or("Invalid amix dropout transition")?;
                }
                "weights" if !merge => weight_list = value,
                "duration" if !merge => {
                    duration = match value {
                        "longest" | "0" => "longest",
                        "shortest" | "1" => "shortest",
                        "first" | "2" => "first",
                        _ => return Err(format!("Unsupported audio graph option '{option}'")),
                    }
                }
                _ => return Err(format!("Unsupported audio graph option '{option}'")),
            }
        }
        if inputs.is_empty() {
            inputs = (0..count).map(|i| format!("{i}:a")).collect();
        }
        if inputs.len() != count {
            return Err("Audio graph input count does not match its labels".into());
        }
        // Ignore surplus weights and repeat the last one for omitted inputs.
        // Parse only after the final input count is known to bound all weight state.
        let mut weights = Vec::with_capacity(count);
        for value in weight_list.split_whitespace().take(count) {
            weights.push(
                value
                    .parse::<f32>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .ok_or("Invalid amix weight")?,
            );
        }
        weights.resize(count, weights.last().copied().unwrap_or(1.0));
        Ok(Some(Self {
            inputs,
            output,
            merge,
            normalize,
            duration,
            dropout_transition,
            weights,
        }))
    }

    pub fn render(
        &self,
        sources: &[MediaInput],
        opts: Remux<'_>,
        resources: &mut Vec<(String, Vec<u8>)>,
    ) -> Result<Vec<u8>, String> {
        if self.output.is_some_and(|label| opts.maps != [label])
            || self.output.is_none() && !opts.maps.is_empty()
        {
            return Err("Audio graph output must be mapped exactly once".into());
        }
        if opts.audio_codec == Some("copy") {
            return Err(mux::AUDIO_COPY_FILTER_ERROR.into());
        }
        if !opts.audio_filters.is_empty() {
            return Err("Simple and complex audio filters cannot be used together".into());
        }
        let mut decoded = Vec::new();
        let encoding = Format::Float(if self.merge { 64 } else { 32 }, false);
        let codec = if self.merge { "pcm_f64le" } else { "pcm_f32le" };
        let width = usize::from(encoding.bits() / 8);
        let (mut rate, mut channels) = (None, None);
        let weight_memory = self.weights.capacity() * size_of::<f32>()
            + self.weights.len() * size_of::<(f32, f32)>();
        let mut remaining = opts
            .limit
            .checked_sub(weight_memory)
            .ok_or("Audio graph memory limit exceeded")?;
        for selector in &self.inputs {
            let pcm = mux::remux(
                sources,
                Remux {
                    maps: &[selector],
                    format: "wav",
                    audio_codec: Some(codec),
                    rate,
                    channels: None,
                    start: None,
                    end: None,
                    audio_filters: &[],
                    video_filters: &[],
                    strip_audio: false,
                    strip_video: true,
                    strip_subtitles: true,
                    composition: None,
                    concat: None,
                    hls: None,
                    shortest: false,
                    metadata: &[],
                    chapter_input: None,
                    strip_metadata: true,
                    limit: remaining,
                    ..opts
                },
                0,
                &mut Vec::new(),
            )?;
            let wave = Wave::read(&pcm)?;
            // Multichannel amerge needs channel-layout negotiation and reordering.
            if self.merge && wave.channels != 1 {
                return Err("amerge currently requires mono inputs".into());
            }
            if !self.merge && channels.is_some_and(|count| count != wave.channels) {
                return Err("amix currently requires matching input channel counts".into());
            }
            rate = Some(wave.rate);
            channels = Some(wave.channels);
            remaining = remaining
                .checked_sub(pcm.capacity())
                .ok_or("Audio graph memory limit exceeded")?;
            decoded.push(pcm);
        }
        let waves: Vec<_> = decoded
            .iter()
            .map(|pcm| Wave::read(pcm))
            .collect::<Result<_, _>>()?;
        let first = waves.first().ok_or("Audio graph has no inputs")?;
        let frames = |w: &Wave<'_>| w.data.len() / w.stride();
        let shortest = waves.iter().map(frames).min().unwrap_or(0);
        let longest = waves.iter().map(frames).max().unwrap_or(0);
        let length = if self.merge || self.duration == "shortest" {
            shortest
        } else if self.duration == "first" {
            frames(first)
        } else {
            longest
        };
        let channels = if self.merge {
            waves.len()
        } else {
            first.channels
        };
        let size = length
            .checked_mul(channels)
            .and_then(|n| n.checked_mul(width))
            .filter(|&n| n <= remaining)
            .ok_or("Audio graph memory limit exceeded")?;
        let mut data = vec![0u8; size];
        let total_weight: f32 = self.weights.iter().map(|weight| weight.abs()).sum();
        let mut scales: Vec<_> = self
            .weights
            .iter()
            .map(|weight| (total_weight / weight.abs(), 0.0f32))
            .collect();
        let mut block_end = 0;
        for frame in 0..length {
            if frame == block_end {
                // Preserve the leading active input's packet boundaries, including
                // partial packets at another input's EOF. Apply the gain once per block.
                let leading = waves.iter().find(|w| frame < frames(w)).unwrap();
                let packet = leading.packet_frames();
                block_end = ((frame / packet + 1) * packet).min(length);
                for wave in &waves {
                    if frames(wave) > frame {
                        block_end = block_end.min(frames(wave));
                    }
                }
                let active_weight: f32 = waves
                    .iter()
                    .zip(&self.weights)
                    .filter(|(wave, _)| frame < frames(wave))
                    .map(|(_, weight)| weight.abs())
                    .sum();
                for ((wave, weight), (normalization, gain)) in
                    waves.iter().zip(&self.weights).zip(&mut scales)
                {
                    if frame >= frames(wave) {
                        continue;
                    }
                    let target = active_weight / weight.abs();
                    if *normalization > target {
                        *normalization = (*normalization
                            - (total_weight / weight.abs()) / waves.len() as f32
                                * (block_end - frame) as f32
                                / (self.dropout_transition * first.rate as f32))
                            .max(target);
                    }
                    *gain = if self.normalize {
                        weight.signum() / *normalization
                    } else {
                        weight.abs()
                    };
                }
            }
            for channel in 0..channels {
                let sample = if self.merge {
                    let wave = &waves[channel];
                    wave.format().sample(&wave.data[frame * wave.stride()..])
                } else {
                    let sum: f32 = waves
                        .iter()
                        .zip(&scales)
                        .filter(|(wave, _)| frame < frames(wave))
                        .map(|(wave, (_, gain))| wave.sample(frame, channel) * gain)
                        .sum();
                    f64::from(sum)
                };
                let offset = (frame * channels + channel) * width;
                encoding.write_float(sample, &mut data[offset..offset + width]);
            }
        }
        let wave = Wave::raw(encoding, &data, first.rate, channels as u32)?;
        let pcm = Input::Wave(wave).render(
            InputTime::default(),
            &Remux {
                maps: &[],
                format: "wav",
                audio_codec: Some(codec),
                rate: None,
                channels: None,
                start: None,
                end: None,
                strip_audio: false,
                metadata: &[],
                concat: None,
                hls: None,
                limit: remaining.saturating_sub(data.capacity()),
                ..opts
            },
        )?;
        drop(waves);
        drop(decoded);
        drop(data);
        let limit = opts
            .limit
            .saturating_sub(pcm.capacity())
            .saturating_sub(weight_memory);
        mux::remux(
            &[MediaInput::Bytes("wav", pcm)],
            Remux {
                maps: &[],
                input_times: &[InputTime::default()],
                input_paths: &[],
                audio_inputs: &[],
                chapter_input: None,
                limit,
                ..opts
            },
            0,
            resources,
        )
    }
}

fn input_count(value: &str) -> Option<usize> {
    // Bound both parsing work and stack use before allocating graph inputs.
    if value.len() > 1024 {
        return None;
    }
    fn expression(rest: &mut &str, minimum: u8, depth: u8) -> Option<f64> {
        if depth > 32 {
            return None;
        }
        *rest = rest.trim_start();
        let mut value = match rest.as_bytes().first()? {
            b'+' | b'-' => {
                let negative = rest.starts_with('-');
                *rest = &rest[1..];
                let value = expression(rest, 3, depth + 1)?;
                if negative { -value } else { value }
            }
            b'(' => {
                *rest = &rest[1..];
                let value = expression(rest, 0, depth + 1)?;
                *rest = rest.trim_start().strip_prefix(')')?;
                value
            }
            _ => {
                let bytes = rest.as_bytes();
                let mut end = 0;
                while bytes
                    .get(end)
                    .is_some_and(|b| b.is_ascii_digit() || *b == b'.')
                {
                    end += 1;
                }
                if bytes.get(end).is_some_and(|b| matches!(b, b'e' | b'E')) {
                    end += 1;
                    if bytes.get(end).is_some_and(|b| matches!(b, b'+' | b'-')) {
                        end += 1;
                    }
                    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
                        end += 1;
                    }
                }
                let value = rest[..end].parse::<f64>().ok()?;
                *rest = &rest[end..];
                value
            }
        };
        loop {
            *rest = rest.trim_start();
            let (operator, precedence) = match rest.as_bytes().first() {
                Some(b'+') => (b'+', 1),
                Some(b'-') => (b'-', 1),
                Some(b'*') => (b'*', 2),
                Some(b'/') => (b'/', 2),
                _ => break,
            };
            if precedence < minimum {
                break;
            }
            *rest = &rest[1..];
            let right = expression(rest, precedence + 1, depth + 1)?;
            value = match operator {
                b'+' => value + right,
                b'-' => value - right,
                b'*' => value * right,
                _ => value / right,
            };
        }
        value.is_finite().then_some(value)
    }
    let mut rest = value;
    let count = expression(&mut rest, 0, 0)?;
    (rest.is_empty() && (1.0..=64.0).contains(&count)).then(|| count.round_ties_even() as usize)
}
