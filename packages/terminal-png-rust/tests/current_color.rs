use terminal_png_rust::raster::render;

#[test]
fn current_color_and_neighboring_controls_match_recorded_pixels() {
    // Exact solid regions recorded with librsvg 2.58.0 at 4x zoom.
    // Reference tools are not needed when running this regression.
    for (body, rgba, start) in [
        (
            "<g color='red'><rect width='8' height='8' fill='currentColor'/></g>",
            [255, 0, 0, 255],
            0,
        ),
        (
            "<g color='#ff0000'><rect width='8' height='8' fill='currentColor'/></g>",
            [255, 0, 0, 255],
            0,
        ),
        (
            "<rect width='8' height='8' fill='red'/>",
            [255, 0, 0, 255],
            0,
        ),
        (
            "<rect width='8' height='8' fill='#00ff00'/>",
            [0, 255, 0, 255],
            0,
        ),
        (
            "<g fill='#00ff00'><rect width='8' height='8'/></g>",
            [0, 255, 0, 255],
            0,
        ),
        (
            "<g><rect width='8' height='8' fill='red' visibility='visible'/></g>",
            [255, 0, 0, 255],
            0,
        ),
        (
            "<g transform='translate(4,4)'><rect width='4' height='4' fill='red'/></g>",
            [255, 0, 0, 255],
            16,
        ),
    ] {
        let image = render(&format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'>{body}</svg>"
        ))
        .unwrap();
        assert_eq!((image.width, image.height), (32, 32));
        for (i, pixel) in image.rgba.as_chunks::<4>().0.iter().enumerate() {
            let expected = if i % 32 >= start && i / 32 >= start {
                rgba
            } else {
                [0; 4]
            };
            assert_eq!(pixel, &expected, "{body}: pixel {i}");
        }
    }
}

#[test]
fn current_color_resolves_after_inheritance_and_inline_styles() {
    for (attrs, rgba) in [
        ("fill='currentColor'", [0, 0, 0, 255]),
        ("color='red'", [0, 0, 0, 255]),
        (
            "color='red' fill='currentColor' style='color:currentColor'",
            [0, 0, 0, 255],
        ),
        ("fill='currentColor' color='red'", [255, 0, 0, 255]),
        ("color='red' fill='currentColor'", [255, 0, 0, 255]),
        (
            "color='blue' fill='red' style='fill:currentColor;color:red'",
            [255, 0, 0, 255],
        ),
        (
            "color='blue' fill='red' style='color:red;fill:currentColor'",
            [255, 0, 0, 255],
        ),
        ("fill='currentColor' color='red' style='fill:none'", [0; 4]),
        (
            "fill='currentColor' color='red' style='fill:blue'",
            [0, 0, 255, 255],
        ),
        ("fill='CURRENTCOLOR' color='red'", [255, 0, 0, 255]),
        (
            "fill='currentColor' color='red' opacity='0.5'",
            [255, 0, 0, 128],
        ),
        (
            "fill='currentColor' color='red' fill-opacity='0.5'",
            [255, 0, 0, 128],
        ),
        ("fill='currentColor' color='red' display='none'", [0; 4]),
    ] {
        let image = render(&format!(
            "<svg width='8' height='8'><rect width='8' height='8' {attrs}/></svg>"
        ))
        .unwrap();
        assert!(
            image.rgba.as_chunks::<4>().0.iter().all(|p| p == &rgba),
            "{attrs}"
        );
    }

    let image = render(
        "<svg width='8' height='8' color='red' fill='currentColor'>
        <g color='blue'><rect width='4' height='8' color='currentColor'/></g>
        <rect x='4' width='4' height='8'/>
    </svg>",
    )
    .unwrap();
    for (i, pixel) in image.rgba.as_chunks::<4>().0.iter().enumerate() {
        assert_eq!(
            pixel,
            &if i % 32 < 16 {
                [0, 0, 255, 255]
            } else {
                [255, 0, 0, 255]
            }
        );
    }
}
