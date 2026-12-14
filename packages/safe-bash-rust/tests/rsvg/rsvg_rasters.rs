use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_encode,
};
use std::sync::Arc;
fn shell() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}
fn image(bytes: &[u8], mime: &str, attributes: &str) -> String {
    format!(
        r#"<image {attributes} href="data:{mime};base64,{}"/>"#,
        base64_encode(bytes)
    )
}
fn render(svg: &str) -> (Vec<u8>, terminal_png_rust::image::DecodedImage) {
    let (fs, mut shell) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf in.svg -o out.pdf && rsvg-convert -f png in.svg -o out.png")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    (
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        terminal_png_rust::png::decode(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            16 * 1024 * 1024,
        )
        .unwrap(),
    )
}
fn pixel(image: &terminal_png_rust::image::DecodedImage, x: usize, y: usize) -> [u8; 3] {
    image.pixels[y * image.width + x][..3].try_into().unwrap()
}
#[test]
fn embedded_png_keeps_alpha_top_to_bottom_orientation_and_following_paint() {
    let png = terminal_png_rust::png::encode(
        2,
        2,
        &[
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 0, 0,
        ],
    )
    .unwrap();
    let svg = format!(
        r#"<svg width="60" height="60"><rect width="60" height="60" fill="white"/>{}<rect x="50" y="50" width="10" height="10" fill="black"/></svg>"#,
        image(
            &png,
            "image/png",
            r#"x="10" y="10" width="40" height="40" preserveAspectRatio="none""#
        )
    );
    let (pdf, ppm) = render(&svg);
    assert!(String::from_utf8_lossy(&pdf).contains("/SMask"));
    for (x, y, expected) in [
        (15, 15, [255, 0, 0]),
        (45, 15, [127, 255, 127]),
        (15, 45, [0, 0, 255]),
        (45, 45, [255, 255, 255]),
        (55, 55, [0, 0, 0]),
    ] {
        let actual = pixel(&ppm, x, y);
        assert!(
            actual
                .into_iter()
                .zip(expected)
                .all(|(a, b)| a.abs_diff(b) <= 1),
            "({x},{y}): {actual:?} vs {expected:?}"
        );
    }
}
#[test]
fn raster_images_use_aspect_ratio_auto_size_clips_and_nested_svg_documents() {
    let png = terminal_png_rust::png::encode(20, 10, &[40, 80, 120, 255].repeat(200)).unwrap();
    let picture = image(&png, "image/png", r#"x="10" y="10" width="40""#);
    let inner = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><defs><clipPath id="clip"><rect x="20" width="20" height="40"/></clipPath></defs><g clip-path="url(#clip)">{picture}</g></svg>"##
    );
    let svg = format!(
        r#"<svg width="60" height="40"><rect width="60" height="40" fill="white"/>{}</svg>"#,
        image(
            inner.as_bytes(),
            "image/svg+xml",
            r#"width="60" height="40""#
        )
    );
    let (_, actual) = render(&svg);
    let (_, expected) = render(
        r##"<svg width="60" height="40"><rect width="60" height="40" fill="white"/><rect x="20" y="10" width="20" height="20" fill="#285078"/></svg>"##,
    );
    assert_eq!(actual.width, expected.width);
    assert_eq!(actual.height, expected.height);
    assert!(actual.pixels == expected.pixels);
}

