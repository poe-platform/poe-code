use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};

fn input() -> Vec<u8> {
    // Recorded SoX 14.4.2+git20190427 profile: mono float32, 8000 Hz,
    // sixteen samples of 0.5. Float output avoids random integer dither.
    let mut wav = b"RIFF\x64\0\0\0WAVEfmt \x10\0\0\0\x03\0\x01\0\x40\x1f\0\0\0\x7d\0\0\x04\0\x20\0data\x40\0\0\0".to_vec();
    wav.extend_from_slice(&0.5f32.to_le_bytes().repeat(16));
    wav
}

fn assert_samples(wav: &[u8], expected: f32) {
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
    assert_eq!(format, Some((3, 1, 8000, 32)));
    assert_eq!(samples, [expected; 16]);
}

#[test]
fn numeric_gain_and_peak_normalization_have_distinct_levels() {
    let fs = MemoryVfs::new();
    let original = input();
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
    for (effect, expected) in [
        ("gain -6", 0.250_593_6f32), // Recorded output: 0.2505936026573181.
        ("gain 0", 0.5),
        ("gain", 0.5),
        ("gain +6", 0.997_631_13),
        ("gain +12", 1.0),
        ("gain -6 gain +6", 0.5),
        ("gain -n", 1.0),
        ("gain -n -6", 0.501_187_2),
        ("norm -6", 0.501_187_2),
    ] {
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav {effect}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{effect}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_samples(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap(),
            expected,
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            original
        );
    }
}

#[test]
fn invalid_numeric_gain_preserves_input_and_destination() {
    let fs = MemoryVfs::new();
    let original = input();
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
    for value in ["NaN", "inf", "-inf", "1e999", "1e308", "invalid", "-x"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.wav",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("sox in.wav out.wav gain {value}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{value}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stderr.contains("Invalid gain"),
            "{value}: {result:?}"
        );
        assert!(result.stdout.is_empty());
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
fn numeric_gain_obeys_budgets_and_cancellation_before_publication() {
    let fs = MemoryVfs::new();
    let original = input();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.wav",
        &original,
        &Default::default(),
    ))
    .unwrap();
    for (input_limit, output_limit, memory_limit, work_limit, cancelled, error) in [
        (original.len(), 120, 4096, 100, false, ""),
        (original.len() - 1, 120, 4096, 100, false, "maxInputBytes"),
        (original.len(), 119, 4096, 100, false, "maxOutputBytes"),
        (original.len(), 120, 1, 100, false, "Memory budget"),
        (original.len(), 120, 4096, 0, false, "maxLoopIterations"),
        (original.len(), 120, 4096, 100, true, "cancelled"),
    ] {
        for output in ["out.wav", "-"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.wav",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: input_limit,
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
            let args = [
                "in.wav",
                "-t",
                "wav",
                "-e",
                "floating-point",
                "-b",
                "32",
                output,
                "gain",
                "-6",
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
                "{output}: {result:?}"
            );
            assert!(result.stderr.contains(error), "{output}: {result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let destination =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default()))
                    .unwrap();
            if error.is_empty() {
                if output == "-" {
                    assert_samples(
                        &safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                        0.250_593_6,
                    );
                    assert_eq!(destination, b"KEEP");
                } else {
                    assert_samples(&destination, 0.250_593_6);
                }
            } else {
                assert_eq!(destination, b"KEEP");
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
