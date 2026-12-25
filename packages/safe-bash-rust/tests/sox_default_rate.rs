use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};

fn wave(channels: u16, samples: &[f32]) -> Vec<u8> {
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + samples.len() as u32 * 4).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\0\0\0\x03\0");
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&(8000 * u32::from(channels) * 4).to_le_bytes());
    wav.extend_from_slice(&(channels * 4).to_le_bytes());
    wav.extend_from_slice(b"\x20\0data");
    wav.extend_from_slice(&(samples.len() as u32 * 4).to_le_bytes());
    for sample in samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

fn assert_wave(output: &[u8], channels: u16, rate: u32, expected: &[f32]) {
    assert_eq!(&output[..4], b"RIFF");
    assert_eq!(&output[8..12], b"WAVE");
    let mut offset = 12;
    let mut format = None;
    let mut samples = Vec::new();
    while offset + 8 <= output.len() {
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
                ))
            }
            b"data" => {
                assert_eq!(length % 4, 0);
                samples.extend(
                    data.chunks_exact(4)
                        .map(|v| f32::from_le_bytes(v.try_into().unwrap())),
                );
            }
            _ => {}
        }
        offset += 8 + length + length % 2;
    }
    assert_eq!(format, Some((3, channels, rate, 32)));
    assert_eq!(samples.len(), expected.len());
    for (index, (actual, expected)) in samples.iter().zip(expected).enumerate() {
        assert!(
            (actual - expected).abs() <= 6e-8,
            "sample {index}: {actual} != {expected}"
        );
    }
}

#[test]
fn default_rate_matches_recorded_sox_boundaries_and_unchanged_rate() {
    // Recorded SoX 14.4.2+git20190427 mono float32 output, no integer dither.
    let downsampled = [
        0.37175208, 0.5376924, 0.47702456, 0.51794624, 0.48359287, 0.517331, 0.47824532, 0.5358857,
    ];
    for (channels, samples, expected) in [
        (1, &[0.5f32; 16][..], &downsampled[..]),
        // Ad hoc SoX 14.4.2 capture: odd frame count, distinct channel impulses.
        (
            2,
            &[0.5, 0., 0., -0.5, 0., 0., 0., 0., -0.25, 0.25][..],
            &[
                0.24452162,
                -0.16408074,
                0.0053781867,
                -0.15338445,
                -0.13023806,
                0.17148119,
            ][..],
        ),
        (1, &[0.5][..], &[0.23920345][..]),
        (1, &[][..], &[][..]),
    ] {
        let fs = MemoryVfs::new();
        let input = wave(channels, samples);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.wav",
            &input,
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
        for (options, rate, expected) in [
            ("out.wav rate 8000", 8000, samples),
            ("out.wav rate 4000", 4000, expected),
            ("-r 4000 out.wav", 4000, expected),
        ] {
            let result = shell
                .exec(&format!("sox in.wav -e floating-point -b 32 {options}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            assert_wave(&output, channels, rate, expected);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn rate_bounds_and_cancellation_preserve_input_and_destination() {
    let fs = MemoryVfs::new();
    let input = wave(1, &[0.5; 16]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &input,
        &Default::default(),
    ))
    .unwrap();
    for (limits, rate, cancelled, error) in [
        (
            ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
            "4000",
            false,
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 87,
                ..Default::default()
            },
            "4000",
            false,
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1600,
                ..Default::default()
            },
            "4000",
            false,
            "Memory budget",
        ),
        (
            ShellLimits {
                max_memory_bytes: 4096,
                ..Default::default()
            },
            "4294967295",
            false,
            "Memory budget",
        ),
        (
            ShellLimits {
                max_loop_iterations: 4,
                ..Default::default()
            },
            "4000",
            false,
            "maxLoopIterations",
        ),
        (ShellLimits::default(), "4000", true, "cancelled"),
    ] {
        for destination in ["out.wav", "-"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.wav",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(limits.clone(), None);
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args = [
                "in.wav",
                "-e",
                "floating-point",
                "-b",
                "32",
                destination,
                "rate",
                rate,
            ]
            .map(str::to_owned);
            let result = safe_bash_rust::commands::archive::try_run_archive_command(
                "sox",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 1, "{error}: {result:?}");
            assert!(result.stderr.contains(error), "{error}: {result:?}");
            assert!(result.stdout.is_empty());
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}
