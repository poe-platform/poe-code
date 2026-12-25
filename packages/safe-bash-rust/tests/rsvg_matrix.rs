use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SWAP: &str = "0 0 1 0 0 0 1 0 0 0 1 0 0 0 0 0 0 0 1 0";
const IDENTITY: &str = "1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0";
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
fn render(source: &str) -> terminal_png_rust::image::DecodedImage {
    let (mut shell, fs) = shell(source);
    let result = shell.exec("rsvg-convert -o /out.png /in.svg").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap()
}

#[test]
fn channel_matrix_matches_recorded_librsvg_pixels_and_flood_control() {
    // Recorded native librsvg 2.58.0 RGBA samples, including its 8-bit
    // linearRGB conversion (blue 51 becomes red 50). No host tool is invoked.
    for (primitive, color, corner) in [
        (
            format!(r#"<feColorMatrix type="matrix" values="{SWAP}"/>"#),
            [50, 102, 204, 255],
            [0; 4],
        ),
        (
            r#"<feFlood flood-color="red"/>"#.into(),
            [255, 0, 0, 255],
            [255, 0, 0, 255],
        ),
    ] {
        let image = render(&source(
            &primitive,
            r#"x="0" y="0" width="32" height="32" filterUnits="userSpaceOnUse""#,
            RECT,
        ));
        assert_eq!((image.width, image.height), (32, 32));
        for (x, y, expected) in [
            (0, 0, corner),
            (8, 8, color),
            (16, 16, color),
            (24, 24, corner),
        ] {
            assert_eq!(image.pixels[y * 32 + x], expected, "{primitive}: {x},{y}");
        }
    }
}

#[test]
fn matrix_inputs_results_and_straight_alpha() {
    let srgb = r#"color-interpolation-filters="sRGB""#;
    let swap = format!(r#"<feColorMatrix values="{SWAP}" result="swapped"/>"#);
    for (primitives, expected) in [
        ("<feColorMatrix/>".into(), [204, 102, 51, 255]),
        (
            format!(r#"{swap}<feColorMatrix values="{SWAP}"/>"#),
            [204, 102, 51, 255],
        ),
        (
            format!(r#"{swap}<feColorMatrix in="SourceGraphic"/><feColorMatrix in="swapped"/>"#),
            [51, 102, 204, 255],
        ),
        (
            format!(r#"{swap}<feColorMatrix in="SourceAlpha"/>"#),
            [0, 0, 0, 255],
        ),
        (
            format!(
                r#"{swap}<feColorMatrix values="{SWAP}" result="swapped"/><feColorMatrix in="swapped"/>"#
            ),
            [204, 102, 51, 255],
        ),
        (
            r#"<feColorMatrix values="2 0 0 0 0 0 0 0 0 -1 0 0 0 0 .5 0 0 0 .5 0"/>"#.into(),
            [255, 0, 128, 128],
        ),
    ] {
        let image = render(&source(&primitives, srgb, RECT));
        let actual = image.pixels[16 * 32 + 16];
        assert!(
            actual.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 1),
            "{primitives}: {actual:?}"
        );
    }
    let translucent = RECT.replace(r#"fill="#, r#"fill-opacity=".5" fill="#);
    let image = render(&source(
        &format!(r#"<feColorMatrix values="{SWAP}"/>"#),
        srgb,
        &translucent,
    ));
    let actual = image.pixels[16 * 32 + 16];
    assert!(
        actual
            .iter()
            .zip([51, 102, 204, 128])
            .all(|(a, b)| a.abs_diff(b) <= 1),
        "{actual:?}"
    );
}

#[test]
fn matrix_regions_offsets_transforms_and_primitive_units() {
    // Constant opaque blue must fill transparent input only inside the subregion.
    let matrix = "0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 1";
    for (attrs, region) in [
        (
            r#"primitiveUnits="userSpaceOnUse""#,
            r#"x="12" y="8" width="8" height="16""#,
        ),
        (
            r#"primitiveUnits="objectBoundingBox""#,
            r#"x=".25" y="0" width=".5" height="1""#,
        ),
    ] {
        let image = render(&source(
            &format!(
                r#"<feColorMatrix values="{matrix}" {region}/><feColorMatrix values="{IDENTITY}"/>"#
            ),
            attrs,
            &RECT.replace("<rect ", r#"<rect transform="translate(4 0)" "#),
        ));
        assert_eq!(image.pixels[16 * 32 + 14], [0; 4]);
        assert_eq!(image.pixels[16 * 32 + 18], [0, 0, 255, 255]);
        assert_eq!(image.pixels[16 * 32 + 26], [0; 4]);
    }
    let image = render(&source(
        &format!(r#"<feColorMatrix values="{matrix}"/>"#),
        r#"filterUnits="userSpaceOnUse" x="4" y="4" width="12" height="12""#,
        RECT,
    ));
    assert_eq!(image.pixels[6 * 32 + 6], [0, 0, 255, 255]);
    assert_eq!(image.pixels[18 * 32 + 18], [0; 4]);
}

#[test]
fn invalid_or_excessive_matrices_preserve_output() {
    for primitive in [
        r#"<feColorMatrix values="1 2"/>"#.to_owned(),
        format!(
            r#"<feColorMatrix values="{}"/>"#,
            IDENTITY.replacen('1', "NaN", 1)
        ),
        format!(
            r#"<feColorMatrix values="{}"/>"#,
            IDENTITY.replacen('1', "1e999", 1)
        ),
        r#"<feColorMatrix in="missing"/>"#.into(),
        r#"<feColorMatrix width="-1"/>"#.into(),
        "<feColorMatrix/>".repeat(2000),
    ] {
        let (mut shell, fs) = shell(&source(&primitive, "", RECT));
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
    let oversized = source(
        "<feColorMatrix/>",
        r#"filterUnits="userSpaceOnUse" width="1000000" height="1000000""#,
        RECT,
    );
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(oversized)], 64 * 1024).is_err());
}

#[test]
fn matrix_color_spaces_alpha_inputs_and_effect_order() {
    let matrix = r#"<feColorMatrix values="0 0 0 0 .5 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"/>"#;
    for (attrs, red) in [("", 188), (r#"color-interpolation-filters="sRGB""#, 128)] {
        let image = render(&source(matrix, attrs, RECT));
        assert_eq!(image.pixels[16 * 32 + 16], [red, 0, 0, 255]);
    }
    let alpha =
        r#"<feColorMatrix in="SourceAlpha" values="0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"/>"#;
    let image = render(&source(
        alpha,
        r#"color-interpolation-filters="sRGB""#,
        &RECT.replace("<rect ", r#"<rect fill-opacity=".5" "#),
    ));
    assert_eq!(image.pixels[16 * 32 + 16], [128, 0, 0, 128]);
    let body = format!(
        r#"<clipPath id="c"><rect width="16" height="32"/></clipPath><g opacity=".5" clip-path="url(#c)">{RECT}</g>"#
    );
    let image = render(&source(
        &format!(r#"<feColorMatrix values="{SWAP}"/>"#),
        r#"color-interpolation-filters="sRGB""#,
        &body,
    ));
    assert_eq!(image.pixels[16 * 32 + 20], [0; 4]);
    let actual = image.pixels[16 * 32 + 12];
    assert!(
        actual
            .iter()
            .zip([51, 102, 204, 128])
            .all(|(a, b)| a.abs_diff(b) <= 1),
        "{actual:?}"
    );
}
