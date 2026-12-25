use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn hue_desaturates_rgb_with_recorded_ffmpeg_rounding() {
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
    // Recorded from native FFmpeg 7.0.2, RGB24 -> hue=s=0 -> RGB24.
    // Each recorded intensity is repeated in all three output channels.
    let gray: [u8; 256] = [
        58, 75, 92, 109, 126, 143, 160, 148, 164, 182, 199, 65, 83, 99, 116, 134, 87, 104, 121,
        137, 155, 143, 160, 177, 193, 211, 77, 94, 112, 128, 69, 86, 116, 133, 150, 167, 155, 171,
        189, 206, 72, 90, 106, 123, 64, 80, 98, 115, 144, 162, 150, 167, 184, 200, 68, 84, 101,
        119, 59, 76, 93, 109, 127, 144, 144, 162, 178, 196, 213, 79, 97, 113, 130, 71, 87, 105,
        122, 139, 156, 143, 173, 191, 207, 75, 92, 108, 126, 66, 83, 100, 116, 134, 151, 168, 156,
        172, 203, 70, 86, 104, 120, 61, 78, 94, 112, 129, 146, 163, 150, 168, 185, 201, 82, 99,
        115, 133, 73, 90, 107, 123, 141, 158, 146, 163, 179, 197, 63, 80, 111, 127, 68, 85, 101,
        119, 136, 153, 170, 157, 175, 192, 208, 76, 92, 109, 63, 80, 97, 114, 130, 148, 165, 153,
        170, 186, 204, 70, 87, 105, 121, 62, 92, 109, 126, 143, 160, 148, 164, 182, 199, 65, 83,
        99, 116, 134, 73, 91, 121, 137, 155, 143, 160, 177, 193, 211, 77, 94, 112, 128, 69, 86,
        102, 120, 150, 167, 155, 171, 189, 206, 72, 90, 106, 123, 64, 80, 98, 115, 132, 149, 150,
        167, 184, 200, 68, 84, 101, 119, 59, 76, 93, 109, 127, 144, 161, 149, 178, 196, 213, 79,
        97, 113, 130, 71, 87, 105, 122, 139, 156, 143, 161, 178, 207, 75, 92, 108, 126, 66, 83,
        100, 116, 134, 151, 168, 156, 172, 190, 207,
    ];
    for filter in ["null", "hue=s=0", "hue=s=0:h=0:b=0", "hue=0:0"] {
        let result = shell.exec(&format!(
            "ffmpeg -v error -i in.ppm -vf '{filter}' -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo - > pixels"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        let expected = if filter == "null" {
            pixels.clone()
        } else {
            gray.iter().flat_map(|&v| [v; 3]).collect()
        };
        assert_eq!(actual, expected, "{filter}");
    }
}

#[test]
fn hue_rejects_unsupported_settings_without_replacing_output() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        b"P6\n1 1\n255\n\x33\x7a\xc1",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/pixels",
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
    for filter in [
        "hue=s=2",
        "hue=s=0:h=90",
        "hue=s=0:b=1",
        "hue=s=0:unknown=1",
        "hue=s=unknown",
        "hue=s=NaN",
        "hue=s=0:enable=0",
        "hue=s=0:h=0:H=0",
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -y -i in.ppm -vf '{filter}' -pix_fmt rgb24 -f rawvideo pixels"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{filter}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stderr.contains("hue"), "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap(),
            b"KEEP",
            "{filter}"
        );
    }
}

#[test]
fn hue_keeps_shell_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/pixels",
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
    let command = "ffmpeg -v error -y -f lavfi -i color=red:s=128x128:r=100:d=1 -vf hue=s=0 -pix_fmt rgb24 -f rawvideo pixels";
    shell.set_limits(ShellLimits {
        max_memory_bytes: 128 * 1024,
        ..Default::default()
    });
    let result = shell.exec(command).unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result.stderr.contains("limit") || result.stderr.contains("budget"),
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
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn hue_default_settings_match_recorded_rgb_conversion() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        b"P6\n2 2\n255\n\x40\x80\xc0\x40\x80\xc0\x0a\x14\x1e\xff\x00\x20",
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
    // Native FFmpeg 7.0.2 still negotiates YUV444 at default saturation.
    for filter in ["hue", "hue=s=1", "hue=H=0:s=1:b=0", "hue=0:1"] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -i in.ppm -vf '{filter}' -pix_fmt rgb24 -f rawvideo - > pixels"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap(),
            [64, 128, 193, 64, 128, 193, 11, 20, 31, 255, 0, 32],
            "{filter}"
        );
    }
}
