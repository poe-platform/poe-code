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
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
}

const REGION: &str = r#"x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse""#;
const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

#[test]
fn discrete_matches_recorded_librsvg_pixels_and_identity_control() {
    // Native librsvg 2.58.0 samples retained by the SVG filter audit.
    let image = render(
        REGION,
        r#"<feComponentTransfer><feFuncR type="discrete" tableValues="0 1"/></feComponentTransfer>"#,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0; 4]),
        (8, 8, [255, 102, 50, 255]),
        (16, 16, [255, 102, 50, 255]),
        (24, 24, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let identity = render(REGION, r#"<feGaussianBlur stdDeviation="0"/>"#, RECT);
    assert_eq!(identity.pixels[8 * 32 + 8], [204, 102, 51, 255]);
    assert_eq!(identity.pixels[24 * 32 + 24], [0; 4]);
}

#[test]
fn discrete_channels_use_bins_clamping_and_unpremultiplied_colors() {
    let region = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    for (color, expected) in [
        ("#000000", [0, 255, 64, 255]),
        ("#7f7f7f", [0, 255, 64, 255]),
        ("#808080", [255, 0, 64, 255]),
        ("#ffffff", [255, 0, 64, 255]),
    ] {
        let image = render(
            &region,
            r#"<feComponentTransfer><feFuncR type="discrete" tableValues="-1 2"/><feFuncG type="discrete" tableValues="1,0"/><feFuncB type="discrete" tableValues=".25"/></feComponentTransfer>"#,
            &RECT.replace("#cc6633", color),
        );
        assert_eq!(image.pixels[16 * 32 + 16], expected, "{color}");
    }
    let image = render(
        &region,
        r#"<feComponentTransfer><feFuncR type="discrete" tableValues="0 1"/><feFuncA type="discrete" tableValues="0 .5"/></feComponentTransfer>"#,
        &RECT.replace("<rect ", r#"<rect fill-opacity=".75" "#),
    );
    assert_eq!(image.pixels[16 * 32 + 16][0], 255);
    assert_eq!(image.pixels[16 * 32 + 16][3], 128);
    let image = render(
        &region,
        r#"<feComponentTransfer><feFuncR type="discrete"/><feFuncG type="identity"/><feFuncB/></feComponentTransfer>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [204, 102, 51, 255]);
}

#[test]
fn discrete_resolves_previous_named_and_builtin_inputs() {
    let region = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    let red = r#"<feComponentTransfer result="red"><feFuncR type="discrete" tableValues="1"/></feComponentTransfer>"#;
    let expected = render(&region, red, RECT);
    for tail in [
        r#"<feComponentTransfer/>"#,
        r#"<feComponentTransfer in="missing"/>"#,
        r#"<feComponentTransfer><feFuncR type="discrete" tableValues="0"/></feComponentTransfer><feComponentTransfer in="red"/>"#,
    ] {
        assert_eq!(
            render(&region, &format!("{red}{tail}"), RECT).pixels,
            expected.pixels
        );
    }
    let reset = render(
        &region,
        &format!(
            r#"{red}<feComponentTransfer in="SourceGraphic" result="red"/><feComponentTransfer in="red"/>"#
        ),
        RECT,
    );
    assert_eq!(reset.pixels[16 * 32 + 16], [204, 102, 51, 255]);
    let alpha = render(
        &region,
        r#"<feComponentTransfer in="SourceAlpha"><feFuncB type="discrete" tableValues="1"/></feComponentTransfer>"#,
        RECT,
    );
    assert_eq!(alpha.pixels[16 * 32 + 16], [0, 0, 255, 255]);
    assert_eq!(alpha.pixels[0], [0; 4]);
}

#[test]
fn discrete_color_space_is_inherited_and_overridden_per_primitive() {
    let primitives = r#"<feComponentTransfer><feFuncR type="discrete" tableValues="0 1"/></feComponentTransfer>"#;
    let rect = RECT.replace("#cc6633", "#996633");
    assert_eq!(
        render(REGION, primitives, &rect).pixels[16 * 32 + 16],
        [0, 102, 50, 255]
    );
    let srgb = render(
        &format!(r#"{REGION} style="color-interpolation-filters:sRGB""#),
        primitives,
        &rect,
    );
    assert_eq!(srgb.pixels[16 * 32 + 16], [255, 102, 51, 255]);
    let overridden = primitives.replace(
        "<feComponentTransfer>",
        r#"<feComponentTransfer color-interpolation-filters="sRGB">"#,
    );
    assert_eq!(render(REGION, &overridden, &rect).pixels, srgb.pixels);
}

#[test]
fn discrete_alpha_can_paint_transparent_input_inside_inherited_subregions() {
    let primitives = r#"<feComponentTransfer x="12" y="10" width="8" height="10"><feFuncA type="discrete" tableValues="1"/></feComponentTransfer><feComponentTransfer><feFuncB type="discrete" tableValues="1"/></feComponentTransfer>"#;
    let image = render(
        REGION,
        primitives,
        &RECT.replace(r#"width="16""#, r#"width="6""#),
    );
    for (x, y, expected) in [
        (16, 12, [0, 0, 255, 255]),
        (11, 12, [0; 4]),
        (20, 12, [0; 4]),
        (16, 20, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    let object = primitives.replace(
        r#"x="12" y="10" width="8" height="10""#,
        r#"x=".25" y=".125" width=".5" height=".625""#,
    );
    assert_eq!(
        render(
            &format!(r#"{REGION} primitiveUnits="objectBoundingBox""#),
            &object,
            RECT
        )
        .pixels,
        render(REGION, primitives, RECT).pixels
    );
    let transformed = render(
        REGION,
        primitives,
        &RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" opacity=".5" "#,
        ),
    );
    assert_eq!(transformed.pixels[16 * 32 + 18][3], 128);
    assert_eq!(transformed.pixels[16 * 32 + 22], [0; 4]);
}

#[test]
fn invalid_and_unbounded_transfer_filters_preserve_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for primitive in [
        r#"<feComponentTransfer><feFuncR type="discrete" tableValues="NaN"/></feComponentTransfer>"#,
        r#"<feComponentTransfer><feFuncR type="discrete" tableValues="1e999"/></feComponentTransfer>"#,
        r#"<feComponentTransfer width="-1"/>"#,
        r#"<feComponentTransfer in="BackgroundImage"/>"#,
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
    let source = format!(
        r#"<svg width="32" height="32"><filter id="f" {REGION}>{}</filter>{RECT}</svg>"#,
        "<feComponentTransfer/>".repeat(100)
    );
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(source)], 64 * 1024).is_err());
}
