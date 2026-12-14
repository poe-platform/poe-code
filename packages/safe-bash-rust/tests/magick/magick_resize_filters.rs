use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn filtered_resize_matches_native_imagemagick_pixels() {
    // ImageMagick 7.1.2-36 Q16-HDRI, explicit -filter, -resize WxH!,
    // -depth 8 rgba:-. Fixtures cover noninteger reduction, enlargement,
    // unchanged axes, negative filter lobes and nearly transparent colors.
    let (mut shell, fs) = Shell::with_memory_fs();
    for fixture in include_str!("../fixtures/magick-resize-native.txt").lines() {
        let fields: Vec<_> = fixture.split_whitespace().collect();
        let [name, filter, width, height, hex] = fields.as_slice() else {
            panic!("Invalid reference fixture")
        };
        let source: Vec<_> = (0..5)
            .flat_map(|y| {
                (0..7).flat_map(move |x| {
                    if *name == "checker" {
                        if (x + y) % 2 == 0 {
                            [0, 255, 0, 255]
                        } else {
                            [255, 0, 255, 1]
                        }
                    } else {
                        [
                            ((x * 31 + y * 17) % 256) as u8,
                            ((y * 43 + x * 9) % 256) as u8,
                            ((x * 13 + y * 19) % 256) as u8,
                            if *name == "gradient" {
                                255
                            } else {
                                ((x + 3 * y) % 9) as u8
                            },
                        ]
                    }
                })
            })
            .collect();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(7, 5, &source).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        let command = format!(
            "magick /source.png -filter {filter} -resize {width}x{height}! -depth 8 rgba:/out"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let expected: Vec<_> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        assert_eq!(actual.len(), expected.len());
        for (i, (&a, &b)) in actual.iter().zip(&expected).enumerate() {
            assert!(
                a.abs_diff(b) <= 1,
                "{name} {command}, channel {i}: {a} != {b}"
            );
        }
    }
}

#[test]
fn filtered_resize_bounds_scratch_memory_and_preserves_destination_on_error() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec("magick -size 20x20 xc:red -resize 30x30! rgba:/out")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("memory budget"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn uncached_coefficients_match_cached_pixels() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source: Vec<_> = (0..400)
        .flat_map(|i| [i as u8, (i * 17) as u8, (i * 53) as u8, (i * 29) as u8])
        .collect();
    for (width, height, target) in [(20, 20, "30x25!"), (40, 10, "30x7!")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(width, height, &source).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        for filter in [
            "point", "box", "triangle", "hermite", "catrom", "cubic", "mitchell", "lanczos2",
            "lanczos",
        ] {
            let command =
                format!("magick /source.png -filter {filter} -resize {target} -depth 8 rgba:/out");
            shell.set_limits(safe_bash_rust::ShellLimits::default());
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let cached =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            shell.set_limits(safe_bash_rust::ShellLimits {
                max_input_bytes: 4096,
                ..Default::default()
            });
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                cached,
                "{width}x{height}: {command}"
            );
        }
    }
}

#[test]
fn filtered_resize_handles_long_single_pixel_axes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (width, height) in [(65537, 1), (1, 65537)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(width, height, &[199, 101, 53, 1].repeat(65537))
                .unwrap(),
            &Default::default(),
        ))
        .unwrap();
        for (target, pixels) in [
            ("3x17!", 51),
            ("17x3!", 51),
            ("1x65537!", 65537),
            ("65537x1!", 65537),
        ] {
            let result = shell
                .exec(&format!(
                    "magick /source.png -filter lanczos -resize {target} -depth 8 rgba:/out"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                [199, 101, 53, 1].repeat(pixels)
            );
        }
    }
}
