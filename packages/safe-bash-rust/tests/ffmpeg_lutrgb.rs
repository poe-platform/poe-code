use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};

#[test]
fn lutrgb_halves_red_without_changing_other_rgb_components() {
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
    // FFmpeg 6.1.1 and 8.0.1 agree: odd red values truncate after halving.
    for filter in [
        "null",
        "lutrgb=r=val:g=val:b=val",
        "lutrgb=r=val*0.5:g=val:b=val",
    ] {
        let result = shell.exec(&format!(
            "ffmpeg -v error -i in.ppm -vf '{filter}' -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo - > pixels"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        let mut expected = pixels.clone();
        if filter.contains("0.5") {
            for pixel in expected.chunks_exact_mut(3) {
                pixel[0] /= 2;
            }
        }
        assert_eq!(actual, expected, "{filter}");
    }
}

#[test]
fn lutrgb_matches_recorded_rgba_components_and_rejects_invalid_expressions() {
    let fs = MemoryVfs::new();
    let input = [
        64, 128, 192, 255, 64, 128, 192, 128, 10, 20, 30, 0, 255, 0, 32, 64,
    ];
    let png = terminal_png_rust::png::encode(2, 2, &input).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &png,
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
    // Compact native FFmpeg recordings shared with the TypeScript lutrgb suite.
    for (filter, expected) in [
        ("lutrgb", Some(input)),
        (
            "lutrgb=r=val/2:a=negval",
            Some([
                32, 128, 192, 0, 32, 128, 192, 127, 5, 20, 30, 255, 127, 0, 32, 191,
            ]),
        ),
        (
            "lutrgb=c0=val/2",
            Some([
                32, 128, 192, 255, 32, 128, 192, 128, 5, 20, 30, 0, 127, 0, 32, 64,
            ]),
        ),
        (
            "lutrgb=val/2",
            Some([
                32, 128, 192, 255, 32, 128, 192, 128, 5, 20, 30, 0, 127, 0, 32, 64,
            ]),
        ),
        (
            "lutrgb=r=+(val*5e-1)",
            Some([
                32, 128, 192, 255, 32, 128, 192, 128, 5, 20, 30, 0, 127, 0, 32, 64,
            ]),
        ),
        (
            "lutrgb=g=maxval:b=minval",
            Some([
                64, 255, 0, 255, 64, 255, 0, 128, 10, 255, 0, 0, 255, 255, 0, 64,
            ]),
        ),
        (
            "lutrgb=r=val*2:g=-1",
            Some([
                128, 0, 192, 255, 128, 0, 192, 128, 20, 0, 30, 0, 255, 0, 32, 64,
            ]),
        ),
        (
            "lutrgb=r=w+h",
            Some([
                4, 128, 192, 255, 4, 128, 192, 128, 4, 20, 30, 0, 4, 0, 32, 64,
            ]),
        ),
        ("lutrgb=r=unknown", None),
        ("lutrgb=r=val/", None),
        ("lutrgb=r=0/0", None),
        ("lutrgb=unknown=val", None),
    ] {
        let result = shell.exec(&format!(
            "ffmpeg -v error -i in.png -vf '{filter}' -frames:v 1 -pix_fmt rgba -f rawvideo - > pixels"
        )).unwrap();
        assert!(!result.used_typescript_bridge);
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        if let Some(expected) = expected {
            assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
            assert_eq!(actual, expected, "{filter}");
        } else {
            assert_ne!(result.exit_code, 0, "{filter}");
            assert!(result.stderr.contains("lutrgb"), "{}", result.stderr);
            assert!(actual.is_empty(), "{filter}");
        }
    }
}

#[test]
fn lutrgb_bounds_work_and_memory_and_preserves_cancelled_output() {
    let fs = MemoryVfs::new();
    let png = terminal_png_rust::png::encode(2, 2, &[64; 16]).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &png,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.raw",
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
    for (expression, limit, message) in [
        (
            format!("{}val{}", "(".repeat(40), ")".repeat(40)),
            65536,
            "nesting limit",
        ),
        ("val+".repeat(1024), 65536, "work limit"),
        ("val/2".to_string(), 1024, "memory budget"),
    ] {
        shell.set_limits(ShellLimits {
            max_memory_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            "ffmpeg -v error -y -i in.png -vf 'lutrgb=r={expression}' -pix_fmt rgba -f rawvideo out.raw"
        )).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains(message), "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(
            "ffmpeg -v error -y -i in.png -vf 'lutrgb=r=val/2' -pix_fmt rgba -f rawvideo out.raw",
            ExecOptions::default(),
            token,
        )
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default())).unwrap(),
        b"KEEP"
    );
}
