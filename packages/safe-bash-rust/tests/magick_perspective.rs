use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn render(pixels: &[u8], width: u32, height: u32, options: &str) -> Vec<u8> {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.png",
        &terminal_png_rust::png::encode(width, height, pixels).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let command = format!("magick /source.png {options} -depth 8 rgba:/out");
    let result = shell.exec(&command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap()
}

#[test]
fn identity_projection_preserves_pixels_and_every_alpha() {
    let pixels: Vec<_> = (0..=255).flat_map(|alpha| [73, 129, 237, alpha]).collect();
    for interpolation in ["Bilinear", "NearestNeighbor"] {
        assert_eq!(
            render(
                &pixels,
                16,
                16,
                &format!(
                    "-virtual-pixel transparent -filter point -interpolate {interpolation} -distort PerspectiveProjection '1,0,0,0,1,0,0,0'"
                )
            ),
            pixels
        );
    }
}

#[test]
fn fractional_translation_matches_native_bilinear_pixels() {
    let source: Vec<_> = (0..3)
        .flat_map(|y| (0..5).flat_map(move |x| [x * 40, y * 70, 55, 255]))
        .collect();
    // Native ImageMagick 7.1.2-36, Q16-HDRI, -filter Point -interpolate Bilinear.
    let expected = [
        [0, 0, 55, 96],
        [30, 0, 55, 128],
        [70, 0, 55, 128],
        [110, 0, 55, 128],
        [150, 0, 55, 128],
        [0, 35, 55, 191],
        [30, 35, 55, 255],
        [70, 35, 55, 255],
        [110, 35, 55, 255],
        [150, 35, 55, 255],
        [0, 105, 55, 191],
        [30, 105, 55, 255],
        [70, 105, 55, 255],
        [110, 105, 55, 255],
        [150, 105, 55, 255],
    ]
    .concat();
    assert_eq!(
        render(
            &source,
            5,
            3,
            "-virtual-pixel transparent -filter point -interpolate bilinear -distort PerspectiveProjection '1,0,0.25,0,1,0.5,0,0'"
        ),
        expected
    );
}

#[test]
fn projective_coordinates_match_native_centered_samples() {
    let source: Vec<_> = (0..3)
        .flat_map(|y| (0..5).flat_map(move |x| [x * 40, y * 70, 55, 255]))
        .collect();
    for (method, expected) in [
        (
            "NearestNeighbor",
            [
                [0, 0, 55, 255],
                [40, 0, 55, 255],
                [120, 0, 55, 255],
                [0; 4],
                [0; 4],
                [0, 140, 55, 255],
                [80, 140, 55, 255],
                [160, 140, 55, 255],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
            ],
        ),
        (
            "Bilinear",
            [
                [3, 5, 55, 255],
                [57, 10, 55, 255],
                [128, 17, 55, 255],
                [0; 4],
                [0; 4],
                [8, 110, 55, 255],
                [76, 133, 55, 255],
                [160, 140, 55, 121],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
                [0; 4],
            ],
        ),
    ] {
        let actual = render(
            &source,
            5,
            3,
            &format!(
                "-virtual-pixel transparent -filter point -interpolate {method} -distort PerspectiveProjection '1,0,0,0,1,0,0.1,0.15'"
            ),
        );
        for (i, (a, b)) in actual.iter().zip(expected.concat()).enumerate() {
            assert!(a.abs_diff(b) <= 1, "{method}, channel {i}: {a} != {b}");
        }
    }
}

#[test]
fn projection_rejects_invalid_and_singular_matrices_without_writing() {
    for options in [
        "-distort PerspectiveProjection '1,0,0'",
        "-distort PerspectiveProjection '1,0,0,0,1,0,0,NaN'",
        "-distort PerspectiveProjection '1,0,0,0,inf,0,0,0'",
        "-distort PerspectiveProjection '1,2,3,2,4,6,0,0'",
        "-distort PerspectiveProjection '1,0,0,0,1,0,0,0,7'",
        "-distort Unknown '1,0,0,0,1,0,0,0'",
        "-virtual-pixel unknown -distort PerspectiveProjection '1,0,0,0,1,0,0,0'",
        "-interpolate unknown -distort PerspectiveProjection '1,0,0,0,1,0,0,0'",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(1, 1, &[20, 30, 40, 255]).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "magick /source.png -filter point {options} /out.png"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}");
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err(),
            "{options}"
        );
    }
}

