use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

fn wave(channels: u16, samples: &[f32]) -> Vec<u8> {
    let data: Vec<_> = samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    let mut bytes = b"RIFF".to_vec();
    bytes.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt \x10\0\0\0\x03\0");
    bytes.extend_from_slice(&channels.to_le_bytes());
    bytes.extend_from_slice(&8000u32.to_le_bytes());
    bytes.extend_from_slice(&(8000 * u32::from(channels) * 4).to_le_bytes());
    bytes.extend_from_slice(&(channels * 4).to_le_bytes());
    bytes.extend_from_slice(&32u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&(data.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&data);
    bytes
}

fn samples(bytes: &[u8], channels: u16) -> Vec<f32> {
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let mut offset = 12;
    let mut format_seen = false;
    let mut samples = Vec::new();
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let payload = &bytes[offset + 8..offset + 8 + size];
        match &bytes[offset..offset + 4] {
            b"fmt " => {
                assert_eq!(u16::from_le_bytes(payload[..2].try_into().unwrap()), 3);
                assert_eq!(
                    u16::from_le_bytes(payload[2..4].try_into().unwrap()),
                    channels
                );
                assert_eq!(u32::from_le_bytes(payload[4..8].try_into().unwrap()), 8000);
                assert_eq!(u16::from_le_bytes(payload[14..16].try_into().unwrap()), 32);
                format_seen = true;
            }
            b"data" => samples.extend(
                payload
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|sample| f32::from_le_bytes(*sample)),
            ),
            _ => {}
        }
        offset += 8 + size + size % 2;
    }
    assert!(format_seen);
    samples
}

#[test]
fn lowpass_matches_recorded_sox_step_and_keeps_channels_independent() {
    // SoX 14.4.2+git20190427, 8 kHz mono float32, sixteen 0.5 samples,
    // lowpass 1000 (default two poles and Butterworth Q), float32 output.
    let expected = [
        0.04881554841995239_f64,
        0.19247031211853027,
        0.3604530692100525,
        0.470943808555603,
        0.5191211700439453,
        0.5277130007743835,
        0.5197543501853943,
        0.5093868970870972,
        0.5022652745246887,
        0.4990067481994629,
        0.4983084797859192,
        0.49873626232147217,
        0.4993724226951599,
        0.4998295307159424,
        0.5000484585762024,
        0.5001025199890137,
    ];
    for (channels, effect) in [
        (1, "lowpass 1000"),
        (2, "lowpass 1000"),
        (1, "lowpass 1000 reverse"),
        (1, "reverse"),
    ] {
        let fs = MemoryVfs::new();
        let input = wave(
            channels,
            &if channels == 1 {
                vec![0.5; 16]
            } else {
                [0.5, 0.0].repeat(16)
            },
        );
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
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav {effect}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{effect}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        let actual = samples(&output, channels);
        assert_eq!(actual.len(), 16 * usize::from(channels));
        for (frame, values) in actual.chunks_exact(usize::from(channels)).enumerate() {
            let target = if effect == "reverse" {
                0.5
            } else if effect.ends_with("reverse") {
                expected[15 - frame]
            } else {
                expected[frame]
            };
            assert!(
                (f64::from(values[0]) - target).abs() <= 6e-8,
                "frame {frame}: {} != {target}",
                values[0]
            );
            if channels == 2 {
                assert_eq!(values[1], 0.0);
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn lowpass_rejects_invalid_parameters_and_budgets_without_writes() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input = wave(1, &[0.5; 16]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &input,
        &Default::default(),
    ))
    .unwrap();
    for (effect, output_limit, memory_limit, work_limit, cancelled, error) in [
        ("lowpass", usize::MAX, usize::MAX, 100, false, "frequency"),
        ("lowpass 0", usize::MAX, usize::MAX, 100, false, "frequency"),
        (
            "lowpass -1",
            usize::MAX,
            usize::MAX,
            100,
            false,
            "frequency",
        ),
        (
            "lowpass 4000",
            usize::MAX,
            usize::MAX,
            100,
            false,
            "frequency",
        ),
        (
            "lowpass nan",
            usize::MAX,
            usize::MAX,
            100,
            false,
            "frequency",
        ),
        (
            "lowpass inf",
            usize::MAX,
            usize::MAX,
            100,
            false,
            "frequency",
        ),
        (
            "lowpass 1000 1q",
            usize::MAX,
            usize::MAX,
            100,
            false,
            "lowpass",
        ),
        (
            "lowpass 1000",
            100,
            usize::MAX,
            100,
            false,
            "maxOutputBytes",
        ),
        ("lowpass 1000", usize::MAX, 256, 100, false, "Memory budget"),
        (
            "lowpass 1000",
            usize::MAX,
            usize::MAX,
            0,
            false,
            "maxLoopIterations",
        ),
        (
            "lowpass 1000 lowpass 1000",
            usize::MAX,
            usize::MAX,
            1,
            false,
            "maxLoopIterations",
        ),
        (
            "lowpass 1000",
            usize::MAX,
            usize::MAX,
            100,
            true,
            "cancelled",
        ),
    ] {
        for output in ["out.wav", "in.wav", "-"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.wav",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: output_limit,
                    max_memory_bytes: memory_limit,
                    max_loop_iterations: work_limit,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args = format!("in.wav -e floating-point -b 32 {output} {effect}")
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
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
            assert_ne!(result.exit_code, 0, "{effect}: {result:?}");
            assert!(result.stderr.contains(error), "{effect}: {result:?}");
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
