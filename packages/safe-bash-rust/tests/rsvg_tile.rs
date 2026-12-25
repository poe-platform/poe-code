use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;
const REGION: &str = r#"filterUnits="userSpaceOnUse" x="0" y="0" width="32" height="32""#;

fn source(primitives: &str, attrs: &str, body: &str) -> String {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><defs><filter id="f" {attrs}>{primitives}</filter></defs>{body}</svg>"#
    )
}
fn shell(source: &str) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}
fn render(source: &str) -> terminal_png_rust::image::DecodedImage {
    let (mut shell, fs) = shell(source);
    let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap()
}

#[test]
fn tile_matches_recorded_librsvg_pixels_and_identity_control() {
    // Native librsvg 2.58.0 recorded RGBA samples. The SourceGraphic tile
    // occupies the filter region, including its transparent margins.
    for primitive in ["<feTile/>", r#"<feGaussianBlur stdDeviation="0"/>"#] {
        let image = render(&source(primitive, REGION, RECT));
        assert_eq!((image.width, image.height), (32, 32));
        for (x, y, expected) in [
            (0, 0, [0; 4]),
            (8, 8, [204, 102, 51, 255]),
            (16, 16, [204, 102, 51, 255]),
            (24, 24, [0; 4]),
        ] {
            assert_eq!(image.pixels[y * 32 + x], expected, "{primitive} at {x},{y}");
        }
    }
}

#[test]
fn tile_repeats_input_subregion_with_transparent_margins() {
    // All 1024 pixels match the recorded native librsvg 2.58.0 repetition.
    let image = render(&source(
        r#"<feTile x="4" y="4" width="12" height="12"/><feTile/>"#,
        REGION,
        RECT,
    ));
    for y in 0..32 {
        for x in 0..32 {
            let painted = (x + 8) % 12 >= 4 && (y + 8) % 12 >= 4;
            assert_eq!(
                image.pixels[y * 32 + x],
                if painted { [204, 102, 51, 255] } else { [0; 4] },
                "{x},{y}"
            );
        }
    }
}

#[test]
fn tile_selects_named_previous_and_alpha_inputs() {
    let seed = r#"<feTile x="8" y="8" width="8" height="8" result="seed"/>"#;
    for (tail, expected) in [
        (r#"<feTile/>"#, [204, 102, 51, 255]),
        (
            r#"<feTile in="SourceAlpha"/><feTile in="seed"/>"#,
            [204, 102, 51, 255],
        ),
        (r#"<feTile in="SourceAlpha"/>"#, [0; 4]),
        (r#"<feTile in="SourceGraphic"/>"#, [0; 4]),
        (
            r#"<feTile in="SourceAlpha" x="8" y="8" width="8" height="8" result="seed"/><feTile in="seed"/>"#,
            [0, 0, 0, 255],
        ),
    ] {
        let image = render(&source(&format!("{seed}{tail}"), REGION, RECT));
        assert_eq!(image.pixels[2 * 32 + 2], expected, "{tail}");
    }
}

#[test]
fn tile_subregions_units_transforms_and_empty_inputs() {
    for (units, seed) in [
        ("userSpaceOnUse", r#"x="8" y="8" width="8" height="8""#),
        (
            "objectBoundingBox",
            r#"x="0" y="0" width="50%" height=".5""#,
        ),
    ] {
        let image = render(&source(
            &format!(r#"<feTile {seed}/><feTile x="0" y="0" width="50%" height="100%"/>"#),
            &format!(r#"{REGION} primitiveUnits="{units}""#),
            &RECT.replace(
                "<rect ",
                r#"<rect transform="translate(4 0)" opacity=".5" "#,
            ),
        ));
        let x = if units == "userSpaceOnUse" { 6 } else { 14 };
        assert_eq!(image.pixels[16 * 32 + x], [204, 102, 51, 128]);
        assert_eq!(image.pixels[16 * 32 + 26], [0; 4]);
    }
    for seed in [r#"width="0""#, r#"height="0""#, r#"x="40" width="4""#] {
        let image = render(&source(&format!("<feTile {seed}/><feTile/>"), REGION, RECT));
        assert!(image.pixels.iter().all(|pixel| *pixel == [0; 4]));
    }
}

#[test]
fn tile_repeats_flood_and_offset_results() {
    for seed in [
        r#"<feFlood x="4" y="4" width="8" height="8" flood-color="red" result="seed"/>"#,
        r#"<feOffset x="4" y="4" width="8" height="8" dx="-4" dy="-4" result="seed"/>"#,
    ] {
        let image = render(&source(
            &format!(r#"{seed}<feTile in="seed"/>"#),
            REGION,
            RECT,
        ));
        assert_eq!(image.pixels[5 * 32 + 5][3], 255, "{seed}");
        assert_eq!(image.pixels[29 * 32 + 29][3], 255, "{seed}");
    }
}

#[test]
fn invalid_and_excessive_tiles_preserve_output() {
    for primitive in [
        r#"<feTile width="-1"/>"#.to_owned(),
        r#"<feTile x="NaN"/>"#.into(),
        r#"<feTile width="1e999"/>"#.into(),
        r#"<feTile in="BackgroundImage"/>"#.into(),
        "<feTile/>".repeat(2000),
    ] {
        let (mut shell, fs) = shell(&source(&primitive, REGION, RECT));
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    let svg = source(
        "<feTile/>",
        r#"filterUnits="userSpaceOnUse" width="1000000" height="1000000""#,
        RECT,
    );
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(svg)], 64 * 1024).is_err());
}

#[test]
fn tile_preserves_shifted_filter_origin_and_post_filter_clip() {
    let body = format!(
        r#"<clipPath id="clip"><rect width="20" height="32"/></clipPath><g clip-path="url(#clip)">{RECT}</g>"#
    );
    let image = render(&source(
        r#"<feTile x="8" y="8" width="8" height="8"/><feTile/>"#,
        r#"filterUnits="userSpaceOnUse" x="-4" y="-4" width="36" height="36""#,
        &body,
    ));
    assert_eq!(image.pixels[0], [204, 102, 51, 255]);
    assert_eq!(image.pixels[16 * 32 + 18], [204, 102, 51, 255]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
}

#[test]
fn tile_identity_does_not_clip_fractional_input_edges_twice() {
    for x in ["8.25", "8.3"] {
        let primitive = format!(r#"<feTile x="{x}" y="8" width="8" height="16"/>"#);
        let once = render(&source(&primitive, REGION, RECT));
        let twice = render(&source(&primitive.repeat(2), REGION, RECT));
        assert_eq!(once.pixels, twice.pixels);
    }
}
