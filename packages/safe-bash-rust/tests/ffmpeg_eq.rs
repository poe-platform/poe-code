use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn eq_brightness_matches_recorded_rgb_pixels_without_a_bridge() {
    let fs = MemoryVfs::new();
    let pixels: Vec<u8> = (0..16)
        .flat_map(|y| {
            (0..16).flat_map(move |x| (0..3).map(move |c| ((17 * x + 29 * y + 71 * c) % 256) as u8))
        })
        .collect();
    let mut ppm = b"P6\n16 16\n255\n".to_vec();
    ppm.extend(&pixels);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        &ppm,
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

    // FFmpeg 7.0.2, PPM -> eq -> RGB24, one frame and one output thread.
    // Complete recorded frames; no native process or disk I/O in this test.
    let mut recordings: std::collections::BTreeMap<String, String> =
        serde_json::from_str(include_str!("fixtures/ffmpeg-eq-brightness.json")).unwrap();
    recordings.insert(
        "null".into(),
        pixels.iter().map(|b| format!("{b:02x}")).collect(),
    );
    for (filter, hex) in recordings {
        let result = shell.exec(&format!(
            "ffmpeg -v error -i in.ppm -vf '{filter}' -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo - > pixels"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge, "{filter}");
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        let expected: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        assert_eq!(actual, expected, "{filter}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.ppm", &Default::default())).unwrap(),
        ppm
    );
}

#[test]
fn eq_rejects_invalid_or_unimplemented_options_without_replacing_output() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        std::sync::Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for filter in [
        "eq=brightness=NaN",
        "eq=brightness=inf",
        "eq=brightness=bad",
        "eq=brightness=",
        "eq=unknown=0.2",
        "eq=brightness=0.2:contrast=2",
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!(
            "ffmpeg -v error -y -f lavfi -i color=s=4x4 -vf '{filter}' -frames:v 1 -pix_fmt rgb24 -f rawvideo out"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{filter}");
        assert!(result.stderr.contains("eq:"), "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn eq_keeps_memory_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"KEEP",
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
    let command = "ffmpeg -v error -y -f lavfi -i color=s=16x16 -vf eq=brightness=0.2 -frames:v 1 -pix_fmt rgb24 -f rawvideo out";
    shell.set_limits(ShellLimits {
        max_memory_bytes: 1024,
        ..Default::default()
    });
    let result = shell.exec(command).unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result.stderr.contains("budget") || result.stderr.contains("limit"),
        "{}",
        result.stderr
    );
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        b"KEEP"
    );
}
