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
fn multiply_matches_recorded_librsvg_pixels_and_flood_control() {
    // Native librsvg 2.58.0 reference samples; no reference tool runs in tests.
    let image = render(
        REGION,
        r#"<feFlood flood-color="blue"/><feBlend in2="SourceGraphic" mode="multiply"/>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0, 0, 255, 255]),
        (8, 8, [0, 0, 50, 255]),
        (16, 16, [0, 0, 50, 255]),
        (24, 24, [0, 0, 255, 255]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let control = render(REGION, r#"<feFlood flood-color="blue"/>"#, RECT);
    assert!(control.pixels.iter().all(|p| *p == [0, 0, 255, 255]));
}

#[test]
fn multiply_resolves_named_inputs_source_alpha_and_transparency() {
    for primitives in [
        r#"<feFlood flood-color="blue" result="paint"/><feFlood flood-color="red"/><feBlend in="paint" in2="SourceGraphic" mode="multiply"/>"#,
        r#"<feFlood flood-color="red" result="paint"/><feFlood flood-color="blue" result="paint"/><feBlend in="SourceGraphic" in2="paint" mode="multiply"/>"#,
        r#"<feFlood flood-color="blue"/><feBlend in="missing" in2="SourceGraphic" mode="multiply" result="mixed"/><feFlood/><feBlend in="mixed" in2="mixed" mode="multiply" color-interpolation-filters="sRGB"/>"#,
    ] {
        let image = render(REGION, primitives, RECT);
        let expected = if primitives.contains("mixed") { 10 } else { 50 };
        assert_eq!(image.pixels[16 * 32 + 16], [0, 0, expected, 255]);
        assert_eq!(image.pixels[0], [0, 0, 255, 255]);
    }
    let image = render(
        REGION,
        r#"<feBlend in="SourceAlpha" in2="SourceGraphic" mode="multiply"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [0, 0, 0, 255]);
    assert_eq!(image.pixels[0], [0; 4]);
    let image = render(
        REGION,
        r#"<feFlood flood-color="blue" flood-opacity=".5"/><feBlend in2="SourceGraphic" mode="multiply" color-interpolation-filters="sRGB"/>"#,
        &RECT.replace("fill=\"#cc6633\"", "fill=\"red\" fill-opacity=\".5\""),
    );
    assert_eq!(image.pixels[16 * 32 + 16], [85, 0, 85, 192]);
    assert_eq!(image.pixels[0], [0, 0, 255, 128]);
}

#[test]
fn multiply_obeys_color_space_and_default_inputs() {
    let primitives =
        r##"<feFlood flood-color="#808080"/><feBlend in2="SourceGraphic" mode="multiply"/>"##;
    let target = RECT.replace("#cc6633", "#808080");
    let linear = render(REGION, primitives, &target);
    let srgb = render(
        &format!(r#"{REGION} color-interpolation-filters="sRGB""#),
        primitives,
        &target,
    );
    assert_eq!(linear.pixels[16 * 32 + 16], [61, 61, 61, 255]);
    assert_eq!(srgb.pixels[16 * 32 + 16], [64, 64, 64, 255]);
    let overridden = render(
        &format!(r#"{REGION} color-interpolation-filters="sRGB""#),
        &primitives.replace(
            "mode=\"multiply\"",
            "mode=\"multiply\" color-interpolation-filters=\"linearRGB\"",
        ),
        &target,
    );
    assert_eq!(overridden.pixels, linear.pixels);
    let implicit = render(
        REGION,
        r#"<feBlend mode="multiply" color-interpolation-filters="sRGB"/>"#,
        &target,
    );
    assert_eq!(implicit.pixels[16 * 32 + 16], [64, 64, 64, 255]);
}

#[test]
fn multiply_clips_regions_in_user_and_object_coordinates() {
    let primitives = r#"<feFlood flood-color="blue" x="12" y="12" width="8" height="8"/><feBlend in2="SourceGraphic" mode="multiply" x="16" y="8" width="8" height="16"/>"#;
    let image = render(REGION, primitives, RECT);
    for (x, y, expected) in [
        (16, 12, [0, 0, 50, 255]),
        (19, 19, [0, 0, 50, 255]),
        (15, 12, [0; 4]),
        (20, 12, [204, 102, 50, 255]),
        (16, 20, [204, 102, 50, 255]),
        (24, 12, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let object = render(
        &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
        r#"<feFlood flood-color="blue" x=".25" y="25%" width=".5" height="50%"/><feBlend in2="SourceGraphic" mode="multiply" x=".5" y="0" width=".5" height="1"/>"#,
        RECT,
    );
    assert_eq!(object.pixels, image.pixels);
    let image = render(
        r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#,
        r#"<feFlood flood-color="blue"/><feBlend in2="SourceGraphic" mode="multiply"/>"#,
        RECT,
    );
    assert_eq!(image.pixels[10 * 32 + 10], [0, 0, 50, 255]);
    assert_eq!(image.pixels[9 * 32 + 10], [0; 4]);
    assert_eq!(image.pixels[20 * 32 + 10], [0; 4]);
}

#[test]
fn multiply_preserves_transform_clip_and_group_opacity() {
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let image = render(
        REGION,
        r#"<feFlood flood-color="blue"/><feBlend in2="SourceGraphic" mode="multiply"/>"#,
        &target,
    );
    assert_eq!(image.pixels[16 * 32 + 12], [0, 0, 50, 128]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
    assert_eq!(image.pixels[10 * 32 + 12], [0, 0, 255, 128]);
}

#[test]
fn multiply_rejects_invalid_inputs_and_bounds_work_without_replacing_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for attrs in [
        r#"width="-1""#,
        r#"x="NaN""#,
        r#"height="1e999""#,
        r#"in2="BackgroundImage""#,
        r#"color-interpolation-filters="invalid""#,
    ] {
        let source = document(
            REGION,
            &format!(r#"<feBlend mode="multiply" {attrs}/>"#),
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
            r#"<feBlend mode="multiply"/>"#.to_owned(),
        ),
        (REGION, r#"<feBlend mode="multiply"/>"#.repeat(100)),
    ] {
        let error = safe_bash_rust::document::svg_pages_to_pdf(
            [Ok(document(region, &primitives, RECT))],
            1024 * 1024,
        )
        .unwrap_err();
        assert!(error.contains("limit"), "{error}");
    }
}
