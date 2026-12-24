use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

// FFmpeg 7.0.2: -f lavfi -i testsrc2=size=16x16:rate=3:duration=1
// -c:v libx264 -preset ultrafast -pix_fmt yuv420p. References decoded by FFmpeg.
#[test]
fn h264_baseline_decodes_pixels_without_a_bridge() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/video.mp4",
        include_bytes!("fixtures/h264-baseline.mp4"),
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
    for (format, expected) in [
        ("rgb24", &include_bytes!("fixtures/h264-baseline.rgb")[..]),
        ("yuv420p", &include_bytes!("fixtures/h264-baseline.yuv")[..]),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y -i video.mp4 -pix_fmt {format} -f rawvideo - > pixels"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        assert_eq!(actual.len(), expected.len());
        if format == "yuv420p" {
            assert_eq!(actual, expected);
        } else {
            // The existing BT.601 conversion rounds once; FFmpeg's default
            // RGB fast path rounds its fixed-point lookup terms separately.
            // Keep decoded YUV exact and bound RGB rounding to three levels.
            for (i, (&actual, &expected)) in actual.iter().zip(expected).enumerate() {
                assert!(
                    actual.abs_diff(expected) <= 3,
                    "RGB byte {i}: {actual} != {expected}"
                );
            }
        }
    }
}

#[test]
fn h264_baseline_preserves_frame_timing_and_preroll() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/video.mp4",
        include_bytes!("fixtures/h264-baseline.mp4"),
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
    let expected = include_bytes!("fixtures/h264-baseline.yuv");
    for (before, after, start, count) in [
        ("", "-frames:v 1", 0, 1),
        ("", "-ss 0.666666667 -t 0.333333333", 2, 1),
        ("-ss 0.666666667", "-frames:v 1", 2, 1),
    ] {
        let result = shell.exec(&format!("ffmpeg -v error -y {before} -i video.mp4 {after} -pix_fmt yuv420p -f rawvideo pixels")).unwrap();
        assert_eq!(result.exit_code, 0, "{before} {after}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        assert_eq!(actual, expected[start * 384..(start + count) * 384]);
    }
}

#[test]
fn h264_errors_preserve_output_and_release_memory() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input = include_bytes!("fixtures/h264-baseline.mp4");
    let mut corrupt = input.to_vec();
    let mdat = corrupt.windows(4).position(|b| b == b"mdat").unwrap();
    corrupt[mdat + 4..mdat + 8].copy_from_slice(&u32::MAX.to_be_bytes());
    for (bytes, memory, output, cancelled, error) in [
        (&input[..], 32 * 1024 * 1024, usize::MAX, false, ""),
        (&input[..], 64 * 1024, usize::MAX, false, "memory budget"),
        (&input[..], 32 * 1024 * 1024, 100, false, "maxOutputBytes"),
        (&input[..], 32 * 1024 * 1024, usize::MAX, true, "cancelled"),
        (&corrupt[..], 32 * 1024 * 1024, usize::MAX, false, "H.264"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/video.mp4",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = "-v error -y -i video.mp4 -pix_fmt yuv420p -f rawvideo out"
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let result = try_run_archive_command(
            "ffmpeg",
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
            "{error}: {result:?}"
        );
        assert!(result.stderr.contains(error), "{error}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        if error.is_empty() {
            assert_eq!(actual, include_bytes!("fixtures/h264-baseline.yuv"));
        } else {
            assert_eq!(actual, b"KEEP");
        }
    }
}
