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
    assert!(!result.used_typescript_bridge);
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
}

const RECT: &str =
    r##"<rect x="8" y="8" width="16" height="16" fill="#cc6633" filter="url(#f)"/>"##;

#[test]
fn linear_transfer_matches_recorded_librsvg_pixels_and_neighbor_control() {
    // Original librsvg 2.58.0 samples, retained without executing a host renderer.
    for (primitive, color) in [
        (
            r#"<feComponentTransfer><feFuncR type="linear" slope="0.5"/><feFuncG type="identity"/><feFuncB type="identity"/></feComponentTransfer>"#,
            [149, 102, 50, 255],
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
fn transfer_inputs_results_defaults_and_clamping() {
    for (primitives, expected) in [
        (
            r#"<feComponentTransfer><feFuncR type="linear" slope=".5"/></feComponentTransfer>"#,
            [102, 102, 51, 255],
        ),
        (
            r#"<feComponentTransfer><feFuncR type="linear"/></feComponentTransfer>"#,
            [204, 102, 51, 255],
        ),
        (
            r#"<feComponentTransfer><feFuncR type="linear" slope="-1" intercept="1"/><feFuncG type="linear" intercept="2"/><feFuncB type="linear" intercept="-2"/></feComponentTransfer>"#,
            [51, 255, 0, 255],
        ),
        (
            r#"<feComponentTransfer result="half"><feFuncR type="linear" slope=".5"/></feComponentTransfer><feComponentTransfer in="SourceGraphic"/><feComponentTransfer in="half"><feFuncG type="linear" slope="0"/></feComponentTransfer>"#,
            [102, 0, 51, 255],
        ),
        (
            r#"<feComponentTransfer><feFuncR type="linear" slope=".5"/></feComponentTransfer><feComponentTransfer><feFuncG type="linear" slope="0"/></feComponentTransfer>"#,
            [102, 0, 51, 255],
        ),
        (
            r#"<feComponentTransfer in="SourceAlpha"><feFuncB type="linear" intercept="1"/></feComponentTransfer>"#,
            [0, 0, 255, 255],
        ),
        (
            r#"<feComponentTransfer><feFuncA type="linear" slope="0"/></feComponentTransfer>"#,
            [0, 0, 0, 0],
        ),
    ] {
        let image = render(
            &format!(r#"<filter id="f" color-interpolation-filters="sRGB">{primitives}</filter>"#),
            RECT,
        );
        assert_eq!(image.pixels[16 * 32 + 16], expected, "{primitives}");
    }
}

#[test]
fn transfer_regions_transform_and_alpha_intercept() {
    // A zero-alpha source can become visible, but only inside the primitive region.
    let image = render(
        r#"<filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="20" height="20" color-interpolation-filters="sRGB"><feComponentTransfer x="4" y="4" width="8" height="8"><feFuncR type="linear" slope="0" intercept="1"/><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>"#,
        r#"<g transform="translate(4 4)" filter="url(#f)"><rect x="16" y="16" width="4" height="4"/></g>"#,
    );
    assert_eq!(image.pixels[10 * 32 + 10], [255, 0, 0, 255]);
    assert_eq!(image.pixels[6 * 32 + 6], [0; 4]);
    assert_eq!(image.pixels[18 * 32 + 18], [0; 4]);

    let image = render(
        r#"<filter id="f" primitiveUnits="objectBoundingBox" color-interpolation-filters="sRGB"><feComponentTransfer x=".25" y=".25" width=".5" height=".5"/></filter>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [204, 102, 51, 255]);
    assert_eq!(image.pixels[10 * 32 + 10], [0; 4]);
}

#[test]
fn invalid_and_unbounded_transfers_preserve_output() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for filter in [
        r#"<filter id="f"><feComponentTransfer><feFuncR type="linear" slope="NaN"/></feComponentTransfer></filter>"#,
        r#"<filter id="f"><feComponentTransfer><feFuncG type="linear" intercept="1e999"/></feComponentTransfer></filter>"#,
        r#"<filter id="f" filterUnits="userSpaceOnUse" width="1000000" height="1000000"><feComponentTransfer/></filter>"#,
    ] {
        let svg = format!(r#"<svg width="32" height="32"><defs>{filter}</defs>{RECT}</svg>"#);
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
        assert_ne!(result.exit_code, 0, "{filter}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
fn transfer_work_budget_counts_every_stage() {
    let source = |stages: usize| {
        format!(
            r#"<svg width="32" height="32"><filter id="f">{}</filter>{RECT}</svg>"#,
            "<feComponentTransfer/>".repeat(stages)
        )
    };
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(source(1))], 4 * 1024 * 1024).is_ok());
    let error =
        safe_bash_rust::document::svg_pages_to_pdf([Ok(source(128))], 4 * 1024 * 1024).unwrap_err();
    assert!(
        error.contains("component transfers exceed work limit"),
        "{error}"
    );
}

#[test]
fn transfer_chains_retain_color_space_and_empty_regions() {
    let image = render(
        r#"<filter id="f"><feComponentTransfer result="half"><feFuncR type="linear" slope=".5"/></feComponentTransfer><feComponentTransfer in="half"><feFuncR type="linear" slope="2"/></feComponentTransfer></filter>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [204, 102, 50, 255]);
    let image = render(
        r#"<filter id="f"><feComponentTransfer x="100" y="100" width="4" height="4"/><feComponentTransfer/></filter>"#,
        RECT,
    );
    assert!(image.pixels.iter().all(|pixel| *pixel == [0; 4]));
}

#[test]
fn linear_and_discrete_functions_share_inputs_and_channel_tables() {
    let image = render(
        r#"<filter id="f" color-interpolation-filters="sRGB"><feComponentTransfer result="mixed"><feFuncR type="linear" slope=".5"/><feFuncG type="discrete" tableValues="0 1"/><feFuncA type="linear" slope="1"/></feComponentTransfer><feComponentTransfer in="mixed"><feFuncB type="linear" intercept="1"/></feComponentTransfer></filter>"#,
        RECT,
    );
    assert_eq!(image.pixels[16 * 32 + 16], [102, 0, 255, 255]);
}
