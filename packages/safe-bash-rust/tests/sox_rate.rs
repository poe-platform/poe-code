use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

fn wave(rate: u32, channels: u16, samples: &[f32]) -> Vec<u8> {
    let data: Vec<u8> = samples.iter().flat_map(|v| v.to_le_bytes()).collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\0\0\0");
    wav.extend_from_slice(&3u16.to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate * u32::from(channels) * 4).to_le_bytes());
    wav.extend_from_slice(&(channels * 4).to_le_bytes());
    wav.extend_from_slice(&32u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
    wav.extend_from_slice(&data);
    wav
}

fn decode(wav: &[u8]) -> (u32, u16, Vec<f32>) {
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    let mut offset = 12;
    let mut format = None;
    let mut samples = Vec::new();
    while offset + 8 <= wav.len() {
        let length = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let data = &wav[offset + 8..offset + 8 + length];
        match &wav[offset..offset + 4] {
            b"fmt " => {
                assert_eq!(u16::from_le_bytes(data[..2].try_into().unwrap()), 3);
                assert_eq!(u16::from_le_bytes(data[14..16].try_into().unwrap()), 32);
                format = Some((
                    u32::from_le_bytes(data[4..8].try_into().unwrap()),
                    u16::from_le_bytes(data[2..4].try_into().unwrap()),
                ));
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
    let (rate, channels) = format.unwrap();
    (rate, channels, samples)
}

#[test]
fn quick_rate_constant_witness_and_default_rate_neighbor() {
    let fs = MemoryVfs::new();
    let input = wave(8000, 1, &[0.5; 16]);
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
    // Recorded SoX 14.4.2+git20190427 float32 output; no integer dither.
    for (effect, rate, count) in [("rate 8000", 8000, 16), ("rate -q 4000", 4000, 8)] {
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav {effect}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{effect}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        assert_eq!(decode(&output), (rate, 1, vec![0.5; count]));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn quick_rate_matches_recorded_cubic_edges_channels_and_clock() {
    let recorded: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/sox-rate-quick.json")).unwrap();
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for row in recorded["cases"].as_array().unwrap() {
        let samples: Vec<f32> = row["input"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap() as f32)
            .collect();
        let rate = row["rate"].as_u64().unwrap() as u32;
        let target = row["target"].as_u64().unwrap() as u32;
        let channels = row["channels"].as_u64().unwrap() as u16;
        let input = wave(rate, channels, &samples);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.wav",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav rate -q {target}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {}", row["name"], result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        let (rate, count, samples) = decode(&output);
        assert_eq!((rate, count), (target, channels));
        let expected = row["output"].as_array().unwrap();
        assert_eq!(samples.len(), expected.len());
        for (actual, expected) in samples.iter().zip(expected) {
            // This SoX release narrows float32 output to fixed 24-bit steps
            // even near zero. Allow half that quantization step plus Q31 rounding.
            assert!(
                (f64::from(*actual) - expected.as_f64().unwrap()).abs() <= 3.1e-8,
                "{}: {actual} != {expected}",
                row["name"]
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            input
        );
    }
    let samples: Vec<f32> = (0..240).map(|i| ((i % 9) as f32 - 4.0) / 8.0).collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &wave(48000, 1, &samples),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sox in.wav -t raw -e floating-point -b 64 out.raw rate -q 44100")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap();
    assert_eq!(
        output.len(),
        recorded["clock"]["frames"].as_u64().unwrap() as usize * 8
    );
    // Float64 preserves the Q31 samples: exact checks distinguish the rounded
    // 32.32 clock from multiplying by the unrounded rate ratio on each sample.
    for sample in recorded["clock"]["samples_bits"].as_array().unwrap() {
        let at = sample[0].as_u64().unwrap() as usize * 8;
        assert_eq!(
            f64::from_le_bytes(output[at..at + 8].try_into().unwrap()),
            f64::from_bits(sample[1].as_u64().unwrap())
        );
    }
}

#[test]
fn quick_rate_rejections_preserve_input_and_destination() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let input = wave(8000, 1, &[0.5; 16]);
    for (effect, limits, cancelled, error) in [
        ("rate -q 4000", ShellLimits::default(), false, ""),
        (
            "rate -q",
            ShellLimits::default(),
            false,
            "Missing sample rate",
        ),
        (
            "rate -q 0",
            ShellLimits::default(),
            false,
            "Invalid sample rate",
        ),
        (
            "rate -q 4294967296",
            ShellLimits::default(),
            false,
            "Invalid sample rate",
        ),
        (
            "rate -q 192000",
            ShellLimits {
                max_memory_bytes: 2048,
                ..Default::default()
            },
            false,
            "Memory budget",
        ),
        (
            "rate -q 4000",
            ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
            false,
            "maxInputBytes",
        ),
        (
            "rate -q 4000",
            ShellLimits {
                max_output_bytes: 87,
                ..Default::default()
            },
            false,
            "maxOutputBytes",
        ),
        (
            "rate -q 4000",
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            false,
            "maxLoopIterations",
        ),
        ("rate -q 4000", ShellLimits::default(), true, "cancelled"),
    ] {
        for output in ["out.wav", "-"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.wav",
                &input,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.wav",
                b"preserved",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(limits.clone(), None);
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args: Vec<String> = format!("in.wav -e floating-point -b 32 {output} {effect}")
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
            let file =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default()))
                    .unwrap(),
                input
            );
            if error.is_empty() {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let bytes = if output == "-" {
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout)
                } else {
                    file
                };
                assert_eq!(decode(&bytes), (4000, 1, vec![0.5; 8]));
            } else {
                assert_ne!(result.exit_code, 0, "{effect}: {error}");
                assert!(result.stderr.contains(error), "{effect}: {}", result.stderr);
                assert!(result.stdout.is_empty());
                assert_eq!(file, b"preserved");
            }
        }
    }
}