// Original libpng contrib/pngsuite fixtures, revision
// 0fdef309cc33a24081943c2ae4096950426e0216. Permission and source
// assertions are retained in fixtures/pngsuite/README.
#[test]
fn pngsuite_keeps_every_color_type_depth_interlace_and_transparency_sample() {
    for (name, bytes) in [
        (
            "basn0g01.png",
            include_bytes!("../fixtures/pngsuite/basn0g01.png").as_slice(),
        ),
        (
            "basn0g02.png",
            include_bytes!("../fixtures/pngsuite/basn0g02.png").as_slice(),
        ),
        (
            "basn0g04.png",
            include_bytes!("../fixtures/pngsuite/basn0g04.png").as_slice(),
        ),
        (
            "basn0g08.png",
            include_bytes!("../fixtures/pngsuite/basn0g08.png").as_slice(),
        ),
        (
            "basn0g16.png",
            include_bytes!("../fixtures/pngsuite/basn0g16.png").as_slice(),
        ),
        (
            "basn2c08.png",
            include_bytes!("../fixtures/pngsuite/basn2c08.png").as_slice(),
        ),
        (
            "basn2c16.png",
            include_bytes!("../fixtures/pngsuite/basn2c16.png").as_slice(),
        ),
        (
            "basn3p01.png",
            include_bytes!("../fixtures/pngsuite/basn3p01.png").as_slice(),
        ),
        (
            "basn3p02.png",
            include_bytes!("../fixtures/pngsuite/basn3p02.png").as_slice(),
        ),
        (
            "basn3p04.png",
            include_bytes!("../fixtures/pngsuite/basn3p04.png").as_slice(),
        ),
        (
            "basn3p08.png",
            include_bytes!("../fixtures/pngsuite/basn3p08.png").as_slice(),
        ),
        (
            "basn4a08.png",
            include_bytes!("../fixtures/pngsuite/basn4a08.png").as_slice(),
        ),
        (
            "basn4a16.png",
            include_bytes!("../fixtures/pngsuite/basn4a16.png").as_slice(),
        ),
        (
            "basn6a08.png",
            include_bytes!("../fixtures/pngsuite/basn6a08.png").as_slice(),
        ),
        (
            "basn6a16.png",
            include_bytes!("../fixtures/pngsuite/basn6a16.png").as_slice(),
        ),
        (
            "ftbbn0g01.png",
            include_bytes!("../fixtures/pngsuite/ftbbn0g01.png").as_slice(),
        ),
        (
            "ftbbn0g02.png",
            include_bytes!("../fixtures/pngsuite/ftbbn0g02.png").as_slice(),
        ),
        (
            "ftbbn0g04.png",
            include_bytes!("../fixtures/pngsuite/ftbbn0g04.png").as_slice(),
        ),
        (
            "ftbbn2c16.png",
            include_bytes!("../fixtures/pngsuite/ftbbn2c16.png").as_slice(),
        ),
        (
            "ftbbn3p08.png",
            include_bytes!("../fixtures/pngsuite/ftbbn3p08.png").as_slice(),
        ),
        (
            "ftbgn2c16.png",
            include_bytes!("../fixtures/pngsuite/ftbgn2c16.png").as_slice(),
        ),
        (
            "ftbgn3p08.png",
            include_bytes!("../fixtures/pngsuite/ftbgn3p08.png").as_slice(),
        ),
        (
            "ftbrn2c08.png",
            include_bytes!("../fixtures/pngsuite/ftbrn2c08.png").as_slice(),
        ),
        (
            "ftbwn0g16.png",
            include_bytes!("../fixtures/pngsuite/ftbwn0g16.png").as_slice(),
        ),
        (
            "ftbwn3p08.png",
            include_bytes!("../fixtures/pngsuite/ftbwn3p08.png").as_slice(),
        ),
        (
            "ftbyn3p08.png",
            include_bytes!("../fixtures/pngsuite/ftbyn3p08.png").as_slice(),
        ),
        (
            "ftp0n0g08.png",
            include_bytes!("../fixtures/pngsuite/ftp0n0g08.png").as_slice(),
        ),
        (
            "ftp0n2c08.png",
            include_bytes!("../fixtures/pngsuite/ftp0n2c08.png").as_slice(),
        ),
        (
            "ftp0n3p08.png",
            include_bytes!("../fixtures/pngsuite/ftp0n3p08.png").as_slice(),
        ),
        (
            "ftp1n3p08.png",
            include_bytes!("../fixtures/pngsuite/ftp1n3p08.png").as_slice(),
        ),
        (
            "ibasn0g08.png",
            include_bytes!("../fixtures/pngsuite/ibasn0g08.png").as_slice(),
        ),
        (
            "ibasn0g16.png",
            include_bytes!("../fixtures/pngsuite/ibasn0g16.png").as_slice(),
        ),
        (
            "ibasn2c08.png",
            include_bytes!("../fixtures/pngsuite/ibasn2c08.png").as_slice(),
        ),
        (
            "ibasn2c16.png",
            include_bytes!("../fixtures/pngsuite/ibasn2c16.png").as_slice(),
        ),
        (
            "ibasn3p08.png",
            include_bytes!("../fixtures/pngsuite/ibasn3p08.png").as_slice(),
        ),
        (
            "ibasn4a08.png",
            include_bytes!("../fixtures/pngsuite/ibasn4a08.png").as_slice(),
        ),
        (
            "ibasn4a16.png",
            include_bytes!("../fixtures/pngsuite/ibasn4a16.png").as_slice(),
        ),
        (
            "ibasn6a08.png",
            include_bytes!("../fixtures/pngsuite/ibasn6a08.png").as_slice(),
        ),
        (
            "ibasn6a16.png",
            include_bytes!("../fixtures/pngsuite/ibasn6a16.png").as_slice(),
        ),
        (
            "iftbbn2c16.png",
            include_bytes!("../fixtures/pngsuite/iftbbn2c16.png").as_slice(),
        ),
        (
            "iftbbn3p08.png",
            include_bytes!("../fixtures/pngsuite/iftbbn3p08.png").as_slice(),
        ),
        (
            "iftbgn2c16.png",
            include_bytes!("../fixtures/pngsuite/iftbgn2c16.png").as_slice(),
        ),
        (
            "iftbgn3p08.png",
            include_bytes!("../fixtures/pngsuite/iftbgn3p08.png").as_slice(),
        ),
        (
            "iftbrn2c08.png",
            include_bytes!("../fixtures/pngsuite/iftbrn2c08.png").as_slice(),
        ),
        (
            "iftbwn0g16.png",
            include_bytes!("../fixtures/pngsuite/iftbwn0g16.png").as_slice(),
        ),
        (
            "iftbwn3p08.png",
            include_bytes!("../fixtures/pngsuite/iftbwn3p08.png").as_slice(),
        ),
        (
            "iftbyn3p08.png",
            include_bytes!("../fixtures/pngsuite/iftbyn3p08.png").as_slice(),
        ),
        (
            "iftp0n0g08.png",
            include_bytes!("../fixtures/pngsuite/iftp0n0g08.png").as_slice(),
        ),
        (
            "iftp0n2c08.png",
            include_bytes!("../fixtures/pngsuite/iftp0n2c08.png").as_slice(),
        ),
        (
            "iftp0n3p08.png",
            include_bytes!("../fixtures/pngsuite/iftp0n3p08.png").as_slice(),
        ),
        (
            "iftp1n3p08.png",
            include_bytes!("../fixtures/pngsuite/iftp1n3p08.png").as_slice(),
        ),
    ] {
        let original = terminal_png_rust::png::decode_srgb(bytes, 1024 * 1024).unwrap();
        let svg = format!(
            r#"<svg width="{}" height="{}"><rect width="100%" height="100%" fill="white"/>{}</svg>"#,
            original.width,
            original.height,
            image(bytes, "image/png", "")
        );
        let (_, rendered) = render(&svg);
        for (i, rgba) in original.pixels.iter().enumerate() {
            let actual = pixel(&rendered, i % original.width, i / original.width);
            for c in 0..3 {
                let expected = ((u32::from(rgba[c]) * u32::from(rgba[3])
                    + 255 * (255 - u32::from(rgba[3]))
                    + 127)
                    / 255) as u8;
                assert!(
                    actual[c].abs_diff(expected) <= 1,
                    "{name} pixel {i} channel {c}: {} vs {expected}",
                    actual[c]
                );
            }
        }
    }
}
#[test]
fn invalid_or_excessive_raster_images_preserve_the_destination() {
    let (fs, mut shell) = shell();
    for bytes in [
        b"\x89PNG\r\n\x1a\n".as_slice(),
        b"\xff\xd8\xff\xd9".as_slice(),
        b"not an image".as_slice(),
        // Unsupported containers cannot fall through to placeholder pixels,
        // even when the data URL claims a supported MIME type.
        b"\0\0\0\x18ftypavif\0\0\0\0avifmif1".as_slice(),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            format!(
                r#"<svg width="20" height="20">{}</svg>"#,
                image(bytes, "image/png", r#"width="20" height="20""#)
            )
            .as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    let png = terminal_png_rust::png::encode(64, 64, &[10, 20, 30, 255].repeat(4096)).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!(
            r#"<svg width="20" height="20">{}</svg>"#,
            image(&png, "image/png", r#"width="20" height="20""#)
        )
        .as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 16_384,
        ..Default::default()
    });
    let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"original"
    );
}

