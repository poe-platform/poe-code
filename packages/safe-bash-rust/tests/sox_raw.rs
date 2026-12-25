use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

fn wave(bits: u16, channels: u16, floating: bool, data: &[u8]) -> Vec<u8> {
    let align = channels * bits / 8;
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\0\0\0");
    wav.extend_from_slice(&(if floating { 3u16 } else { 1 }).to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&(8000 * u32::from(align)).to_le_bytes());
    wav.extend_from_slice(&align.to_le_bytes());
    wav.extend_from_slice(&bits.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
    wav.extend_from_slice(data);
    wav
}

#[test]
fn fade_matches_recorded_float32_curves_without_bridge() {
    // SoX 14.4.2: mono float32 WAV at 8000 Hz, sixteen samples of 0.5,
    // `sox in.wav -e floating-point -b 32 out.wav fade p 4s` (no fade-out).
    let original = wave(32, 1, true, &0.5f32.to_le_bytes().repeat(16));
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &original,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (shape, start) in [
        ("l", [0.0, 0.125, 0.25, 0.375]),
        ("p", [0.0, 0.21875, 0.375, 0.46875]),
    ] {
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav fade {shape} 4s"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{shape}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        assert_eq!(&output[..4], b"RIFF");
        assert_eq!(&output[8..12], b"WAVE");
        let mut format = None;
        let mut samples = Vec::new();
        let mut offset = 12;
        while offset < output.len() {
            let length =
                u32::from_le_bytes(output[offset + 4..offset + 8].try_into().unwrap()) as usize;
            let data = &output[offset + 8..offset + 8 + length];
            match &output[offset..offset + 4] {
                b"fmt " => {
                    format = Some((
                        u16::from_le_bytes(data[..2].try_into().unwrap()),
                        u16::from_le_bytes(data[2..4].try_into().unwrap()),
                        u32::from_le_bytes(data[4..8].try_into().unwrap()),
                        u16::from_le_bytes(data[14..16].try_into().unwrap()),
                    ));
                }
                b"data" => {
                    assert_eq!(data.len() % 4, 0);
                    samples.extend(
                        data.chunks_exact(4)
                            .map(|sample| f32::from_le_bytes(sample.try_into().unwrap())),
                    );
                }
                _ => {}
            }
            offset += 8 + length + length % 2;
        }
        assert_eq!(format, Some((3, 1, 8000, 32)));
        let mut expected = [0.5; 16];
        expected[..4].copy_from_slice(&start);
        assert_eq!(samples, expected, "fade {shape}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            original
        );
    }
}

#[test]
fn raw_preserves_wave_samples_in_files_and_stdout() {
    let pcm: Vec<u8> = (0..8000i16)
        .flat_map(|n| n.wrapping_mul(13).to_le_bytes())
        .collect();
    for (bits, channels, floating, data) in [
        (16, 1, false, pcm),
        (8, 2, false, vec![0, 255, 128, 1, 127, 129]),
        (
            24,
            2,
            false,
            vec![0, 0, 128, 255, 255, 127, 1, 0, 0, 255, 255, 255],
        ),
        (
            32,
            1,
            false,
            [i32::MIN, -1, 0, 1, i32::MAX]
                .into_iter()
                .flat_map(i32::to_le_bytes)
                .collect(),
        ),
        (
            32,
            2,
            true,
            [-1f32, -0.5, 0., 0.5]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect(),
        ),
        (
            64,
            1,
            true,
            [-1f64, -0.5, 0., 0.5]
                .into_iter()
                .flat_map(f64::to_le_bytes)
                .collect(),
        ),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/tone.wav",
            &wave(bits, channels, floating, &data),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            std::sync::Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for output in ["output.raw", "- > output.raw", "- | cat > output.raw"] {
            let result = shell
                .exec(&format!("sox /tone.wav -t raw {output}"))
                .unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{bits} bits/{channels} channels: {}",
                result.stderr
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.raw",
                    &Default::default()
                ))
                .unwrap(),
                data,
                "{bits} bits/{channels} channels: {output}"
            );
        }
    }
}

