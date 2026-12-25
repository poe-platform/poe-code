use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn transpose_direction_aliases_match_native_rgb_pixels_without_a_bridge() {
    let fs = MemoryVfs::new();
    let pixels: Vec<[u8; 3]> = (0..8).map(|i| [i * 17, i * 29, 255 - i * 31]).collect();
    let mut ppm = b"P6\n4 2\n255\n".to_vec();
    ppm.extend(pixels.iter().flatten());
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

    // Recorded native FFmpeg pixel orders, also retained in the TypeScript
    // command's flip-transpose-rgb16.test.ts. The rectangular input checks axes.
    for (filter, order) in [
        ("null", [0, 1, 2, 3, 4, 5, 6, 7]),
        ("transpose=clock", [4, 0, 5, 1, 6, 2, 7, 3]),
        ("transpose=1", [4, 0, 5, 1, 6, 2, 7, 3]),
        ("transpose=dir=clock", [4, 0, 5, 1, 6, 2, 7, 3]),
        ("transpose=dir=1", [4, 0, 5, 1, 6, 2, 7, 3]),
        ("transpose=2", [3, 7, 2, 6, 1, 5, 0, 4]),
        ("transpose=cclock", [3, 7, 2, 6, 1, 5, 0, 4]),
        ("transpose=dir=2", [3, 7, 2, 6, 1, 5, 0, 4]),
        ("transpose=dir=cclock", [3, 7, 2, 6, 1, 5, 0, 4]),
        ("transpose=clock,transpose=cclock", [0, 1, 2, 3, 4, 5, 6, 7]),
    ] {
        let result = shell
            .exec(&format!(
                "ffmpeg -v error -i in.ppm -vf '{filter}' -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo - > pixels"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge, "{filter}");
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default())).unwrap();
        let expected: Vec<u8> = order.iter().flat_map(|&i| pixels[i]).collect();
        assert_eq!(actual, expected, "{filter}");
    }
}
