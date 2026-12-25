use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};

// SoX 14.4.2+git20190427: highpass 1000, 8000 Hz, sixteen float32 samples of 0.5.
const STEP: [f64; 16] = [
    0.2845178246498108,
    -0.01627182960510254,
    -0.11018049716949463,
    -0.09845525026321411,
    -0.05609762668609619,
    -0.020070970058441162,
    -0.0002238750457763672,
    0.0064792633056640625,
    0.006183326244354248,
    0.003669917583465576,
    0.001398921012878418,
    9.560585021972656e-05,
    -0.00037616491317749023,
    -0.0003865361213684082,
    -0.0002390146255493164,
    -9.649991989135742e-05,
];

fn wave(channels: u16, samples: &[f32]) -> Vec<u8> {
    let length = samples.len() as u32 * 4;
    let mut wav = b"RIFF".to_vec();
    wav.extend_from_slice(&(36 + length).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\0\0\0\x03\0");
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&(8000 * u32::from(channels) * 4).to_le_bytes());
    wav.extend_from_slice(&(channels * 4).to_le_bytes());
    wav.extend_from_slice(b"\x20\0data");
    wav.extend_from_slice(&length.to_le_bytes());
    wav.extend(samples.iter().flat_map(|v| v.to_le_bytes()));
    wav
}

fn assert_audio(wav: &[u8], channels: u16, expected: &[f64]) {
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    let mut format = None;
    let mut samples = Vec::new();
    let mut offset = 12;
    while offset < wav.len() {
        let length = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let data = &wav[offset + 8..offset + 8 + length];
        match &wav[offset..offset + 4] {
            b"fmt " => {
                format = Some((
                    u16::from_le_bytes(data[..2].try_into().unwrap()),
                    u16::from_le_bytes(data[2..4].try_into().unwrap()),
                    u32::from_le_bytes(data[4..8].try_into().unwrap()),
                    u16::from_le_bytes(data[14..16].try_into().unwrap()),
                ))
            }
            b"data" => {
                assert_eq!(length % (usize::from(channels) * 4), 0);
                samples.extend(
                    data.chunks_exact(4)
                        .map(|v| f32::from_le_bytes(v.try_into().unwrap())),
                );
            }
            _ => {}
        }
        offset += 8 + length + length % 2;
    }
    assert_eq!(format, Some((3, channels, 8000, 32)));
    assert_eq!(samples.len(), expected.len());
    for (index, (actual, expected)) in samples.iter().zip(expected).enumerate() {
        // Original SoX rounds its integer signal to 24-bit precision for float output.
        assert!(
            (f64::from(*actual) - expected).abs() <= 2f64.powi(-24),
            "sample {index}: {actual} != {expected}"
        );
    }
}

#[test]
fn highpass_matches_recorded_step_and_keeps_channel_state_separate() {
    for (channels, leading) in [(1, 0), (2, 0), (1, 1016)] {
        let fs = MemoryVfs::new();
        // The last profile crosses a processing chunk in the middle of the step.
        let input: Vec<f32> = std::iter::repeat_n(0., leading * usize::from(channels))
            .chain((0..16).flat_map(|_| [0.5, 0.].into_iter().take(usize::from(channels))))
            .collect();
        let original = wave(channels, &input);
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
        for effect in ["", "highpass 1000", "highpass 1000 trim 0 4s"] {
            let result = shell
                .exec(&format!(
                    "sox in.wav -e floating-point -b 32 out.wav {effect}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{effect}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let mut expected: Vec<f64> = if effect.is_empty() {
                input.iter().map(|v| f64::from(*v)).collect()
            } else {
                std::iter::repeat_n(0., leading * usize::from(channels))
                    .chain(
                        STEP.iter()
                            .flat_map(|v| [*v, 0.].into_iter().take(usize::from(channels))),
                    )
                    .collect()
            };
            if effect.contains("trim") {
                expected.truncate(4 * usize::from(channels));
            }
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            assert_audio(&output, channels, &expected);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default()))
                    .unwrap(),
                original
            );
        }
    }
}

#[test]
fn highpass_rejects_invalid_frequencies_without_changing_files() {
    let fs = MemoryVfs::new();
    let original = wave(1, &[0.5; 16]);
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
    for frequency in [
        "", "0", "-1", "4000", "8000", "NaN", "inf", "1e999", "banana",
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.wav",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("sox in.wav out.wav highpass {frequency}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{frequency}: {result:?}");
        assert!(result.stderr.contains("highpass frequency"), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            original
        );
    }
}

#[test]
fn highpass_obeys_budgets_before_publishing_output() {
    let fs = MemoryVfs::new();
    let original = wave(1, &[0.5; 16]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &original,
        &Default::default(),
    ))
    .unwrap();
    for (limits, cancelled, error) in [
        (ShellLimits::default(), false, ""),
        (
            ShellLimits {
                max_input_bytes: original.len() - 1,
                ..Default::default()
            },
            false,
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 119,
                ..Default::default()
            },
            false,
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            false,
            "Memory budget",
        ),
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            false,
            "maxLoopIterations",
        ),
        (ShellLimits::default(), true, "cancelled"),
    ] {
        for output in ["out.wav", "-"] {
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
                "-t",
                "wav",
                "-e",
                "floating-point",
                "-b",
                "32",
                output,
                "highpass",
                "1000",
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
            assert_eq!(
                result.exit_code == 0,
                error.is_empty(),
                "{output}, {error}: {result:?}"
            );
            assert!(result.stderr.contains(error), "{result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let file =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            if !error.is_empty() || output == "-" {
                assert_eq!(file, b"KEEP");
            } else {
                assert_audio(&file, 1, &STEP);
            }
            if error.is_empty() && output == "-" {
                assert_audio(
                    &safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    1,
                    &STEP,
                );
            } else {
                assert!(result.stdout.is_empty());
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default()))
                    .unwrap(),
                original
            );
        }
    }
}