#[test]
fn interpolation_ignores_hidden_colors_and_handles_one_pixel_axes() {
    assert_eq!(
        render(
            &[255, 0, 0, 0, 0, 40, 200, 128],
            2,
            1,
            "-virtual-pixel transparent -filter point -distort PerspectiveProjection '1,0,0.5,0,1,0,0,0'"
        ),
        [0, 0, 0, 0, 0, 40, 200, 64]
    );
    for (width, height) in [(1, 1), (1, 7), (7, 1)] {
        let pixels = [20, 90, 180, 173].repeat((width * height) as usize);
        assert_eq!(
            render(
                &pixels,
                width,
                height,
                "-virtual-pixel edge -filter point -distort PerspectiveProjection '1,0,-12.25,0,1,4.5,0,0'"
            ),
            pixels
        );
    }
}

#[test]
fn virtual_pixels_and_operation_settings_follow_command_order() {
    let source = [30, 60, 90, 255, 100, 130, 160, 255, 170, 200, 230, 255];
    assert_eq!(
        render(
            &source,
            3,
            1,
            "-filter point -distort PerspectiveProjection '1,0,1,0,1,0,0,0'"
        ),
        [30, 60, 90, 255, 30, 60, 90, 255, 100, 130, 160, 255]
    );
    assert_eq!(
        render(
            &source,
            3,
            1,
            "-filter point -background '#12345680' -virtual-pixel background -distort PerspectiveProjection '1,0,1,0,1,0,0,0' -background red -virtual-pixel edge -flop"
        ),
        [100, 130, 160, 255, 30, 60, 90, 255, 18, 52, 86, 128]
    );
    assert_eq!(
        render(
            &source,
            3,
            1,
            "-filter point -virtual-pixel transparent -distort PerspectiveProjection '1,0,1,0,1,0,0,0' -distort PerspectiveProjection '1,0,1,0,1,0,0,0'"
        ),
        [0, 0, 0, 0, 0, 0, 0, 0, 30, 60, 90, 255]
    );
    assert_eq!(
        render(
            &source,
            3,
            1,
            "-filter point -distort PerspectiveProjection '-1,0,3,0,1,0,0,0'"
        ),
        [170, 200, 230, 255, 100, 130, 160, 255, 30, 60, 90, 255]
    );
}

#[test]
fn unsupported_sampling_and_horizons_preserve_existing_output() {
    for options in [
        "-filter point +distort PerspectiveProjection '1,0,0,0,1,0,0,0'",
        "-filter Lanczos -distort PerspectiveProjection '1,0,0,0,1,0,0,0'",
        "-filter point -distort PerspectiveProjection '1,0,0,0,1,0,0.5,0'",
        "-filter point -distort PerspectiveProjection '1e-308,0,0,0,1e-308,0,0,0'",
        "-virtual-pixel",
        "-interpolate",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(3, 1, &[20, 30, 40, 255].repeat(3)).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"keep original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "magick /source.png -filter point {options} /out.png"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"keep original",
            "{options}"
        );
    }
}

#[test]
fn perspective_honors_the_decoded_pixel_budget() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.png",
        &terminal_png_rust::png::encode(64, 64, &[31, 73, 179, 255].repeat(64 * 64)).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.png",
        b"keep original",
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let result = shell.exec("magick /source.png -filter Point -distort PerspectiveProjection '1,0,0,0,1,0,0,0' /out.png").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        b"keep original"
    );
}

#[test]
fn colored_virtual_pixels_remain_colored_after_grayscale_input() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.png",
        &terminal_png_rust::png::encode(1, 1, &[80, 80, 80, 127]).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("magick /source.png -colorspace Gray /gray.png; magick /gray.png -filter Point -background '#12345680' -virtual-pixel background -distort PerspectiveProjection '1,0,2,0,1,0,0,0' -brightness-contrast 0x0 -depth 8 rgba:/out").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        [18, 52, 86, 128]
    );
}
