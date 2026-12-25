use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const REGION: &str = r#"x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse""#;
const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

fn document(filter: &str, primitives: &str, target: &str) -> String {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><defs><filter id="f" {filter}>{primitives}</filter></defs>{target}</svg>"#
    )
}

fn render(filter: &str, primitives: &str, target: &str) -> terminal_png_rust::image::DecodedImage {
    let fs = Arc::new(MemoryVfs::new());
    let source = document(filter, primitives, target);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{source}"
    );
    assert!(!result.used_typescript_bridge);
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap()
}

#[test]
fn dilation_matches_recorded_librsvg_pixels_and_identity_control() {
    let image = render(
        REGION,
        r#"<feMorphology operator="dilate" radius="2"/>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    // Recorded native librsvg 2.58.0 samples from the reported 32x32 case.
    for (x, y, expected) in [
        (0, 0, [0, 0, 0, 0]),
        (8, 8, [204, 102, 51, 255]),
        (16, 16, [204, 102, 51, 255]),
        (24, 24, [204, 102, 51, 255]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    for y in 0..32 {
        for x in 0..32 {
            let expected = if (6..26).contains(&x) && (6..26).contains(&y) {
                [204, 102, 51, 255]
            } else {
                [0; 4]
            };
            assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
        }
    }
    let identity = render(REGION, r#"<feGaussianBlur stdDeviation="0"/>"#, RECT);
    assert_eq!(identity.pixels[8 * 32 + 8], [204, 102, 51, 255]);
    assert_eq!(identity.pixels[24 * 32 + 24], [0; 4]);
}

#[test]
fn dilation_resolves_named_previous_and_builtin_inputs() {
    let expected = render(
        REGION,
        r#"<feMorphology operator="dilate" radius="3"/>"#,
        RECT,
    );
    for primitives in [
        r#"<feMorphology operator="dilate" radius="1"/><feMorphology operator="dilate" radius="2"/>"#,
        r#"<feMorphology operator="dilate" radius="1" result="a"/><feMorphology operator="dilate" radius="8"/><feMorphology operator="dilate" in="a" radius="2"/>"#,
        r#"<feMorphology operator="dilate" radius="8"/><feMorphology operator="dilate" in="SourceGraphic" radius="3"/>"#,
        r#"<feMorphology operator="dilate" radius="1" result="a"/><feMorphology operator="dilate" radius="1" result="a"/><feMorphology operator="dilate" in="a" radius="1"/>"#,
        r#"<feMorphology operator="dilate" radius="1"/><feMorphology operator="dilate" in="missing" radius="2"/>"#,
    ] {
        assert_eq!(
            render(REGION, primitives, RECT).pixels,
            expected.pixels,
            "{primitives}"
        );
    }
    let alpha = render(
        REGION,
        r#"<feMorphology operator="dilate" in="SourceAlpha" radius="2" result="a"/><feMorphology operator="dilate" in="a" radius="1"/>"#,
        &RECT.replace("<rect ", "<rect fill-opacity=\".5\" "),
    );
    assert_eq!(alpha.pixels[5 * 32 + 5], [0, 0, 0, 128]);
    assert_eq!(alpha.pixels[4 * 32 + 4], [0; 4]);
}

#[test]
fn dilation_uses_units_subregions_transforms_and_opacity() {
    let primitives = r#"<feMorphology operator="dilate" radius="2 1"/>"#;
    let expected = render(REGION, primitives, RECT);
    assert_eq!(
        render(
            &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
            r#"<feMorphology operator="dilate" radius=".125 .0625"/>"#,
            RECT
        )
        .pixels,
        expected.pixels
    );
    assert_eq!(expected.pixels[7 * 32 + 6], [204, 102, 51, 255]);
    assert_eq!(expected.pixels[6 * 32 + 6], [0; 4]);
    for (radius, left, top) in [("2 0", 6, 8), ("0 2", 8, 6)] {
        let image = render(
            REGION,
            &format!(r#"<feMorphology operator="dilate" radius="{radius}"/>"#),
            RECT,
        );
        assert_eq!(image.pixels[top * 32 + left], [204, 102, 51, 255]);
        assert_eq!(image.pixels[(top - 1) * 32 + left], [0; 4]);
        assert_eq!(image.pixels[top * 32 + left - 1], [0; 4]);
    }
    let clipped = render(
        REGION,
        r#"<feMorphology operator="dilate" radius="2" x="10" y="10" width="4" height="4"/><feMorphology operator="dilate" radius="1"/>"#,
        RECT,
    );
    assert_eq!(clipped.pixels[10 * 32 + 10], [204, 102, 51, 255]);
    assert_eq!(clipped.pixels[10 * 32 + 9], [0; 4]);
    assert_eq!(clipped.pixels[14 * 32 + 14], [0; 4]);
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let transformed = render(REGION, primitives, &target);
    assert_eq!(transformed.pixels[11 * 32 + 8], [204, 102, 51, 128]);
    assert_eq!(transformed.pixels[16 * 32 + 22], [0; 4]);
    let region = r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#;
    let image = render(
        region,
        r#"<feMorphology operator="dilate" radius="2"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[10 * 32 + 10], [204, 102, 51, 255]);
    assert_eq!(image.pixels[9 * 32 + 9], [0; 4]);
    assert_eq!(image.pixels[20 * 32 + 20], [0; 4]);
}

#[test]
fn dilation_takes_premultiplied_srgb_channel_maxima_like_librsvg() {
    let target = r##"<g filter="url(#f)"><rect x="8" y="8" width="8" height="16" fill="red" fill-opacity=".5"/><rect x="16" y="8" width="8" height="16" fill="blue"/></g>"##;
    for space in ["sRGB", "linearRGB"] {
        let image = render(
            REGION,
            &format!(
                r#"<feMorphology operator="dilate" radius="2" color-interpolation-filters="{space}"/>"#
            ),
            target,
        );
        assert_eq!(image.pixels[16 * 32 + 15], [128, 0, 255, 255]);
    }
}

#[test]
fn dilation_rounds_fractional_radii_outward_on_the_filter_pixel_grid() {
    for (radius, x, width) in [(".25", 7, 18), (".75", 7, 18), ("1.25", 6, 20)] {
        let image = render(
            REGION,
            &format!(r#"<feMorphology operator="dilate" radius="{radius}"/>"#),
            RECT,
        );
        let expected = RECT
            .replace(
                r#"x="8" y="8" width="16" height="16""#,
                &format!(r#"x="{x}" y="{x}" width="{width}" height="{width}""#),
            )
            .replace(r#" filter="url(#f)""#, "");
        assert_eq!(
            image.pixels,
            render(REGION, "", &expected).pixels,
            "radius={radius}"
        );
    }
}

#[test]
fn dilation_rejects_invalid_parameters_and_bounds_extreme_radii_and_chains() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for attrs in [
        r#"radius="-1""#,
        r#"radius="NaN""#,
        r#"radius="1e999""#,
        r#"radius="1 2 3""#,
        r#"width="-1""#,
        r#"in="BackgroundImage""#,
    ] {
        let source = document(
            REGION,
            &format!(r#"<feMorphology operator="dilate" {attrs}/>"#),
            RECT,
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
        assert_ne!(result.exit_code, 0, "{attrs}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    let huge = render(
        REGION,
        r#"<feMorphology operator="dilate" radius="1e100"/>"#,
        RECT,
    );
    assert!(huge.pixels.iter().all(|p| *p == [204, 102, 51, 255]));
    let identity = render(REGION, r#"<feGaussianBlur stdDeviation="0"/>"#, RECT);
    assert_eq!(
        render(
            REGION,
            r#"<feMorphology operator="dilate" radius="0"/>"#,
            RECT
        )
        .pixels,
        identity.pixels
    );
    let primitive = r#"<feMorphology operator="dilate" radius="2"/>"#;
    assert!(
        safe_bash_rust::document::svg_pages_to_pdf(
            [Ok(document(REGION, primitive, RECT))],
            2 * 1024 * 1024
        )
        .is_ok()
    );
    assert!(
        safe_bash_rust::document::svg_pages_to_pdf(
            [Ok(document(REGION, &primitive.repeat(100), RECT))],
            2 * 1024 * 1024
        )
        .is_err()
    );
}
