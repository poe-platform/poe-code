use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const REGION: &str = r#"x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse""#;
const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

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
fn render(primitives: &str, attrs: &str, body: &str) -> terminal_png_rust::image::DecodedImage {
    let (mut shell, fs) = shell(&source(primitives, attrs, body));
    let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{primitives}"
    );
    assert!(!result.used_typescript_bridge);
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap()
}

#[test]
fn merge_matches_recorded_librsvg_pixels_and_identity_control() {
    // Recorded librsvg 2.58.0 samples. Its 8-bit linearRGB roundtrip maps blue 51 to 50.
    let image = render(
        r#"<feOffset dx="8"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>"#,
        REGION,
        RECT,
    );
    assert_eq!((image.width, image.height), (32, 32));
    for (x, y, expected) in [
        (0, 0, [0; 4]),
        (8, 8, [204, 102, 50, 255]),
        (16, 16, [204, 102, 50, 255]),
        (24, 24, [0; 4]),
    ] {
        assert_eq!(image.pixels[y * 32 + x], expected, "({x}, {y})");
    }
    // The offset also paints the strip to the right of the original rectangle.
    assert_eq!(image.pixels[16 * 32 + 28], [204, 102, 50, 255]);
    let identity = render(r#"<feGaussianBlur stdDeviation="0"/>"#, REGION, RECT);
    assert_eq!(identity.pixels[8 * 32 + 8], [204, 102, 51, 255]);
    assert_eq!(identity.pixels[24 * 32 + 24], [0; 4]);
}

#[test]
fn merge_orders_nodes_and_resolves_previous_named_and_builtin_inputs() {
    let attrs = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    for (primitives, expected) in [
        (r#"<feMerge><feMergeNode/></feMerge>"#, [204, 102, 51, 255]),
        (
            r#"<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="SourceAlpha"/></feMerge>"#,
            [0, 0, 0, 255],
        ),
        (
            r#"<feMerge><feMergeNode in="SourceAlpha"/><feMergeNode in="SourceGraphic"/></feMerge>"#,
            [204, 102, 51, 255],
        ),
        (
            r#"<feMerge result="black"><feMergeNode in="SourceAlpha"/></feMerge><feMerge><feMergeNode in="SourceGraphic"/></feMerge><feMerge><feMergeNode in="black"/></feMerge>"#,
            [0, 0, 0, 255],
        ),
        (
            r#"<feMerge result="r"><feMergeNode in="SourceAlpha"/></feMerge><feMerge result="r"><feMergeNode in="SourceGraphic"/></feMerge><feMerge><feMergeNode in="r"/></feMerge>"#,
            [204, 102, 51, 255],
        ),
        (
            r#"<feMerge><feMergeNode in="missing"/></feMerge>"#,
            [204, 102, 51, 255],
        ),
        (r#"<feMerge/>"#, [0; 4]),
    ] {
        assert_eq!(
            render(primitives, &attrs, RECT).pixels[16 * 32 + 16],
            expected,
            "{primitives}"
        );
    }
    let half = RECT.replace("<rect ", r#"<rect fill-opacity=".5" "#);
    let nodes =
        r#"<feMerge><feMergeNode in="SourceAlpha"/><feMergeNode in="SourceGraphic"/></feMerge>"#;
    for (attrs, expected) in [
        (attrs.as_str(), [136u8, 68, 34, 192]),
        (REGION, [170, 83, 39, 192]),
    ] {
        let actual = render(nodes, attrs, &half).pixels[16 * 32 + 16];
        assert!(
            actual.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 2),
            "{actual:?}"
        );
    }
    // Both omitted inputs refer to the previous primitive, not the previous merge node.
    let image = render(
        r#"<feOffset dx="8"/><feMerge><feMergeNode in="SourceAlpha"/><feMergeNode/></feMerge>"#,
        &attrs,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 10], [0, 0, 0, 255]);
    assert_eq!(image.pixels[16 * 32 + 28], [204, 102, 51, 255]);
}

#[test]
fn merge_regions_object_units_offsets_and_post_filter_effects() {
    let attrs = format!(r#"{REGION} color-interpolation-filters="sRGB""#);
    let graph = r#"<feOffset dx="4" result="right"/><feMerge x="12" y="8" width="8" height="16" result="merged"><feMergeNode in="right"/><feMergeNode in="SourceGraphic"/></feMerge><feOffset in="merged" dy="2"/>"#;
    let image = render(graph, &attrs, RECT);
    for (x, y, alpha) in [
        (12, 10, 255),
        (11, 10, 0),
        (20, 10, 0),
        (12, 9, 0),
        (12, 24, 0),
    ] {
        assert_eq!(image.pixels[y * 32 + x][3], alpha, "{x}, {y}");
    }
    let object = graph
        .replace(r#"dx="4""#, r#"dx=".25""#)
        .replace(
            r#"x="12" y="8" width="8" height="16""#,
            r#"x=".25" y="0" width=".5" height="1""#,
        )
        .replace(r#"dy="2""#, r#"dy=".125""#);
    assert_eq!(
        image.pixels,
        render(
            &object,
            &format!(r#"{attrs} primitiveUnits="objectBoundingBox""#),
            RECT
        )
        .pixels
    );
    let clipped = render(
        r#"<feOffset dx="-4"/><feMerge><feMergeNode/></feMerge>"#,
        r#"x="10" y="10" width="10" height="10" filterUnits="userSpaceOnUse""#,
        RECT,
    );
    assert_eq!(clipped.pixels[10 * 32 + 10][3], 255);
    assert_eq!(clipped.pixels[10 * 32 + 16][3], 0);
    let target = format!(
        r#"<clipPath id="c"><rect width="20" height="32"/></clipPath>{}"#,
        RECT.replace(
            "<rect ",
            r#"<rect transform="translate(2 4)" clip-path="url(#c)" opacity=".5" "#
        )
    );
    let image = render(
        r#"<feOffset dx="4"/><feMerge><feMergeNode/></feMerge>"#,
        &attrs,
        &target,
    );
    assert_eq!(image.pixels[16 * 32 + 14], [204, 102, 51, 128]);
    assert_eq!(image.pixels[16 * 32 + 22], [0; 4]);
    let fractional = render(
        r#"<feOffset dx=".5" dy="-.5"/><feMerge color-interpolation-filters="sRGB"><feMergeNode/></feMerge>"#,
        REGION,
        RECT,
    );
    // The final PDF rasterizer can round partial coverage down by one byte.
    assert!(fractional.pixels[8 * 32 + 8][3].abs_diff(128) <= 1);
    assert!(fractional.pixels[7 * 32 + 8][3].abs_diff(64) <= 1);
}

#[test]
fn merge_validates_inputs_and_bounds_work_before_replacing_output() {
    for primitives in [
        r#"<feMerge><feMergeNode in="BackgroundImage"/></feMerge>"#,
        r#"<feMerge><feOffset/></feMerge>"#,
        r#"<feMerge width="-1"><feMergeNode/></feMerge>"#,
        r#"<feMerge color-interpolation-filters="bad"><feMergeNode/></feMerge>"#,
        r#"<feOffset dx="NaN"/><feMerge><feMergeNode/></feMerge>"#,
    ] {
        let (mut shell, fs) = shell(&source(primitives, REGION, RECT));
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        assert_ne!(
            shell
                .exec("rsvg-convert -o /out.png /in.svg")
                .unwrap()
                .exit_code,
            0,
            "{primitives}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
    assert!(
        render(
            r#"<feOffset dx="1e100"/><feMerge><feMergeNode/></feMerge>"#,
            REGION,
            RECT
        )
        .pixels
        .iter()
        .all(|p| *p == [0; 4])
    );
    let small = source("<feMerge><feMergeNode/></feMerge>", REGION, RECT);
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(small)], 1024 * 1024).is_ok());
    let many_nodes = format!("<feMerge>{}</feMerge>", "<feMergeNode/>".repeat(100));
    let error = safe_bash_rust::document::svg_pages_to_pdf(
        [Ok(source(&many_nodes, REGION, RECT))],
        1024 * 1024,
    )
    .unwrap_err();
    assert!(error.contains("limit"), "{error}");
}

#[test]
fn merge_does_not_clip_fractional_input_regions_twice() {
    let attrs = r#"x="8.25" y="8.25" width="12.5" height="12.5" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB""#;
    let identity = render(r#"<feGaussianBlur stdDeviation="0"/>"#, attrs, RECT);
    for graph in [
        "<feMerge><feMergeNode/></feMerge>",
        "<feOffset/><feMerge><feMergeNode/></feMerge>",
        "<feMerge><feMergeNode/></feMerge><feOffset/>",
    ] {
        let merged = render(graph, attrs, RECT);
        for (i, (a, b)) in merged.pixels.iter().zip(&identity.pixels).enumerate() {
            assert_eq!(a, b, "{graph}: {},{}", i % 32, i / 32);
        }
    }
}