// WPT css-images orientation source/reference pairs, revision
// 974ca79a79f9060defc1fa447970e6a65ef50882; fixtures/LICENSE.wpt.
#[test]
fn exif_jpeg_rotations_and_mirrors_match_the_upstream_pre_rotated_images() {
    for (name, source, reference) in [
        (
            "exif-orientation-1-ul.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-1-ul.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-1-ul-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-2-ur.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-2-ur.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-2-ur-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-3-lr.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-3-lr.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-3-lr-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-4-lol.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-4-lol.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-4-lol-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-5-lu.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-5-lu.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-5-lu-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-6-ru.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-6-ru.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-6-ru-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-7-rl.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-7-rl.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-7-rl-pre-rotated.jpg")
                .as_slice(),
        ),
        (
            "exif-orientation-8-llo.jpg",
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-8-llo.jpg").as_slice(),
            include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-8-llo-pre-rotated.jpg")
                .as_slice(),
        ),
    ] {
        let expected = terminal_png_rust::jpeg::decode(reference, 4 * 1024 * 1024).unwrap();
        let svg = format!(
            r#"<svg width="{}" height="{}">{}</svg>"#,
            expected.width,
            expected.height,
            image(source, "image/jpeg", "")
        );
        let (_, actual) = render(&svg);
        let mut compared = 0;
        for y in 2..expected.height - 2 {
            for x in 2..expected.width - 2 {
                let color = expected.pixels[y * expected.width + x];
                if (y - 2..=y + 2).any(|yy| {
                    (x - 2..=x + 2).any(|xx| expected.pixels[yy * expected.width + xx] != color)
                }) {
                    continue;
                }
                compared += 1;
                let rendered = pixel(&actual, x, y);
                assert!(
                    rendered
                        .iter()
                        .zip(color)
                        .take(3)
                        .all(|(&a, b)| a.abs_diff(b) <= 4),
                    "{name} ({x},{y}): {rendered:?} vs {color:?}"
                );
            }
        }
        assert!(compared > 100, "{name}: {compared}");
    }
}

