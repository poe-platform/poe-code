use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_undithered_posterize_quantizes_selected_alpha() {
    let fs = MemoryVfs::new();
    // ImageMagick 7.1.2-38 Q16-HDRI: [100, 150, 200, 160] becomes
    // [85, 170, 170, 170] with +dither -posterize 4 -depth 8 rgba:-.
    let png = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 72, 153, 118, 98, 1,
        0, 5, 135, 2, 99, 97, 219, 212, 175, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/sample.png",
        &png,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, expected) in [
        ("-channel RGB -posterize 4", "55aaaaa0\n"),
        ("-colors 4", "55aaaaa0\n"),
        ("-channel RGB -posterize bad", "000000a0\n"),
        ("-posterize 256", "6496c8a0\n"),
        ("-posterize 4", "55aaaaaa\n"),
        ("-posterize 3", "8080ff80\n"),
        ("-channel RGBA -posterize 4", "55aaaaaa\n"),
        ("-channel A -posterize 4", "6496c8aa\n"),
        ("-channel R -posterize 4", "5596c8a0\n"),
        ("-channel RGB +channel -posterize 4", "55aaaaaa\n"),
        ("-posterize 4 -channel RGB", "55aaaaaa\n"),
        ("-alpha off -posterize 4", "55aaaaff\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick sample.png +dither {options} -depth 8 rgba:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

use terminal_png_rust::png;

#[test]
fn posterize_uses_default_dithering_and_preserves_disabled_control() {
    // Recorded ImageMagick 7.1.2-38 Q16-HDRI RGBA8 output.
    // Source archive SHA-256:
    // 87b7fa4c3190143d77acf1ecf0006f2ac8b492bccbab018f7189ed0cc82e1605.
    let input = png::encode(4, 1, &[127, 127, 127, 255].repeat(4)).unwrap();
    for (options, expected) in [
        ("+dither -posterize 4", [85, 85, 85, 85]),
        ("-posterize 4", [85, 85, 85, 170]),
        ("-dither None -posterize 4", [85, 85, 85, 85]),
        ("+dither -dither Riemersma -posterize 4", [85, 85, 85, 170]),
        ("-posterize 4 +dither", [85, 85, 85, 170]),
        ("+dither -posterize 4 -dither Riemersma", [85, 85, 85, 85]),
        ("-posterize 16", [119, 119, 119, 119]),
        ("-posterize 17", [128, 128, 128, 128]),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("magick /in.png {options} -depth 8 rgba:/out.rgba"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let pixels = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.rgba",
            &Default::default(),
        ))
        .unwrap();
        let expected: Vec<u8> = expected.into_iter().flat_map(|v| [v, v, v, 255]).collect();
        assert_eq!(pixels, expected, "{options}");
    }
}

#[test]
fn posterize_carries_errors_in_hilbert_order_across_rectangular_images() {
    // Same pinned native reference; samples are in raster order.
    for (width, height, samples) in [
        (1, 4, vec![85, 85, 85, 170]),
        (3, 2, vec![85, 85, 170, 170, 85, 170]),
        (2, 3, vec![85, 85, 170, 85, 170, 170]),
        (
            4,
            4,
            vec![
                85, 85, 170, 170, 170, 85, 85, 170, 170, 170, 170, 170, 170, 85, 170, 170,
            ],
        ),
        (
            17,
            1,
            vec![
                85, 85, 85, 170, 170, 170, 85, 170, 170, 170, 170, 170, 170, 85, 170, 170, 170,
            ],
        ),
        (
            1,
            17,
            vec![
                85, 85, 85, 170, 170, 170, 85, 170, 170, 170, 170, 170, 170, 85, 170, 170, 170,
            ],
        ),
    ] {
        let input =
            png::encode(width, height, &[127, 127, 127, 255].repeat(samples.len())).unwrap();
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("magick /in.png -posterize 4 -depth 8 rgba:/out.rgba")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{width}x{height}: {result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
        let pixels = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.rgba",
            &Default::default(),
        ))
        .unwrap();
        let expected: Vec<u8> = samples.into_iter().flat_map(|v| [v, v, v, 255]).collect();
        assert_eq!(pixels, expected, "{width}x{height}");
    }
}

#[test]
fn posterize_diffuses_each_color_channel_independently() {
    // Same pinned native reference, with different RGB error histories.
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = png::encode(3, 2, &[120, 127, 130, 255].repeat(6)).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("magick /in.png -posterize 4 -depth 8 rgba:/out.rgba")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.is_empty(), "{result:?}");
    assert!(!result.used_typescript_bridge);
    let pixels = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/out.rgba",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        pixels,
        [
            85, 85, 170, 255, 85, 85, 170, 255, 85, 170, 170, 255, 85, 170, 170, 255, 85, 85, 170,
            255, 85, 170, 170, 255,
        ]
    );
}
