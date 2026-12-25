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
fn arithmetic_matches_recorded_librsvg_pixels_and_flood_control() {
    // Recorded native librsvg 2.58.0 samples; no host reference tool in tests.
    let image = render(
        REGION,
        r#"<feComposite in="SourceGraphic" in2="SourceGraphic" operator="arithmetic" k1="0" k2="0.5" k3="0" k4="0"/>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0; 4]),
        (8, 8, [203, 102, 50, 128]),
        (16, 16, [203, 102, 50, 128]),
        (24, 24, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let control = render(REGION, r#"<feFlood flood-color="blue"/>"#, RECT);
    assert!(control.pixels.iter().all(|p| *p == [0, 0, 255, 255]));
}

#[test]
fn arithmetic_evaluates_all_coefficients_on_premultiplied_channels() {
    let region = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    for (coefficients, expected) in [
        ("", [0; 4]),
        (r#"k1="1""#, [163, 41, 10, 255]),
        (r#"k2="1""#, [204, 102, 51, 255]),
        (r#"k3="1""#, [204, 102, 51, 255]),
        (r#"k4=".25""#, [255, 255, 255, 64]),
        (r#"k2="1" k3="-1""#, [0; 4]),
        (r#"k2="-1" k4="1""#, [0; 4]),
        (r#"k2="2""#, [255, 204, 102, 255]),
    ] {
        let image = render(
            &region,
            &format!(
                r#"<feComposite in="SourceGraphic" in2="SourceGraphic" operator="arithmetic" {coefficients}/>"#
            ),
            RECT,
        );
        assert_eq!(image.pixels[16 * 32 + 16], expected, "{coefficients}");
    }
    let image = render(
        &region,
        r#"<feComposite in="SourceGraphic" in2="SourceAlpha" operator="arithmetic" k1="1"/>"#,
        &RECT.replace("<rect ", r#"<rect fill-opacity=".5" "#),
    );
    assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 0, 64]);
}

#[test]
fn arithmetic_resolves_named_previous_and_alpha_inputs() {
    let region = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    let first = r#"<feComposite in="SourceAlpha" in2="SourceGraphic" operator="arithmetic" k2=".5" k3=".5" result="mixed"/>"#;
    for tail in [
        "",
        r#"<feComposite operator="arithmetic" k2="1"/>"#,
        r#"<feComposite in="missing" operator="arithmetic" k2="1"/>"#,
        r#"<feComposite operator="arithmetic"/><feComposite in2="mixed" operator="arithmetic" k3="1"/>"#,
    ] {
        let image = render(&region, &format!("{first}{tail}"), RECT);
        assert_eq!(image.pixels[16 * 32 + 16], [102, 51, 26, 255]);
    }
    let image = render(
        &region,
        r#"<feFlood flood-color="red" result="paint"/><feFlood flood-color="blue" result="paint"/><feComposite in="paint" in2="SourceGraphic" operator="arithmetic" k1="1"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 51, 255]);
    assert_eq!(image.pixels[0], [0; 4]);
}

#[test]
fn arithmetic_constant_term_fills_only_filter_and_primitive_regions() {
    let primitive =
        r#"<feComposite operator="arithmetic" k4="1" x="12" y="12" width="8" height="8"/>"#;
    let image = render(REGION, primitive, RECT);
    for (x, y, expected) in [
        (0, 0, [0; 4]),
        (12, 12, [255; 4]),
        (19, 19, [255; 4]),
        (20, 12, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected);
    }
    let object = render(
        &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
        r#"<feComposite operator="arithmetic" k4="1" x=".25" y="25%" width=".5" height="50%"/>"#,
        RECT,
    );
    assert_eq!(image.pixels, object.pixels);
    let image = render(
        r#"x="4" y="4" width="24" height="24" filterUnits="userSpaceOnUse""#,
        r#"<feComposite operator="arithmetic" k4="1"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[4 * 32 + 4], [255; 4]);
    assert_eq!(image.pixels[3 * 32 + 4], [0; 4]);
    assert_eq!(image.pixels[28 * 32 + 4], [0; 4]);
}

#[test]
fn arithmetic_preserves_transforms_clips_and_group_opacity() {
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let image = render(
        REGION,
        r#"<feComposite operator="arithmetic" k2="1" color-interpolation-filters="sRGB"/>"#,
        &target,
    );
    assert_eq!(image.pixels[16 * 32 + 12], [204, 102, 51, 128]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
    assert_eq!(image.pixels[10 * 32 + 12], [0; 4]);
}

#[test]
fn arithmetic_rejects_invalid_coefficients_and_bounds_graph_work() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for attrs in [
        r#"k1="NaN""#,
        r#"k2="1e999""#,
        r#"k3="1 2""#,
        r#"k4="no""#,
        r#"width="-1""#,
        r#"in2="BackgroundImage""#,
    ] {
        let source = document(
            REGION,
            &format!(r#"<feComposite operator="arithmetic" {attrs}/>"#),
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
    let primitives = r#"<feComposite operator="arithmetic" k2="1"/>"#.repeat(100);
    let error = safe_bash_rust::document::svg_pages_to_pdf(
        [Ok(document(REGION, &primitives, RECT))],
        1024 * 1024,
    )
    .unwrap_err();
    assert!(error.contains("limit"), "{error}");
}
