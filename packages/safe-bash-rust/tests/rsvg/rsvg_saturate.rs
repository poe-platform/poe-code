use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(filter: &str, body: &str) -> terminal_png_rust::image::DecodedImage {
    let fs = Arc::new(MemoryVfs::new());
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><defs>{filter}</defs>{body}</svg>"#
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        svg.as_bytes(),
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
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
}

const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

#[test]
fn saturation_matches_recorded_librsvg_2_58_pixels_and_identity_control() {
    // Original librsvg 2.58.0 capture: transparent corners and opaque gray 131.
    // No host renderer is used by this in-memory regression.
    for (primitive, color) in [
        (
            r#"<feColorMatrix type="saturate" values="0"/>"#,
            [131, 131, 131, 255],
        ),
        (
            r#"<feColorMatrix type="saturate" values="1"/>"#,
            [204, 102, 51, 255],
        ),
        (r#"<feColorMatrix type="saturate"/>"#, [204, 102, 51, 255]),
        (
            r#"<feColorMatrix type="saturate" values="0.5"/>"#,
            [172, 117, 101, 255],
        ),
        (r#"<feGaussianBlur stdDeviation="0"/>"#, [204, 102, 51, 255]),
    ] {
        let image = render(
            &format!(
                r#"<filter id="f" x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse">{primitive}</filter>"#
            ),
            RECT,
        );
        assert_eq!((image.width, image.height), (32, 32));
        for (x, y, expected) in [
            (0, 0, [0; 4]),
            (8, 8, color),
            (16, 16, color),
            (24, 24, [0; 4]),
        ] {
            assert_eq!(image.pixels[y * 32 + x], expected, "{primitive} at {x},{y}");
        }
    }
}

#[test]
fn saturation_uses_selected_color_space_and_preserves_alpha() {
    for (attrs, gray) in [
        ("", 131),
        (r#"color-interpolation-filters="sRGB""#, 120),
        (r#"style="color-interpolation-filters:sRGB""#, 120),
    ] {
        let image = render(
            &format!(
                r#"<filter id="f" {attrs}><feColorMatrix type="saturate" values="0"/></filter>"#
            ),
            &RECT.replace("fill=", r#"fill-opacity="0.5" fill="#),
        );
        let pixel = image.pixels[16 * 32 + 16];
        assert_eq!(pixel, [gray, gray, gray, 128], "{attrs}");
    }
}

#[test]
fn saturation_resolves_source_alpha_previous_and_named_results() {
    for (primitives, expected) in [
        (
            r#"<feColorMatrix type="saturate" values="0" result="gray"/><feColorMatrix type="saturate" in="SourceGraphic"/><feColorMatrix type="saturate" in="gray"/>"#,
            [131, 131, 131, 255],
        ),
        (
            r#"<feColorMatrix type="saturate" values="0"/><feColorMatrix type="saturate"/>"#,
            [131, 131, 131, 255],
        ),
        (
            r#"<feColorMatrix type="saturate" in="SourceAlpha"/>"#,
            [0, 0, 0, 255],
        ),
        (
            r#"<feColorMatrix type="saturate" values="0"/><feColorMatrix type="saturate" in="SourceGraphic"/>"#,
            [204, 102, 51, 255],
        ),
        (
            r#"<feColorMatrix type="saturate" values="0" result="same"/><feColorMatrix type="saturate" in="SourceGraphic" result="same"/><feColorMatrix type="saturate" in="same"/>"#,
            [204, 102, 51, 255],
        ),
    ] {
        let image = render(&format!(r#"<filter id="f">{primitives}</filter>"#), RECT);
        assert_eq!(image.pixels[16 * 32 + 16], expected, "{primitives}");
    }
}

#[test]
fn saturation_regions_follow_units_inputs_and_target_transform() {
    for filter in [
        r#"<filter id="f" filterUnits="userSpaceOnUse" x="8" y="8" width="8" height="16"><feColorMatrix type="saturate" values="0"/></filter>"#,
        r#"<filter id="f" x="0" y="0" width=".5" height="1"><feColorMatrix type="saturate" values="0"/></filter>"#,
        r#"<filter id="f" primitiveUnits="objectBoundingBox"><feColorMatrix type="saturate" values="0" x="0" y="0" width="50%" height="1"/></filter>"#,
        r#"<filter id="f"><feColorMatrix type="saturate" values="0" x="8" y="8" width="8" height="16" result="left"/><feColorMatrix type="saturate" in="SourceGraphic"/><feColorMatrix type="saturate" in="left"/></filter>"#,
    ] {
        let body = RECT.replace("<rect", r#"<rect transform="translate(4 0)" opacity=".5""#);
        let image = render(filter, &body);
        assert_eq!(image.pixels[16 * 32 + 15], [131, 131, 131, 128], "{filter}");
        assert_eq!(image.pixels[16 * 32 + 22], [0; 4], "{filter}");
        assert_eq!(image.pixels[16 * 32 + 10], [0; 4], "{filter}");
    }
}

#[test]
fn saturation_empty_subregions_remain_transparent_through_following_stages() {
    for attrs in [r#"x="40" y="0" width="4" height="32""#, r#"width="0""#] {
        let image = render(
            &format!(
                r#"<filter id="f"><feColorMatrix type="saturate" values="0" {attrs}/><feColorMatrix type="saturate"/></filter>"#
            ),
            RECT,
        );
        assert!(image.pixels.iter().all(|p| *p == [0; 4]), "{attrs}");
    }
}

#[test]
fn invalid_and_excessive_saturation_filters_preserve_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (attrs, primitives) in [
        (
            "",
            r#"<feColorMatrix type="saturate" values="NaN"/>"#.to_owned(),
        ),
        (
            "",
            r#"<feColorMatrix type="saturate" values="1e999"/>"#.to_owned(),
        ),
        (
            "",
            r#"<feColorMatrix type="saturate" values="0 1"/>"#.to_owned(),
        ),
        (
            "",
            r#"<feColorMatrix type="saturate" in="missing"/>"#.to_owned(),
        ),
        (
            "",
            r#"<feColorMatrix type="saturate" width="-1"/>"#.to_owned(),
        ),
        (
            r#"filterUnits="userSpaceOnUse" width="1000000" height="1000000""#,
            r#"<feColorMatrix type="saturate"/>"#.to_owned(),
        ),
    ] {
        let svg = format!(
            r#"<svg width="32" height="32"><filter id="f" {attrs}>{primitives}</filter>{RECT}</svg>"#
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            svg.as_bytes(),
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
        assert_ne!(result.exit_code, 0, "{attrs} {primitives}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    let svg = format!(
        r#"<svg width="32" height="32"><filter id="f">{}</filter>{RECT}</svg>"#,
        r#"<feColorMatrix type="saturate"/>"#.repeat(64)
    );
    let result = safe_bash_rust::document::svg_pages_to_pdf([Ok(svg)], 1024 * 1024);
    assert!(
        result.is_err(),
        "filter chains must consume the work budget"
    );
}