#[test]
fn enlarged_transparent_images_interpolate_premultiplied_colors() {
    let png = terminal_png_rust::png::encode(
        2,
        2,
        &[
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 0, 0,
        ],
    )
    .unwrap();
    let svg = format!(
        r#"<svg width="60" height="60"><rect width="60" height="60" fill="white"/>{}</svg>"#,
        image(&png, "image/png", r#"x="10" y="10" width="40" height="40""#)
    );
    let (_, rendered) = render(&svg);
    // Each destination pixel center maps between the four texel centers.
    // Interpolate premultiplied RGBA, then composite against white. Checking
    // the whole image also catches orientation, edge clamping and alpha fringes.
    let samples = [
        [255., 0., 0., 255.],
        [0., 128., 0., 128.],
        [0., 0., 255., 255.],
        [0., 0., 0., 0.],
    ];
    for y in 10..50 {
        for x in 10..50 {
            let u = ((x as f64 + 0.5 - 10.) / 20. - 0.5).clamp(0., 1.);
            let v = ((y as f64 + 0.5 - 10.) / 20. - 0.5).clamp(0., 1.);
            let weights = [(1. - u) * (1. - v), u * (1. - v), (1. - u) * v, u * v];
            let blended: [f64; 4] =
                std::array::from_fn(|c| samples.iter().zip(weights).map(|(p, w)| p[c] * w).sum());
            let actual = pixel(&rendered, x, y);
            for c in 0..3 {
                let expected = (blended[c] + 255. - blended[3]).round() as u8;
                assert!(
                    actual[c].abs_diff(expected) <= 3,
                    "({x},{y}) channel {c}: {} vs {expected}",
                    actual[c]
                );
            }
        }
    }
}

#[test]
fn embedded_gif_bmp_and_tiff_preserve_visible_pixels() {
    for (mime, bytes, png) in [
        (
            "image/gif",
            include_bytes!("../../../terminal-png-rust/tests/fixtures/gif/animation-first.gif")
                .as_slice(),
            include_bytes!("../../../terminal-png-rust/tests/fixtures/gif/animation-first.png")
                .as_slice(),
        ),
        (
            "image/bmp",
            include_bytes!("../fixtures/html-images/pixel.bmp").as_slice(),
            include_bytes!("../fixtures/html-images/pixel.bmp").as_slice(),
        ),
        (
            "image/tiff",
            include_bytes!("../../../terminal-png-rust/tests/fixtures/tiff/tiff-rgb-tiff_lzw.tiff")
                .as_slice(),
            include_bytes!(
                "../../../terminal-png-rust/tests/fixtures/tiff/tiff-rgb-tiff_lzw-reference.png"
            )
            .as_slice(),
        ),
    ] {
        let expected = if mime == "image/bmp" {
            terminal_png_rust::bmp::decode(png, 1024 * 1024).unwrap()
        } else {
            terminal_png_rust::png::decode(png, 1024 * 1024).unwrap()
        };
        let (_, actual) = render(&format!(
            r#"<svg width="{}" height="{}"><rect width="100%" height="100%" fill="white"/>{}</svg>"#,
            expected.width,
            expected.height,
            image(bytes, mime, "")
        ));
        assert_eq!(
            (actual.width, actual.height),
            (expected.width, expected.height)
        );
        for (i, p) in expected.pixels.iter().enumerate() {
            for c in 0..3 {
                let composed =
                    ((u32::from(p[c]) * u32::from(p[3]) + 255 * (255 - u32::from(p[3])) + 127)
                        / 255) as u8;
                assert!(
                    actual.pixels[i][c].abs_diff(composed) <= 1,
                    "{mime} pixel {i} channel {c}: {} vs {composed}",
                    actual.pixels[i][c]
                );
            }
        }
    }
}

#[test]
fn embedded_lossless_webp_uses_real_codec_pixels() {
    // Original Pillow/libwebp control from the shared WebP decoder tests.
    let bytes = [
        82, 73, 70, 70, 34, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76, 22, 0, 0, 0, 47, 7, 64, 1, 0,
        7, 80, 148, 154, 23, 170, 255, 1, 128, 32, 252, 111, 155, 136, 232, 127, 8,
    ];
    let (_, actual) = render(&format!(
        r#"<svg width="8" height="6">{}</svg>"#,
        image(&bytes, "image/webp", "")
    ));
    assert_eq!(actual.pixels, vec![[230, 40, 80, 255]; 48]);
}
