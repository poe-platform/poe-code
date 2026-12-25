use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn neighbor_selects_source_pixels_without_a_bridge() {
    for (source, target, positions) in [
        (4, 2, vec![1, 3]),
        (16, 8, vec![1, 3, 5, 7, 9, 11, 13, 15]),
        (3, 5, vec![0, 0, 1, 2, 2]),
        (5, 3, vec![0, 2, 4]),
    ] {
        let fs = MemoryVfs::new();
        let pixels = (0..source * source)
            .map(|i| [i as u8, 255 - i as u8, (i * 37 % 256) as u8])
            .collect::<Vec<_>>();
        let mut ppm = format!("P6\n{source} {source}\n255\n").into_bytes();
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
        if source == 4 {
            // Preserve the RGB and alpha defaults captured before honoring flags.
            for (filter, expected) in [
                (
                    "scale=2:2",
                    [
                        3, 252, 91, 255, 5, 250, 114, 255, 10, 245, 141, 255, 12, 243, 91, 255,
                    ],
                ),
                (
                    "format=rgba,scale=2:2",
                    [
                        3, 253, 93, 255, 5, 251, 103, 255, 11, 245, 133, 255, 13, 243, 79, 255,
                    ],
                ),
            ] {
                let result = shell.exec(&format!("ffmpeg -v error -i in.ppm -an -vf '{filter}' -pix_fmt rgba -f rawvideo - > pixels")).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let actual =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                        .unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(actual, expected, "{filter}");
            }
        }
        for filter in [
            format!("scale={target}:{target}:flags=neighbor"),
            format!("scale=flags=neighbor+accurate_rnd:width={target}:height={target}"),
        ] {
            let result = shell
                .exec(&format!(
                    "ffmpeg -v error -i in.ppm -an -vf '{filter}' -pix_fmt rgb24 -f rawvideo - > pixels"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                    .unwrap();
            let pixels = &pixels;
            let expected = positions
                .iter()
                .flat_map(|&y| positions.iter().flat_map(move |&x| pixels[y * source + x]))
                .collect::<Vec<_>>();
            assert_eq!(actual, expected, "{source} -> {target}, {filter}");
        }
    }
}

#[test]
fn bilinear_rgb_matches_recorded_ffmpeg_without_a_bridge() {
    // C/C++ FFmpeg 8.0.1 WASM: PPM input, scale=W:H:flags=bilinear,
    // -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo. No reference process
    // runs in this test; both the input and output live in MemoryVfs.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ffmpeg-scale-bilinear.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let width = case["width"].as_u64().unwrap() as usize;
        let height = case["height"].as_u64().unwrap() as usize;
        let target_width = case["targetWidth"].as_u64().unwrap();
        let target_height = case["targetHeight"].as_u64().unwrap();
        let pixels = (0..width * height)
            .flat_map(|i| {
                (0..3).map(move |c| ((17 * (i % width) + 29 * (i / width) + 71 * c) % 256) as u8)
            })
            .collect::<Vec<_>>();
        let mut ppm = format!("P6\n{width} {height}\n255\n").into_bytes();
        ppm.extend_from_slice(&pixels);
        let expected = case["expectedHex"].as_str().unwrap();
        let expected = (0..expected.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&expected[i..i + 2], 16).unwrap())
            .collect::<Vec<_>>();
        let fs = MemoryVfs::new();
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
        for (filter, expected) in [
            ("null".to_owned(), &pixels),
            (format!("scale={width}:{height}:flags=bilinear"), &pixels),
            (
                format!("scale={target_width}:{target_height}:flags=bilinear"),
                &expected,
            ),
            (
                format!("scale=flags=bilinear:width={target_width}:height={target_height}"),
                &expected,
            ),
        ] {
            let result = shell.exec(&format!("ffmpeg -v error -i in.ppm -vf '{filter}' -frames:v 1 -threads 1 -pix_fmt rgb24 -f rawvideo - > pixels")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                    .unwrap();
            assert_eq!(&actual, expected, "{width}x{height}: {filter}");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.ppm", &Default::default())).unwrap(),
            ppm
        );
    }
}

#[test]
fn bilinear_limits_and_cancellation_preserve_the_destination() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let mut ppm = b"P6\n16 16\n255\n".to_vec();
    ppm.extend((0..768).map(|i| (i % 256) as u8));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        &ppm,
        &Default::default(),
    ))
    .unwrap();
    for (input_limit, memory_limit, output_limit, cancelled, error) in [
        (2048, 32 * 1024 * 1024, usize::MAX, false, "memory budget"),
        (32 * 1024 * 1024, 4096, usize::MAX, false, "memory budget"),
        (
            32 * 1024 * 1024,
            32 * 1024 * 1024,
            64,
            false,
            "maxOutputBytes",
        ),
        (
            32 * 1024 * 1024,
            32 * 1024 * 1024,
            usize::MAX,
            true,
            "cancelled",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: input_limit,
                max_memory_bytes: memory_limit,
                max_output_bytes: output_limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = "-v error -y -i /in.ppm -vf scale=8:8:flags=bilinear -frames:v 1 -pix_fmt rgb24 -f rawvideo /out"
            .split_whitespace().map(str::to_owned).collect::<Vec<_>>();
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
        assert_ne!(result.exit_code, 0, "{error}: {result:?}");
        assert!(result.stderr.contains(error), "{error}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