#[test]
fn raw_applies_explicit_encoding_precision_rate_and_channels() {
    let fs = MemoryVfs::new();
    let data: Vec<u8> = [-16384i16, 0, 16384, 8192]
        .into_iter()
        .flat_map(i16::to_le_bytes)
        .collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/tone.wav",
        &wave(16, 1, false, &data),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, expected) in [
        ("-e signed-integer -b 8", vec![192, 0, 64, 32]),
        ("-e unsigned-integer -b 8", vec![64, 128, 192, 160]),
        (
            "-e unsigned-integer -b 16",
            vec![0, 64, 0, 128, 0, 192, 0, 160],
        ),
        (
            "-e signed-integer -b 24",
            vec![0, 0, 192, 0, 0, 0, 0, 0, 64, 0, 0, 32],
        ),
        (
            "-e unsigned-integer -b 24",
            vec![0, 0, 64, 0, 0, 128, 0, 0, 192, 0, 0, 160],
        ),
        (
            "-e unsigned-integer -b 32",
            vec![0, 0, 0, 64, 0, 0, 0, 128, 0, 0, 0, 192, 0, 0, 0, 160],
        ),
        (
            "-e floating-point -b 32",
            [-0.5f32, 0., 0.5, 0.25]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect(),
        ),
        (
            "-e floating-point -b 64",
            [-0.5f64, 0., 0.5, 0.25]
                .into_iter()
                .flat_map(f64::to_le_bytes)
                .collect(),
        ),
        (
            "-r 8000 -c 2",
            [-16384i16, -16384, 0, 0, 16384, 16384, 8192, 8192]
                .into_iter()
                .flat_map(i16::to_le_bytes)
                .collect(),
        ),
    ] {
        let result = shell
            .exec(&format!("sox tone.wav -t raw {options} output.raw"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.raw",
                &Default::default()
            ))
            .unwrap(),
            expected,
            "{options}"
        );
    }
    let result = shell.exec("sox tone.wav output.wav").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.wav",
            &Default::default()
        ))
        .unwrap(),
        wave(16, 1, false, &data)
    );
    let result = shell
        .exec("sox tone.wav -t raw -r 4000 -c 2 output.raw")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let resampled = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.raw",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(resampled.len(), 2 * 2 * 2);
    for frame in resampled.as_chunks::<4>().0 {
        assert_eq!(&frame[..2], &frame[2..]);
    }
    let result = shell
        .exec("sox tone.wav -t raw output.raw trim 0 0.00025 reverse")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.raw",
            &Default::default()
        ))
        .unwrap(),
        [0i16, -16384]
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect::<Vec<_>>()
    );
}

#[test]
fn raw_limits_cancellation_and_invalid_formats_preserve_destinations() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let data = [0u8, 128, 255, 127, 255, 255, 0, 0];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/tone.wav",
        &wave(16, 1, false, &data),
        &Default::default(),
    ))
    .unwrap();
    for output in ["output.raw", "-"] {
        for (options, limit, memory, cancelled, error) in [
            ("-D -t raw", 8, usize::MAX, false, ""),
            ("--no-dither -t raw", 7, usize::MAX, false, "maxOutputBytes"),
            ("-t raw", 0, usize::MAX, false, "maxOutputBytes"),
            ("-D -t raw", usize::MAX, 1, false, "Memory budget"),
            (
                "--no-dither -t raw",
                usize::MAX,
                usize::MAX,
                true,
                "cancelled",
            ),
            (
                "-t raw -e floating-point -b 16",
                usize::MAX,
                usize::MAX,
                false,
                "precision",
            ),
            ("-t raw -b 12", usize::MAX, usize::MAX, false, "precision"),
            (
                "-t raw -e invalid",
                usize::MAX,
                usize::MAX,
                false,
                "encoding",
            ),
            ("-t mp3", usize::MAX, usize::MAX, false, "format"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output.raw",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: limit,
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args: Vec<String> = format!("tone.wav {options} {output}")
                .split_whitespace()
                .map(str::to_owned)
                .collect();
            let result = try_run_archive_command(
                "sox",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                error.is_empty(),
                "{options} {output}, limit={limit}, memory={memory}: {result:?}"
            );
            assert!(result.stderr.contains(error), "{result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.raw",
                &Default::default(),
            ))
            .unwrap();
            if !error.is_empty() || output == "-" {
                assert_eq!(bytes, b"KEEP");
            } else {
                assert_eq!(bytes, data);
            }
            if output == "-" && error.is_empty() {
                assert_eq!(
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    data
                );
            } else {
                assert!(result.stdout.is_empty());
            }
        }
    }
}

