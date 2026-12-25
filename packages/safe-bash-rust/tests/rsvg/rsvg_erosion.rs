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
fn erosion_matches_recorded_librsvg_pixels_and_identity_control() {
    let image = render(
        REGION,
        r#"<feMorphology operator="erode" radius="2"/>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    // Recorded native librsvg 2.58.0 samples from the reported 32x32 case.
    for (x, y, expected) in [
        (0, 0, [0, 0, 0, 0]),
        (8, 8, [0, 0, 0, 0]),
        (16, 16, [204, 102, 51, 255]),
        (24, 24, [0, 0, 0, 0]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    for y in 0..32 {
        for x in 0..32 {
            let expected = if (10..22).contains(&x) && (10..22).contains(&y) {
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
fn erosion_resolves_named_previous_and_source_inputs() {
    let expected = render(REGION, r#"<feMorphology radius="2"/>"#, RECT);
    for primitives in [
        r#"<feMorphology radius="1"/><feMorphology radius="1"/>"#,
        r#"<feMorphology radius="1" result="first"/><feMorphology radius="8"/><feMorphology in="first" radius="1"/>"#,
        r#"<feMorphology radius="8"/><feMorphology in="SourceGraphic" radius="2"/>"#,
    ] {
        assert_eq!(render(REGION, primitives, RECT).pixels, expected.pixels);
    }
    let alpha = render(
        REGION,
        r#"<feMorphology in="SourceAlpha" radius="2" result="alpha"/><feMorphology in="alpha" radius="0"/>"#,
        &RECT.replace("<rect ", r#"<rect fill-opacity=".5" "#),
    );
    assert_eq!(alpha.pixels[16 * 32 + 16], [0, 0, 0, 128]);
    assert_eq!(alpha.pixels[8 * 32 + 8], [0; 4]);
}

#[test]
fn erosion_scales_each_radius_in_primitive_coordinates() {
    let anisotropic = render(REGION, r#"<feMorphology radius="2 1"/>"#, RECT);
    let expected = RECT
        .replace(
            r#"x="8" y="8" width="16" height="16""#,
            r#"x="10" y="9" width="12" height="14""#,
        )
        .replace(r#" filter="url(#f)""#, "");
    assert_eq!(anisotropic.pixels, render(REGION, "", &expected).pixels);
    assert_eq!(
        anisotropic.pixels,
        render(
            &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
            r#"<feMorphology radius=".125 .0625"/>"#,
            RECT
        )
        .pixels
    );
    // librsvg 2.58.0 only returns identity when both radii are zero:
    // https://github.com/GNOME/librsvg/blob/2.58.0/rsvg/src/filters/morphology.rs
    for (radius, x, y, width, height) in [
        ("0", 8, 8, 16, 16),
        ("0 2", 8, 10, 16, 12),
        ("2 0", 10, 8, 12, 16),
        (".25", 9, 9, 14, 14),
        (".75", 9, 9, 14, 14),
        ("1.25", 10, 10, 12, 12),
    ] {
        let expected = RECT
            .replace(
                r#"x="8" y="8" width="16" height="16""#,
                &format!(r#"x="{x}" y="{y}" width="{width}" height="{height}""#),
            )
            .replace(r#" filter="url(#f)""#, "");
        assert_eq!(
            render(
                REGION,
                &format!(r#"<feMorphology radius="{radius}"/>"#),
                RECT
            )
            .pixels,
            render(REGION, "", &expected).pixels,
            "radius={radius}"
        );
    }
}

#[test]
fn erosion_honors_filter_and_primitive_regions() {
    let image = render(
        REGION,
        r#"<feMorphology radius="2" x="12" y="12" width="6" height="6"/>"#,
        RECT,
    );
    // librsvg 2.58.0 clips the input to this primitive's 12..18 subregion;
    // eroding by two leaves only 14..16 on each axis.
    assert_eq!(image.pixels[14 * 32 + 14], [204, 102, 51, 255]);
    assert_eq!(image.pixels[16 * 32 + 16], [0; 4]);
    assert_eq!(image.pixels[16 * 32 + 11], [0; 4]);
    assert_eq!(image.pixels[16 * 32 + 18], [0; 4]);
    let bounded = render(
        r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#,
        r#"<feMorphology radius="1"/>"#,
        RECT,
    );
    assert_eq!(bounded.pixels[16 * 32 + 9], [0; 4]);
    assert_eq!(bounded.pixels[16 * 32 + 10], [0; 4]);
    assert_eq!(bounded.pixels[16 * 32 + 11], [204, 102, 51, 255]);
    assert_eq!(bounded.pixels[16 * 32 + 16], [204, 102, 51, 255]);
    assert_eq!(bounded.pixels[16 * 32 + 19], [0; 4]);
    assert_eq!(bounded.pixels[16 * 32 + 20], [0; 4]);
}

#[test]
fn erosion_takes_premultiplied_channel_minima_and_bounds_huge_radii() {
    let image = render(
        REGION,
        r#"<feMorphology radius="2" color-interpolation-filters="sRGB"/>"#,
        r##"<g filter="url(#f)"><rect x="8" y="8" width="8" height="16" fill="#cc0000" fill-opacity=".5"/><rect x="16" y="8" width="8" height="16" fill="#330000"/></g>"##,
    );
    // Recorded librsvg 2.58.0 output: min(204 * .5, 51) / .5 = 102.
    assert_eq!(image.pixels[16 * 32 + 15], [102, 0, 0, 128]);
    assert_eq!(image.pixels[16 * 32 + 20], [51, 0, 0, 255]);
    let image = render(REGION, r#"<feMorphology radius="1e100"/>"#, RECT);
    assert!(image.pixels.iter().all(|p| *p == [0; 4]));
}

#[test]
fn erosion_rejects_invalid_parameters_without_replacing_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for primitive in [
        r#"<feMorphology radius="NaN"/>"#,
        r#"<feMorphology radius="1e999"/>"#,
        r#"<feMorphology radius="1 2 3"/>"#,
        r#"<feMorphology operator="unknown" radius="2"/>"#,
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            document(REGION, primitive, RECT).as_bytes(),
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
        assert_ne!(result.exit_code, 0, "{primitive}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    let primitive = r#"<feMorphology radius="2" result="a"/>"#;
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
