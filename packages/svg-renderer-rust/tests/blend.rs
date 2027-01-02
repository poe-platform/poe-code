use mcp_protocol_rust::json::{Value, parse};
use svg_renderer_rust::{
    pdf,
    raster::{Options, render},
};

#[test]
fn css_blends_match_recorded_browser_pixels() {
    let Value::Array(cases) =
        parse(include_bytes!("blend-reference.json"), Default::default()).unwrap()
    else {
        panic!()
    };
    for case in cases {
        let Value::String(mode) = case.get("mode").unwrap() else {
            panic!()
        };
        let mode = String::from_utf16_lossy(mode);
        let values = |key| {
            let Value::Array(values) = case.get(key).unwrap() else {
                panic!()
            };
            values
                .iter()
                .map(|v| {
                    let Value::Number(n) = v else { panic!() };
                    *n
                })
                .collect::<Vec<_>>()
        };
        let (back, front, expected) = (values("back"), values("front"), values("expected"));
        let svg = format!(
            "<svg width='8' height='8'><rect width='8' height='8' fill='rgb({},{},{})' fill-opacity='{}'/><rect x='2' y='2' width='4' height='4' fill='rgb({},{},{})' fill-opacity='{}' style='mix-blend-mode:{mode}'/></svg>",
            back[0], back[1], back[2], back[3], front[0], front[1], front[2], front[3]
        );
        let image = render(&svg, Options::default()).unwrap();
        let pixel = &image.rgba[(4 * 8 + 4) * 4..(4 * 8 + 5) * 4];
        // Chrome quantizes premultiplied channels at each draw; this renderer
        // retains straight RGB. Two translucent draws can differ by two bytes.
        let tolerance = if back[3] > 0. && back[3] < 1. { 2. } else { 1. };
        for (actual, expected) in pixel.iter().zip(expected) {
            assert!(
                (f64::from(*actual) - expected).abs() <= tolerance,
                "{mode}: {pixel:?}, {case:?}"
            );
        }
    }
}

#[test]
fn pdf_blend_modes_remain_vector_graphics() {
    for (mode, name) in [
        ("multiply", "Multiply"),
        ("screen", "Screen"),
        ("overlay", "Overlay"),
        ("darken", "Darken"),
        ("lighten", "Lighten"),
        ("color-dodge", "ColorDodge"),
        ("color-burn", "ColorBurn"),
        ("hard-light", "HardLight"),
        ("soft-light", "SoftLight"),
        ("difference", "Difference"),
        ("exclusion", "Exclusion"),
        ("hue", "Hue"),
        ("saturation", "Saturation"),
        ("color", "Color"),
        ("luminosity", "Luminosity"),
    ] {
        let svg = format!(
            "<svg width='8' height='8'><rect width='8' height='8' fill='blue'/><rect width='6' height='6' fill='red' style='mix-blend-mode:{mode}'/></svg>"
        );
        let bytes = pdf::render(&svg, Options::default(), 100000).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains(&format!("/BM /{name}")), "{mode}");
        assert!(!text.contains("/Subtype /Image"));
        assert!(pdf::render(&svg, Options::default(), bytes.len() - 1).is_err());
    }
}

#[test]
fn blend_groups_keep_opacity_clips_gradients_and_image_compositing() {
    let Value::Array(cases) = parse(
        include_bytes!("blend-groups-reference.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for case in cases {
        let Value::String(svg) = case.get("svg").unwrap() else {
            panic!()
        };
        let svg = String::from_utf16_lossy(svg);
        let image = render(&svg, Options::default()).unwrap();
        let Value::Array(pixels) = case.get("pixels").unwrap() else {
            panic!()
        };
        for pixel in pixels {
            let Value::Array(values) = pixel else {
                panic!()
            };
            let values = values
                .iter()
                .map(|value| {
                    let Value::Number(n) = value else { panic!() };
                    *n as usize
                })
                .collect::<Vec<_>>();
            let at = (values[1] * 64 + values[0]) * 4;
            for (actual, expected) in image.rgba[at..at + 4].iter().zip(&values[2..]) {
                assert!(
                    (i32::from(*actual) - *expected as i32).abs() <= 2,
                    "{case:?}: {:?}",
                    &image.rgba[at..at + 4]
                );
            }
        }
        assert!(pdf::render(&svg, Options::default(), 100_000).is_ok());
        assert!(
            render(
                &svg,
                Options {
                    max_operations: 10,
                    ..Options::default()
                }
            )
            .is_err()
        );
    }
    assert!(render("<svg width='8' height='8'><rect width='8' height='8' style='mix-blend-mode:invented'/></svg>", Options::default()).is_err());
}
