use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(body: &str) -> Vec<[u8; 4]> {
    render_source(&format!(r#"<svg width="100" height="80">{body}</svg>"#)).pixels
}
fn render_source(source: &str) -> terminal_png_rust::image::DecodedImage {
    let fs = Arc::new(MemoryVfs::new());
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
    let result = shell
        .exec("rsvg-convert -f png /in.svg -o /out.png")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
}
fn near(actual: [u8; 4], expected: [u8; 4]) {
    if actual[3] == 0 && expected[3] == 0 {
        return;
    }
    assert!(
        actual
            .iter()
            .zip(expected)
            .all(|(&a, b)| a.abs_diff(b) <= 2),
        "{actual:?} != {expected:?}"
    );
}
#[test]
fn fill_and_stroke_opacity_are_independent_and_restore_later_paint() {
    let pixels = render(
        r#"<rect x="10" y="10" width="50" height="40" fill="red" fill-opacity=".5" stroke="blue" stroke-opacity=".25" stroke-width="10"/><rect x="80" width="20" height="80" fill="green"/>"#,
    );
    near(pixels[30 * 100 + 30], [255, 0, 0, 128]);
    near(pixels[30 * 100 + 7], [0, 0, 255, 64]);
    near(pixels[30 * 100 + 12], [153, 0, 102, 159]);
    assert_eq!(pixels[30 * 100 + 90], [0, 128, 0, 255]);
}
#[test]
fn alpha_colors_multiply_paint_opacity_instead_of_becoming_opaque() {
    let pixels = render(
        r##"<rect width="30" height="80" fill="#ff000080" fill-opacity="50%"/><rect x="35" width="30" height="80" fill="rgba(0,0,255,0.25)"/><rect x="70" width="30" height="80" fill="transparent"/>"##,
    );
    near(pixels[20 * 100 + 10], [255, 0, 0, 64]);
    near(pixels[20 * 100 + 45], [0, 0, 255, 64]);
    assert_eq!(pixels[20 * 100 + 80][3], 0);
}
#[test]
fn inherited_opacity_can_be_overridden_or_reset_by_each_child() {
    let pixels = render(
        r#"<g fill="red" fill-opacity=".5"><rect width="30" height="80"/><rect x="35" width="30" height="80" fill-opacity=".25"/><rect x="70" width="30" height="80" fill-opacity="1"/></g>"#,
    );
    near(pixels[20 * 100 + 10], [255, 0, 0, 128]);
    near(pixels[20 * 100 + 45], [255, 0, 0, 64]);
    assert_eq!(pixels[20 * 100 + 80], [255, 0, 0, 255]);
}
#[test]
fn opacity_values_are_clamped_after_parsing_numbers_and_percentages() {
    let pixels = render(
        r#"<rect width="30" height="80" fill="red" fill-opacity="200%"/><rect x="35" width="30" height="80" fill="red" fill-opacity="-.5"/>"#,
    );
    assert_eq!(pixels[20 * 100 + 10], [255, 0, 0, 255]);
    assert_eq!(pixels[20 * 100 + 45][3], 0);
}
#[test]
fn text_spans_and_their_decorations_keep_transparent_paint() {
    let pixels = render(
        r##"<text x="5" y="35" font-size="30" font-family="monospace" fill="red" fill-opacity=".5" text-decoration="underline" text-decoration-color="#ff000080">M<tspan x="40" fill="blue" fill-opacity=".25">M</tspan></text>"##,
    );
    let red = pixels
        .iter()
        .filter(|p| p[0] > 240 && p[1] < 10 && p[2] < 10)
        .map(|p| p[3])
        .max()
        .unwrap();
    let blue = pixels
        .iter()
        .filter(|p| p[2] > 240 && p[0] < 10 && p[1] < 10)
        .map(|p| p[3])
        .max()
        .unwrap();
    assert!(red.abs_diff(128) <= 2, "{red}");
    assert!(blue.abs_diff(64) <= 2, "{blue}");
}

#[test]
fn original_resvg_fill_and_stroke_opacity_cases_match_expected_pixels() {
    for (source, expected) in [
        (
            include_str!("../fixtures/resvg-paint-opacity/fill-opacity-50percent.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/fill-opacity-50percent.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/fill-opacity-half-opacity.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/fill-opacity-half-opacity.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/fill-opacity-nested.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/fill-opacity-nested.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/fill-opacity-on-parent.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/fill-opacity-on-parent.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/stroke-opacity-50percent.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/stroke-opacity-50percent.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/stroke-opacity-half-opacity.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/stroke-opacity-half-opacity.png")
                .as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/stroke-opacity-nested.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/stroke-opacity-nested.png").as_slice(),
        ),
        (
            include_str!("../fixtures/resvg-paint-opacity/stroke-opacity-on-parent.svg"),
            include_bytes!("../fixtures/resvg-paint-opacity/stroke-opacity-on-parent.png").as_slice(),
        ),
    ] {
        let expected = terminal_png_rust::png::decode(expected, 1024 * 1024).unwrap();
        // resvg's fixture runner supplies a 300px viewport for viewBox-only inputs.
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        let actual = render_source(&source);
        assert_eq!(
            (actual.width, actual.height),
            (expected.width, expected.height)
        );
        // Inspect solid interiors away from anti-aliased shape boundaries.
        for y in (5..actual.height - 5).step_by(5) {
            for x in (5..actual.width - 5).step_by(5) {
                let pixel = expected.pixels[y * expected.width + x];
                if [-2isize, 0, 2].iter().all(|dy| {
                    [-2isize, 0, 2].iter().all(|dx| {
                        expected.pixels[(y as isize + dy) as usize * expected.width
                            + (x as isize + dx) as usize]
                            == pixel
                    })
                }) {
                    near(actual.pixels[y * actual.width + x], pixel);
                }
            }
        }
    }
}

#[test]
fn paint_alpha_composes_with_alpha_and_luminance_masks() {
    for (kind, alpha) in [("alpha", 64), ("luminance", 14)] {
        let pixels = render(&format!(
            r##"<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80" style="mask-type:{kind}"><rect width="100" height="80" fill="red" fill-opacity=".5"/></mask></defs><rect width="60" height="80" fill="blue" fill-opacity=".5" mask="url(#m)"/><rect x="70" width="30" height="80" fill="green"/>"##,
        ));
        near(pixels[20 * 100 + 20], [0, 0, 255, alpha]);
        assert_eq!(pixels[20 * 100 + 80], [0, 128, 0, 255]);
    }
}

#[test]
fn invalid_paint_opacity_fails_the_pdf_batch() {
    for value in ["NaN", "inf", "-inf", "bad", "50%%"] {
        let source = format!(
            r#"<svg width="10" height="10"><rect width="10" height="10" fill-opacity="{value}"/></svg>"#
        );
        let error =
            safe_bash_rust::document::svg_pages_to_pdf([Ok(source)], 1024 * 1024).unwrap_err();
        assert!(error.contains("Invalid SVG fill-opacity"), "{error}");
    }
}

#[test]
fn decoration_color_alpha_multiplies_the_declaring_spans_paint_opacity() {
    let pixels = render(
        r#"<text x="5" y="35" font-size="30" font-family="monospace" fill="green" fill-opacity=".5" style="text-decoration:underline rgba(255,0,0,.5)">MM</text>"#,
    );
    let red = pixels
        .iter()
        .filter(|p| p[0] > 240 && p[1] < 10 && p[2] < 10)
        .map(|p| p[3])
        .max()
        .unwrap();
    assert!(red.abs_diff(64) <= 2, "{red}");
}
