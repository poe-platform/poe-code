use svg_renderer_rust::raster::{Options, render};

#[test]
fn non_scaling_strokes_keep_viewport_width_and_export_resolution() {
    for attr in [
        "vector-effect='non-scaling-stroke'",
        "style='vector-effect:non-scaling-stroke'",
    ] {
        let svg = format!(
            "<svg width='100' height='80'><path d='M5 10H35' transform='scale(2,3)' fill='none' stroke='black' stroke-width='4' {attr}/></svg>"
        );
        for scale in [1., 2.] {
            let image = render(
                &svg,
                Options {
                    scale,
                    ..Options::default()
                },
            )
            .unwrap();
            // Exact Chrome samples at scale 1; export scale multiplies pixels.
            for (y, expected) in [(24, 0), (27, 0), (28, 255), (31, 255), (32, 0), (35, 0)] {
                let x = (20. * scale) as usize;
                let y = (y as f64 * scale) as usize;
                assert_eq!(
                    image.rgba[(y * image.width as usize + x) * 4 + 3],
                    expected,
                    "{attr} scale {scale} y {y}"
                );
            }
        }
    }
}

#[test]
fn vector_effect_is_not_inherited_unless_requested() {
    for (attr, outside) in [("", 255), ("vector-effect='inherit'", 0)] {
        let svg = format!(
            "<svg width='100' height='80'><g transform='scale(2,3)' vector-effect='non-scaling-stroke'><path d='M5 10H35' stroke='black' stroke-width='4' {attr}/></g></svg>"
        );
        let image = render(&svg, Options::default()).unwrap();
        for (y, expected) in [(24, outside), (28, 255), (32, outside)] {
            assert_eq!(image.rgba[(y * 100 + 20) * 4 + 3], expected, "{attr} y {y}");
        }
    }
}

#[test]
fn transformed_dash_lengths_and_caps_use_viewport_coordinates() {
    for (transform, path) in [
        ("scale(2,3)", "M10 30H70"),
        ("matrix(2 1 .5 3 10 8)", "M25 43L85 73"),
        ("translate(80,60) scale(-2,-3)", "M70 30H10"),
        ("translate(70,0) rotate(90) scale(2,3)", "M40 10V70"),
    ] {
        for cap in ["butt", "square", "round"] {
            let attrs = format!(
                "fill='none' stroke='black' stroke-width='4' stroke-dasharray='6 4' stroke-dashoffset='2' stroke-linecap='{cap}'"
            );
            let svg = format!(
                "<svg width='100' height='100'><path d='M5 10H35' transform='{transform}' vector-effect='non-scaling-stroke' {attrs}/></svg>"
            );
            let expected =
                format!("<svg width='100' height='100'><path d='{path}' {attrs}/></svg>");
            let actual = render(&svg, Options::default()).unwrap();
            let expected = render(&expected, Options::default()).unwrap();
            assert!(
                actual
                    .rgba
                    .iter()
                    .zip(&expected.rgba)
                    .all(|(a, b)| a.abs_diff(*b) <= 1),
                "{transform} {cap}"
            );
        }
    }
}

#[test]
fn viewbox_scaling_preserves_stroke_width_and_gradient_coordinates() {
    let svg = "<svg width='100' height='80' viewBox='0 0 50 40'><defs><linearGradient id='g' gradientUnits='userSpaceOnUse' x1='5' x2='35'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><path d='M5 10H35' fill='none' stroke='url(#g)' stroke-width='4' vector-effect='non-scaling-stroke'/></svg>";
    let expected = "<svg width='100' height='80'><defs><linearGradient id='g' gradientUnits='userSpaceOnUse' x1='10' x2='70'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><path d='M10 20H70' fill='none' stroke='url(#g)' stroke-width='4'/></svg>";
    assert_eq!(
        render(svg, Options::default()).unwrap().rgba,
        render(expected, Options::default()).unwrap().rgba
    );
}

#[test]
fn non_scaling_strokes_remain_vector_paths_in_pdf() {
    let svg = "<svg width='100' height='80'><path d='M5 10H35' transform='scale(2,3)' stroke='black' stroke-width='4' vector-effect='non-scaling-stroke'/></svg>";
    let expected =
        "<svg width='100' height='80'><path d='M10 30H70' stroke='black' stroke-width='4'/></svg>";
    let actual = svg_renderer_rust::pdf::render(svg, Options::default(), 100_000).unwrap();
    let expected = svg_renderer_rust::pdf::render(expected, Options::default(), 100_000).unwrap();
    assert_eq!(actual, expected);
    assert!(!String::from_utf8_lossy(&actual).contains("/Subtype /Image"));
}

#[test]
fn transformed_stroke_allocation_and_dashing_use_the_shared_budget() {
    use svg_renderer_rust::raster::render_budgeted;
    let svg = "<svg width='100' height='80'><path d='M5 10H35' transform='scale(2,3)' stroke='black' stroke-width='4' stroke-dasharray='6 4' vector-effect='non-scaling-stroke'/></svg>";
    let mut remaining = 100_000;
    render_budgeted(svg, Options::default(), &mut remaining).unwrap();
    let used = 100_000 - remaining;
    let mut remaining = used - 1;
    assert!(render_budgeted(svg, Options::default(), &mut remaining).is_err());
    assert_eq!(remaining, 0);
    let mut remaining = used;
    render_budgeted(svg, Options::default(), &mut remaining).unwrap();
    assert_eq!(remaining, 0);
}
