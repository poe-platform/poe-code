use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pcm_recording(channels: u16, frames: usize) -> (Shell, Arc<MemoryVfs>, Vec<u8>) {
    // PCM16 at 8 kHz, including both extremes and zero.
    let pcm: Vec<u8> = [-32768i16, -12000, -1, 0, 1, 4000, 12000, 32767]
        .into_iter()
        .cycle()
        .take(frames * channels as usize)
        .flat_map(i16::to_le_bytes)
        .collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&(8000u32 * u32::from(channels) * 2).to_le_bytes());
    wav.extend_from_slice(&(channels * 2).to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(&pcm);
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.wav",
        &wav,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    (shell, fs, pcm)
}

#[test]
fn flac_output_roundtrips_pcm_with_independent_decoder() {
    for (options, destination) in [
        ("", "out.flac"),
        ("-c:a flac", "out.flac"),
        ("-c:a flac -f flac", "out.flac"),
        ("-f flac", "out.wav"),
        ("-f flac", "-"),
    ] {
        let (mut shell, fs, expected) = pcm_recording(1, 800);
        if destination != "-" {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{destination}").as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
        }
        let command = format!("ffmpeg -v error -y -i input.wav {options} {destination}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let bytes = if destination == "-" {
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout)
        } else {
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/{destination}").as_bytes(),
                &Default::default(),
            ))
            .unwrap()
        };
        let mut decoder = claxon::FlacReader::new(bytes.as_slice()).unwrap();
        let info = decoder.streaminfo();
        assert_eq!(info.sample_rate, 8000);
        assert_eq!(info.channels, 1);
        assert_eq!(info.bits_per_sample, 16);
        assert_eq!(info.samples, Some((expected.len() / 2) as u64));
        assert_eq!(info.md5sum, safe_bash_checksum_engine::md5_bytes(&expected));
        let decoded: Vec<u8> = decoder
            .samples()
            .map(|s| s.unwrap() as i16)
            .flat_map(i16::to_le_bytes)
            .collect();
        assert_eq!(decoded, expected, "{command}");
    }
}

#[test]
fn pcm_wav_output_still_decodes_to_the_recorded_samples() {
    for channels in [1, 2] {
        for options in ["", "-c:a pcm_s16le", "-c:a pcm_s16le -f wav"] {
            for existing in [false, true] {
                let (mut shell, fs, expected) = pcm_recording(channels, 32);
                // An explicit WAV muxer takes precedence over a FLAC extension.
                let destination = if options.ends_with("-f wav") {
                    "out.flac"
                } else {
                    "out.wav"
                };
                let path = format!("/{destination}");
                if existing {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path.as_bytes(),
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                if destination != "-" {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        format!("/{destination}").as_bytes(),
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let command = format!("ffmpeg -v error -y -i input.wav {options} {destination}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.used_typescript_bridge);
                let decoded = shell
                    .exec(&format!(
                        "ffmpeg -v error -i {destination} -c:a pcm_s16le -f s16le decoded.pcm"
                    ))
                    .unwrap();
                assert_eq!(decoded.exit_code, 0, "{command}: {decoded:?}");
                assert!(!decoded.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/decoded.pcm",
                        &Default::default(),
                    ))
                    .unwrap(),
                    expected,
                    "{command}"
                );
            }
        }
    }
}

#[test]
fn flac_blocks_preserve_every_sample_at_frame_boundaries() {
    for frames in [1, 4096, 4097, 4096 * 129 + 17] {
        let (mut shell, fs, expected) = pcm_recording(1, frames);
        let result = shell.exec("ffmpeg -v error -i input.wav out.flac").unwrap();
        assert_eq!(result.exit_code, 0, "{frames}: {result:?}");
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.flac",
            &Default::default(),
        ))
        .unwrap();
        let mut decoder = claxon::FlacReader::new(bytes.as_slice()).unwrap();
        assert_eq!(decoder.streaminfo().samples, Some(frames as u64));
        let decoded: Vec<u8> = decoder
            .samples()
            .map(|s| s.unwrap() as i16)
            .flat_map(i16::to_le_bytes)
            .collect();
        assert_eq!(decoded, expected, "{frames}");
    }
}

#[test]
fn flac_admission_failures_preserve_destination() {
    use safe_bash_rust::ShellLimits;
    for (channels, options, limits) in [
        (2, "", ShellLimits::default()),
        (1, "-c:a copy", ShellLimits::default()),
        (1, "-c:a pcm_s16le", ShellLimits::default()),
        (
            1,
            "",
            ShellLimits {
                max_input_bytes: 1000,
                ..Default::default()
            },
        ),
        (
            1,
            "",
            ShellLimits {
                max_memory_bytes: 4000,
                ..Default::default()
            },
        ),
        (
            1,
            "",
            ShellLimits {
                max_output_bytes: 1000,
                ..Default::default()
            },
        ),
    ] {
        for existing in [false, true] {
            let (mut shell, fs, _) = pcm_recording(channels, 800);
            if existing {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.flac",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
            }
            shell.set_limits(limits.clone());
            let result = shell
                .exec(&format!(
                    "ffmpeg -v error -y -i input.wav {options} out.flac"
                ))
                .unwrap();
            assert_ne!(
                result.exit_code, 0,
                "{channels} {options} {limits:?}: {result:?}"
            );
            assert!(result.stdout.is_empty());
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/out.flac",
                &Default::default(),
            ));
            if existing {
                assert_eq!(output.unwrap(), b"KEEP");
            } else {
                assert!(output.is_err());
            }
        }
    }
}

#[test]
fn flac_cancellation_preserves_destination() {
    use safe_bash_rust::{CancellationToken, ExecOptions};
    let (mut shell, fs, _) = pcm_recording(1, 800);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.flac",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "ffmpeg -y -i input.wav out.flac",
                ExecOptions::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    let result = shell.exec_with_options(
        "ffmpeg -y -i input.wav out.flac",
        ExecOptions {
            timeout_ms: Some(0),
            ..Default::default()
        },
    );
    assert!(result.is_err() || result.unwrap().exit_code != 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.flac",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
}

#[test]
fn flac_input_still_decodes_recorded_samples() {
    let (mut shell, fs, _) = pcm_recording(1, 32);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/recording.flac",
        include_bytes!("../fixtures/unsupported-recording.flac"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("ffmpeg -v error -i recording.flac -f s16le decoded.pcm")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let expected: Vec<u8> = std::iter::repeat_n(1000i16, 4000)
        .chain(std::iter::repeat_n(-2000i16, 4000))
        .flat_map(i16::to_le_bytes)
        .collect();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/decoded.pcm",
            &Default::default()
        ))
        .unwrap(),
        expected
    );
}

#[test]
fn flac_muxer_is_listed_for_ffmpeg_and_ffprobe() {
    let (mut shell, _, _) = pcm_recording(1, 32);
    for tool in ["ffmpeg", "ffprobe"] {
        for flag in ["-formats", "-muxers"] {
            let result = shell.exec(&format!("{tool} {flag}")).unwrap();
            assert_eq!(result.exit_code, 0);
            assert!(
                result
                    .stdout
                    .lines()
                    .any(|line| line.split_whitespace().take(2).eq(["DE", "flac"]))
            );
        }
    }
}