#[test]
fn no_dither_aliases_round_pcm_reduction_repeatably_without_a_bridge() {
    let fs = MemoryVfs::new();
    // Fractions of one 16-bit step, plus clipping boundaries, in 24-bit PCM.
    let data: Vec<u8> = [
        0i32, 64, 127, 129, 192, -64, -127, -129, -192, 8388607, -8388608,
    ]
    .into_iter()
    .flat_map(|sample| {
        let bytes = sample.to_le_bytes();
        [bytes[0], bytes[1], bytes[2]]
    })
    .collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/tone.wav",
        &wave(24, 1, false, &data),
        &Default::default(),
    ))
    .unwrap();
    let expected: Vec<u8> = [0i16, 0, 0, 1, 1, 0, 0, -1, -1, 32767, -32768]
        .into_iter()
        .flat_map(i16::to_le_bytes)
        .collect();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for flag in ["-D", "--no-dither"] {
        for command in [
            format!("sox {flag} tone.wav -b 16 output.wav"),
            format!("sox tone.wav -b 16 {flag} output.wav"),
            format!("sox tone.wav -b 16 output.wav {flag}"),
        ] {
            for _ in 0..2 {
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/output.wav",
                        &Default::default(),
                    ))
                    .unwrap(),
                    wave(16, 1, false, &expected),
                    "{command}",
                );
            }
        }
        let result = shell
            .exec(&format!(
                "sox {flag} -n -r 8000 -t wav synth.wav synth 0.01 sine 440"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flag}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let wav = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/synth.wav",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav.len(), 44 + 80 * 2);
    }
}

