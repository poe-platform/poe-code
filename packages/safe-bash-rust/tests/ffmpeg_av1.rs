use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

// Retained FFmpeg 7.0.2 AV1 decode fixture: three 16x16 pictures at 3 fps.
#[test]
fn av1_decodes_pixels_without_a_bridge() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/video.mkv",
        include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.mkv"),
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
    let expected = include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.rgb");
    let result = shell
        .exec("ffmpeg -v error -y -i video.mkv -pix_fmt rgb24 -f rawvideo - > pixels")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
    assert_eq!(actual.len(), 3 * 16 * 16 * 3);
    assert_eq!(actual, expected);
}

#[test]
fn av1_preserves_frame_timing_and_preroll() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/video.mkv",
        include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.mkv"),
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
    let expected = include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.rgb");
    for (before, after, start, count) in [
        ("", "-frames:v 1", 0, 1),
        ("", "-ss 0.666666667 -t 0.334", 2, 1),
        ("-ss 0.666666667", "-frames:v 1", 2, 1),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y {before} -i video.mkv {after} -pix_fmt rgb24 -f rawvideo pixels"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{before} {after}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        assert_eq!(actual, expected[start * 768..(start + count) * 768]);
    }
}

#[test]
fn av1_errors_preserve_output_and_release_memory() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input = include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.mkv");
    let mut corrupt = input.to_vec();
    // Keep the container/timestamps intact and corrupt the second packet,
    // after the decoder has allocated its first reference picture.
    assert_eq!(&corrupt[0x471..0x477], &[0xa3, 0xd1, 0x81, 1, 0x4d, 0]);
    corrupt[0x477] = 0xff;
    for (bytes, memory, output, cancelled, error) in [
        (&input[..], 32 * 1024 * 1024, usize::MAX, false, ""),
        (&input[..], 64 * 1024, usize::MAX, false, "memory budget"),
        (&input[..], 32 * 1024 * 1024, 100, false, "maxOutputBytes"),
        (&input[..], 32 * 1024 * 1024, usize::MAX, true, "cancelled"),
        (&corrupt[..], 32 * 1024 * 1024, usize::MAX, false, "AV1"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/video.mkv",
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
        let args = "-v error -y -i video.mkv -pix_fmt rgb24 -f rawvideo out"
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
            assert_eq!(
                actual,
                include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.rgb")
            );
        } else {
            assert_eq!(actual, b"KEEP");
        }
    }
}

#[test]
fn av1_frame_limit_stops_before_corrupt_packet() {
    let fs = MemoryVfs::new();
    let mut input =
        include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.mkv").to_vec();
    assert_eq!(input[0x477], 0x32);
    input[0x477] = 0xff;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/video.mkv",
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
        .exec("ffmpeg -v error -i video.mkv -frames:v 1 -pix_fmt rgb24 -f rawvideo pixels")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let actual =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
    assert_eq!(
        actual,
        include_bytes!("../../safe-bash-command-ffmpeg/src/fixtures/av1-decode.rgb")[..768]
    );
}
