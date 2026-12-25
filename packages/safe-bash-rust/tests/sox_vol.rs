use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};

fn input() -> Vec<u8> {
    // Recorded SoX 14.4.2 profile: mono float32, 8000 Hz, sixteen samples of 0.5.
    let mut wav = b"RIFF\x64\0\0\0WAVEfmt \x10\0\0\0\x03\0\x01\0\x40\x1f\0\0\0\x7d\0\0\x04\0\x20\0data\x40\0\0\0".to_vec();
    wav.extend_from_slice(&0.5f32.to_le_bytes().repeat(16));
    wav
}

fn assert_samples(wav: &[u8], expected: &[f32]) {
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(
        u32::from_le_bytes(wav[4..8].try_into().unwrap()) as usize + 8,
        wav.len()
    );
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
                ));
            }
            b"data" => {
                assert_eq!(data.len() % 4, 0);
                samples.extend(
                    data.chunks_exact(4)
                        .map(|s| f32::from_le_bytes(s.try_into().unwrap())),
                );
            }
            _ => {}
        }
        offset += 8 + length + length % 2;
    }
    assert_eq!(format, Some((3, 1, 8000, 32)));
    assert_eq!(samples, expected);
}

#[test]
fn vol_scales_recorded_float_profile_without_bridge() {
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
    for (effects, expected, frames) in [
        ("vol 0.5", 0.25, 16),
        ("vol -0.5", -0.25, 16),
        ("", 0.5, 16),
        ("vol 0", 0., 16),
        ("vol 4", 1., 16),
        ("vol -4", -1., 16),
        ("vol 1e308", 1., 16),
        ("vol 0.5 vol -0.5 trim 0 4s", -0.125, 4),
    ] {
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav {effects}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{effects}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.wav", &Default::default())).unwrap();
        assert_samples(&output, &vec![expected; frames]);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.wav", &Default::default())).unwrap(),
            original
        );
    }
}

#[test]
fn vol_rejects_invalid_gain_without_touching_files() {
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
    for gain in ["", "NaN", "inf", "-inf", "1e999", "banana"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.wav",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "sox in.wav -e floating-point -b 32 out.wav vol {gain}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{gain}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains("vol gain"), "{result:?}");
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
fn vol_obeys_budgets_and_cancellation_before_publication() {
    let fs = MemoryVfs::new();
    let original = input();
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
                "vol",
                "0.5",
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
                assert_samples(&file, &[0.25; 16]);
            }
            if error.is_empty() && output == "-" {
                assert_samples(
                    &safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    &[0.25; 16],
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