#[test]
fn s16_input_decodes_signed_little_endian_frames_without_bridge() {
    for (channels, samples, effects, expected) in [
        (
            1,
            vec![2000i16, 1692, 3335, 4882],
            "",
            vec![2000i16, 1692, 3335, 4882],
        ),
        (
            2,
            vec![i16::MIN, i16::MAX, -1, 1, 0, -1234],
            "reverse",
            vec![0, -1234, -1, 1, i16::MIN, i16::MAX],
        ),
        (1, vec![1000, -2000, 3000], "trim 1s 1s", vec![-2000]),
        (2, vec![], "", vec![]),
    ] {
        let fs = MemoryVfs::new();
        let data: Vec<u8> = samples.into_iter().flat_map(i16::to_le_bytes).collect();
        let expected: Vec<u8> = expected.into_iter().flat_map(i16::to_le_bytes).collect();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.raw",
            &data,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            std::sync::Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for input in ["in.raw", "- < in.raw"] {
            let result = shell
                .exec(&format!(
                    "sox -t s16 -r 8000 -c {channels} {input} -t wav out.wav {effects}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            assert_eq!(output, wave(16, channels, false, &expected));
        }
    }
}

#[test]
fn s16_requires_rate_channels_and_complete_frames() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, data, error) in [
        ("-c 1", vec![0, 0], "requires -r and -c"),
        ("-r 8000", vec![0, 0], "requires -r and -c"),
        ("-r 8000 -c 1", vec![0], "Truncated s16 PCM frame"),
        ("-r 8000 -c 2", vec![0, 0], "Truncated s16 PCM frame"),
        (
            "-r 8000 -c 2",
            vec![0, 0, 0, 0, 0],
            "Truncated s16 PCM frame",
        ),
        (
            "-r 8000 -c 1 -b 8",
            vec![0, 0],
            "s16 requires signed 16-bit PCM",
        ),
        (
            "-r 8000 -c 1 -e unsigned-integer",
            vec![0, 0],
            "s16 requires signed 16-bit PCM",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.raw",
            &data,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.wav",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("sox -t s16 {options} in.raw out.wav"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stderr.contains(error),
            "{options}: {}",
            result.stderr
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn s16_input_obeys_read_memory_and_cancellation_limits() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let data = [0xd0, 0x07, 0x9c, 0x06, 0x07, 0x0d, 0x12, 0x13];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.raw",
        &data,
        &Default::default(),
    ))
    .unwrap();
    for input in ["in.raw", "-"] {
        for (limit, memory, cancelled, error) in [
            (8, usize::MAX, false, ""),
            (7, usize::MAX, false, "maxInputBytes"),
            (8, 1, false, "Memory budget"),
            (8, usize::MAX, true, "cancelled"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.wav",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: limit,
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args = format!("-t s16 -r 8000 -c 1 {input} out.wav")
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let stdin = safe_bash_rust::vfs::bytes_to_stream_string(&data);
            let result = try_run_archive_command(
                "sox",
                &args,
                &stdin,
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                error.is_empty(),
                "{input}: {result:?}"
            );
            assert!(result.stderr.contains(error), "{input}: {result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            assert_eq!(
                output,
                if error.is_empty() {
                    wave(16, 1, false, &data)
                } else {
                    b"KEEP".to_vec()
                }
            );
        }
    }
}

#[test]
fn unchanged_pcm16_raw_fits_without_float_buffers() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let data: Vec<u8> = (i16::MIN..=i16::MAX).flat_map(i16::to_le_bytes).collect();
    let wav = wave(16, 2, false, &data);
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/tone.wav",
        &wav,
        &Default::default(),
    ))
    .unwrap();
    for input in ["tone.wav", "-"] {
        for output in ["output.raw", "-", "-n"] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    // Enough for the input and binary output, but not two f64 copies.
                    max_memory_bytes: wav.len() * 6,
                    max_input_bytes: wav.len(),
                    max_output_bytes: data.len(),
                    ..Default::default()
                },
                None,
            );
            let args = [input, "-t", "raw", output].map(str::to_owned);
            let result = try_run_archive_command(
                "sox",
                &args,
                &safe_bash_rust::vfs::bytes_to_stream_string(&wav),
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{input} -> {output}: {}",
                result.stderr
            );
            assert!(result.stderr.is_empty());
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            if output == "-" {
                assert_eq!(
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    data
                );
            } else if output != "-n" {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/output.raw",
                        &Default::default()
                    ))
                    .unwrap(),
                    data
                );
            }
        }
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: wav.len() - 1,
                ..Default::default()
            },
            None,
        );
        let args = [input, "-t", "raw", "-"].map(str::to_owned);
        let result = try_run_archive_command(
            "sox",
            &args,
            &safe_bash_rust::vfs::bytes_to_stream_string(&wav),
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert!(result.stderr.contains("maxInputBytes"), "{result:?}");
        assert!(result.stdout.is_empty());
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn pcm16_raw_validates_chunks_and_preserves_input_overrides() {
    let data = [0u8, 128, 255, 127, 255, 255, 0, 0];
    let plain = wave(16, 2, false, &data);
    let mut chunked = plain[..36].to_vec();
    chunked.extend_from_slice(b"JUNK\x03\0\0\0abc\0data\x04\0\0\0");
    chunked.extend_from_slice(&data[..4]);
    chunked.extend_from_slice(b"data\x04\0\0\0");
    chunked.extend_from_slice(&data[4..]);
    let size = chunked.len() as u32 - 8;
    chunked[4..8].copy_from_slice(&size.to_le_bytes());
    let mut trailing = plain.clone();
    trailing.extend_from_slice(b"not part of RIFF");
    let mut streaming = plain.clone();
    streaming[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
    streaming[40..44].copy_from_slice(&u32::MAX.to_le_bytes());
    let mut bad_data = plain.clone();
    bad_data[40..44].copy_from_slice(&10u32.to_le_bytes());
    let mut bad_align = plain.clone();
    bad_align[32..34].copy_from_slice(&2u16.to_le_bytes());
    let mut short_frame = wave(16, 2, false, &data[..2]);
    short_frame.extend_from_slice(b"data\x02\0\0\0");
    short_frame.extend_from_slice(&data[2..4]);
    let size = short_frame.len() as u32 - 8;
    short_frame[4..8].copy_from_slice(&size.to_le_bytes());
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (wav, expected, error) in [
        (plain.clone(), data.to_vec(), ""),
        (chunked, data.to_vec(), ""),
        (trailing, data.to_vec(), ""),
        (streaming, data.to_vec(), ""),
        (wave(16, 1, false, &[]), vec![], ""),
        (plain[..plain.len() - 1].to_vec(), vec![], "Truncated"),
        (bad_data, vec![], "bounds"),
        (bad_align, vec![], "layout"),
        (short_frame, vec![], "frame"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/tone.wav",
            &wav,
            &Default::default(),
        ))
        .unwrap();
        for input in ["tone.wav", "- < tone.wav"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output.raw",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("sox {input} -t raw output.raw"))
                .unwrap();
            assert_eq!(result.exit_code == 0, error.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert!(result.stderr.contains(error), "{result:?}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.raw",
                    &Default::default()
                ))
                .unwrap(),
                if error.is_empty() {
                    expected.as_slice()
                } else {
                    b"KEEP"
                }
            );
        }
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/tone.wav",
        &plain,
        &Default::default(),
    ))
    .unwrap();
    for options in ["-c 1", "-b 8", "-e unsigned-integer"] {
        let result = shell
            .exec(&format!("sox {options} tone.wav -t raw -"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert!(result.stderr.contains("override disagrees"), "{result:?}");
        assert!(result.stdout.is_empty());
    }
    let result = shell
        .exec("sox -r 16000 tone.wav -t raw -r 8000 -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout).len(),
        data.len() / 2
    );
    let result = shell.exec("sox tone.wav tone.wav -t raw -").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        data.repeat(2)
    );
}
