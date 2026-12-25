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
fn composite_in_matches_recorded_librsvg_pixels_and_flood_control() {
    // Compact recorded samples from native librsvg 2.58.0; no host tool in tests.
    let image = render(
        REGION,
        r#"<feFlood flood-color="blue"/><feComposite in2="SourceGraphic" operator="in"/>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0; 4]),
        (8, 8, [0, 0, 255, 255]),
        (16, 16, [0, 0, 255, 255]),
        (24, 24, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let control = render(REGION, r#"<feFlood flood-color="blue"/>"#, RECT);
    assert!(control.pixels.iter().all(|p| *p == [0, 0, 255, 255]));
}

#[test]
fn composite_in_resolves_both_inputs_named_results_and_alpha() {
    for primitives in [
        r#"<feFlood flood-color="blue" result="paint"/><feFlood flood-color="red"/><feComposite in="paint" in2="SourceGraphic" operator="in"/>"#,
        r#"<feFlood flood-color="red" result="paint"/><feFlood flood-color="blue" result="paint"/><feComposite in="paint" in2="SourceAlpha" operator="in"/>"#,
        r#"<feFlood flood-color="blue"/><feComposite in="missing" in2="SourceGraphic" operator="in" result="masked"/><feFlood/><feComposite in="masked" in2="SourceGraphic" operator="in"/>"#,
    ] {
        let image = render(REGION, primitives, RECT);
        assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 255, 255]);
        assert_eq!(image.pixels[0], [0; 4]);
    }
    let image = render(
        REGION,
        r#"<feFlood flood-opacity=".5" result="mask"/><feComposite in="SourceGraphic" in2="mask" operator="in"/>"#,
        &RECT
            .replace("<rect ", "<rect fill-opacity=\".5\" ")
            .replace("#cc6633", "blue"),
    );
    assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 255, 64]);
    let image = render(
        REGION,
        r#"<feComposite in="SourceAlpha" in2="SourceGraphic" operator="in"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 0, 255]);
    let image = render(REGION, r#"<feComposite operator="in"/>"#, RECT);
    assert_eq!(image.pixels[16 * 32 + 16], [204, 102, 51, 255]);
}

#[test]
fn composite_in_clips_primitive_regions_in_user_and_object_coordinates() {
    let primitives = r#"<feFlood flood-color="blue" x="12" y="12" width="8" height="8" result="paint"/><feComposite in2="SourceGraphic" operator="in" x="16" y="8" width="8" height="16"/>"#;
    let image = render(REGION, primitives, RECT);
    for (x, y, alpha) in [
        (16, 12, 255),
        (19, 19, 255),
        (15, 12, 0),
        (20, 12, 0),
        (16, 20, 0),
    ] {
        assert_eq!(image.pixels[y * 32 + x][3], alpha, "({x}, {y})");
    }
    let object = render(
        &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
        r#"<feFlood flood-color="blue" x=".25" y="25%" width=".5" height="50%"/><feComposite in2="SourceGraphic" operator="in" x=".5" y="0" width=".5" height="1"/>"#,
        RECT,
    );
    assert_eq!(object.pixels, image.pixels);
    let image = render(
        r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#,
        r#"<feFlood flood-color="blue"/><feComposite in2="SourceGraphic" operator="in"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[10 * 32 + 10], [0, 0, 255, 255]);
    assert_eq!(image.pixels[9 * 32 + 10], [0; 4]);
    assert_eq!(image.pixels[20 * 32 + 10], [0; 4]);
}

#[test]
fn composite_in_applies_transform_clip_and_group_opacity_after_filtering() {
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let image = render(
        REGION,
        r#"<feFlood flood-color="blue"/><feComposite in2="SourceGraphic" operator="in"/>"#,
        &target,
    );
    assert_eq!(image.pixels[16 * 32 + 12], [0, 0, 255, 128]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
    assert_eq!(image.pixels[10 * 32 + 12], [0; 4]);
}

#[test]
fn composite_in_rejects_invalid_regions_and_bounds_surface_and_graph_work() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for attrs in [
        r#"width="-1""#,
        r#"x="NaN""#,
        r#"height="1e999""#,
        r#"in2="BackgroundImage""#,
    ] {
        let source = document(
            REGION,
            &format!(r#"<feComposite operator="in" {attrs}/>"#),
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
    for (region, primitives) in [
        (
            r#"filterUnits="userSpaceOnUse" width="1000000" height="1000000""#,
            r#"<feComposite operator="in"/>"#.to_owned(),
        ),
        (REGION, r#"<feComposite operator="in"/>"#.repeat(100)),
    ] {
        let error = safe_bash_rust::document::svg_pages_to_pdf(
            [Ok(document(region, &primitives, RECT))],
            1024 * 1024,
        )
        .unwrap_err();
        assert!(error.contains("limit"), "{error}");
    }
}
