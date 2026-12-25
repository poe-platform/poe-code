use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(filter: &str, primitives: &str, target: &str) -> terminal_png_rust::image::DecodedImage {
    let fs = Arc::new(MemoryVfs::new());
    let source = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><defs><filter id="f" {filter}>{primitives}</filter></defs>{target}</svg>"#
    );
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

const REGION: &str = r#"x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse""#;
const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

#[test]
fn offset_matches_recorded_librsvg_pixels_and_identity_control() {
    // Recorded librsvg 2.58.0 samples for the 32x32 feOffset case.
    let image = render(REGION, r#"<feOffset dx="4" dy="2"/>"#, RECT);
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0, 0, 0, 0]),
        (8, 8, [0, 0, 0, 0]),
        (16, 16, [204, 102, 51, 255]),
        (24, 24, [204, 102, 51, 255]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let expected = render(
        REGION,
        "",
        &RECT
            .replace(r#" filter="url(#f)""#, "")
            .replace(r#"x="8" y="8""#, r#"x="12" y="10""#),
    );
    assert_eq!(image.pixels, expected.pixels);
    let identity = render(REGION, r#"<feGaussianBlur stdDeviation="0"/>"#, RECT);
    assert_eq!(identity.pixels[8 * 32 + 8], [204, 102, 51, 255]);
    assert_eq!(identity.pixels[24 * 32 + 24], [0; 4]);
}

#[test]
fn offset_resolves_previous_named_and_builtin_inputs() {
    let expected = render(REGION, r#"<feOffset dx="4" dy="2"/>"#, RECT);
    for primitives in [
        r#"<feOffset dx="4" result="right"/><feOffset dx="-10"/><feOffset in="right" dy="2"/>"#,
        r#"<feOffset dx="20"/><feOffset in="SourceGraphic" dx="4"/><feOffset dy="2"/>"#,
        r#"<feOffset dx="4"/><feOffset in="missing" dy="2"/>"#,
        r#"<feOffset dx="20" result="r"/><feOffset in="SourceGraphic" dx="4" result="r"/><feOffset in="r" dy="2"/>"#,
    ] {
        assert_eq!(
            render(REGION, primitives, RECT).pixels,
            expected.pixels,
            "{primitives}"
        );
    }
    let alpha = render(
        REGION,
        r#"<feOffset in="SourceAlpha" dx="4" dy="2" result="a"/><feOffset in="a"/>"#,
        &RECT.replace("<rect ", "<rect fill-opacity=\".5\" "),
    );
    assert_eq!(alpha.pixels[16 * 32 + 16], [0, 0, 0, 128]);
    assert_eq!(alpha.pixels[8 * 32 + 8], [0; 4]);
}

#[test]
fn offset_uses_object_units_fractional_translation_and_post_filter_effects() {
    let expected = render(REGION, r#"<feOffset dx="4" dy="-2"/>"#, RECT);
    assert_eq!(
        render(
            &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
            r#"<feOffset dx=".25" dy="-.125"/>"#,
            RECT
        )
        .pixels,
        expected.pixels
    );
    let fractional = render(REGION, r#"<feOffset dx=".5" dy="-.5"/>"#, RECT);
    let translated = RECT
        .replace(r#" filter="url(#f)""#, "")
        .replace(r#"x="8" y="8""#, r#"x="8.5" y="7.5""#);
    assert_eq!(fractional.pixels, render(REGION, "", &translated).pixels);
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let image = render(REGION, r#"<feOffset dx="4" dy="2"/>"#, &target);
    assert_eq!(image.pixels[16 * 32 + 14], [204, 102, 51, 128]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
}

#[test]
fn offset_clips_source_each_result_and_primitive_subregions() {
    let image = render(
        r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#,
        r#"<feOffset dx="-4" dy="-2"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[10 * 32 + 10], [204, 102, 51, 255]);
    assert_eq!(image.pixels[10 * 32 + 16], [0; 4]);
    let image = render(REGION, r#"<feOffset dx="20"/><feOffset dx="-20"/>"#, RECT);
    assert_eq!(image.pixels[8 * 32 + 8], [204, 102, 51, 255]);
    assert_eq!(image.pixels[8 * 32 + 12], [0; 4]);
    let image = render(
        REGION,
        r#"<feOffset dx="2" x="16" y="12" width="4" height="4"/>"#,
        RECT,
    );
    for (x, y, alpha) in [(18, 12, 255), (17, 12, 0), (20, 12, 0), (18, 16, 0)] {
        assert_eq!(image.pixels[y * 32 + x][3], alpha);
    }
    let object = render(
        &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
        r#"<feOffset dx=".125" x=".5" y=".25" width=".25" height=".25"/>"#,
        RECT,
    );
    assert_eq!(object.pixels, image.pixels);
    // librsvg 2.58.0 retains the declared subregion as the next default.
    let inherited = render(
        REGION,
        r#"<feOffset dx="2" x="16" y="12" width="4" height="4"/><feOffset dx="1"/>"#,
        RECT,
    );
    assert_eq!(inherited.pixels[12 * 32 + 19], [204, 102, 51, 255]);
    assert_eq!(inherited.pixels[12 * 32 + 18], [0; 4]);
    assert_eq!(inherited.pixels[12 * 32 + 20], [0; 4]);
}

#[test]
fn invalid_offsets_preserve_output_and_extreme_displacements_are_bounded() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for primitive in [
        r#"<feOffset dx="NaN"/>"#,
        r#"<feOffset dy="1e999"/>"#,
        r#"<feOffset dx="1 2"/>"#,
        r#"<feOffset width="-1"/>"#,
    ] {
        let source = format!(
            r#"<svg width="32" height="32"><filter id="f" {REGION}>{primitive}</filter>{RECT}</svg>"#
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
        assert_ne!(result.exit_code, 0, "{primitive}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    assert!(
        render(REGION, r#"<feOffset dx="1e100"/>"#, RECT)
            .pixels
            .iter()
            .all(|p| p[3] == 0)
    );
    let document = |primitives: &str| {
        format!(
            r#"<svg width="32" height="32"><filter id="f" {REGION}>{primitives}</filter>{RECT}</svg>"#
        )
    };
    assert!(
        safe_bash_rust::document::svg_pages_to_pdf([Ok(document("<feOffset/>"))], 16 * 1024)
            .is_ok()
    );
    assert!(
        safe_bash_rust::document::svg_pages_to_pdf(
            [Ok(document(&"<feOffset/>".repeat(100)))],
            16 * 1024
        )
        .is_err()
    );
}
