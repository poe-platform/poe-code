use svg_renderer_rust::raster::{Options, render};

#[test]
fn open_circle_butt_caps_meet_without_a_seam() {
    let svg = "<svg width='24' height='24'><path transform='translate(12,12)' d='M5,0A5,5,0,1,1,-5,0A5,5,0,1,1,5,0' fill='none' stroke='black' stroke-width='10'/></svg>";
    let image = render(svg, Options::default()).unwrap();
    // Chrome gives full coverage here, inside the outer radius and away from
    // the antialiased silhouette. Returning to the start does not close a path.
    for y in [11, 12] {
        for x in 17..21 {
            assert_eq!(image.rgba[(y * 24 + x) * 4 + 3], 255, "({x}, {y})");
        }
    }
}

#[test]
fn dash_covering_a_whole_curve_retains_its_endpoint_caps() {
    let svg = "<svg width='24' height='24'><path transform='translate(12,12)' d='M5,0A5,5,0,1,1,-5,0A5,5,0,1,1,5,0' fill='none' stroke='black' stroke-width='10' stroke-dasharray='100 1'/></svg>";
    let image = render(svg, Options::default()).unwrap();
    for y in [11, 12] {
        for x in 17..21 {
            assert_eq!(image.rgba[(y * 24 + x) * 4 + 3], 255, "({x}, {y})");
        }
    }
}

#[test]
fn curve_caps_use_the_endpoint_tangent_for_all_cap_styles() {
    for path in [
        "M5 0A5 5 0 0 1 -5 0",
        "M5 0C5 7 -5 7 -5 0",
        "M5 0Q5 10 -5 0",
        "M5 0L5 0C5 0 5 7 -5 0",
    ] {
        for (cap, above, corner) in [("butt", 0, 0), ("square", 255, 255), ("round", 255, 0)] {
            let svg = format!(
                "<svg width='48' height='48'><path transform='translate(24,24)' d='{path}' fill='none' stroke='black' stroke-width='10' stroke-linecap='{cap}'/></svg>"
            );
            let image = render(&svg, Options::default()).unwrap();
            // Recorded Chrome coverage at the start cap: above the butt plane,
            // in the square-only corner, and just inside the curve body.
            for (x, y, alpha) in [(32, 23, above), (33, 19, corner), (32, 24, 255)] {
                assert_eq!(
                    image.rgba[(y * 48 + x) * 4 + 3],
                    alpha,
                    "{path} {cap} ({x},{y})"
                );
            }
        }
    }
}

#[test]
fn coincident_open_endpoints_still_use_caps_instead_of_a_closing_join() {
    for (close, cap, expected) in [
        ("", "butt", 0),
        ("", "square", 255),
        ("", "round", 255),
        ("Z", "butt", 255),
        ("Z", "square", 255),
        ("Z", "round", 255),
    ] {
        let svg = format!(
            "<svg width='48' height='48'><path transform='translate(24,24)' d='M0 0L8 0L8 8L0 0{close}' fill='none' stroke='black' stroke-width='10' stroke-linecap='{cap}'/></svg>"
        );
        let image = render(&svg, Options::default()).unwrap();
        assert_eq!(
            image.rgba[(22 * 48 + 20) * 4 + 3],
            expected,
            "{close} {cap}"
        );
    }
}

#[test]
fn thin_and_thick_open_and_closed_circles_keep_their_silhouettes() {
    for width in [1, 2, 8, 10] {
        for close in ["", "Z"] {
            let svg = format!(
                "<svg width='48' height='48'><path transform='translate(24,24)' d='M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0{close}' fill='none' stroke='black' stroke-width='{width}'/></svg>"
            );
            let image = render(&svg, Options::default()).unwrap();
            let alpha = |x: usize, y: usize| image.rgba[(y * 48 + x) * 4 + 3];
            assert_eq!(alpha(35, 24), 0);
            if width <= 2 {
                assert_eq!(alpha(24, 24), 0);
                assert!(alpha(29, 23).abs_diff(alpha(29, 24)) <= 1);
            } else {
                assert_eq!(alpha(31, 23), 255);
                assert_eq!(alpha(31, 24), 255);
            }
        }
    }
}

#[test]
fn curve_caps_transform_with_the_stroke() {
    for path in [
        "M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0",
        "M5 0C5 7 -5 7 -5 0C-5 -7 5 -7 5 0",
        "M5 0Q5 10 -5 0Q5 -10 5 0",
    ] {
        let svg = format!(
            "<svg width='48' height='48'><path transform='translate(24,24) rotate(35) skewX(20) scale(1.4,.8)' d='{path}' fill='none' stroke='black' stroke-width='6'/></svg>"
        );
        let image = render(&svg, Options::default()).unwrap();
        // Interior samples recorded from Chrome, away from silhouette AA.
        for (x, y) in [(29, 23), (29, 24), (20, 22)] {
            assert_eq!(image.rgba[(y * 48 + x) * 4 + 3], 255, "{path} ({x},{y})");
        }
    }
}

#[test]
fn stroked_curve_caps_and_dash_splitting_respect_the_shared_work_budget() {
    use svg_renderer_rust::raster::render_budgeted;
    let svg = "<svg width='48' height='48'><path transform='translate(24,24)' d='M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0' fill='none' stroke='black' stroke-width='10' stroke-linecap='square' stroke-dasharray='10 1'/></svg>";
    let mut remaining = 100_000;
    render_budgeted(svg, Options::default(), &mut remaining).unwrap();
    let used = 100_000 - remaining;
    assert!(used > 0 && used < 100_000);
    let mut remaining = used - 1;
    assert!(render_budgeted(svg, Options::default(), &mut remaining).is_err());
    assert_eq!(remaining, 0);
    let mut remaining = used;
    render_budgeted(svg, Options::default(), &mut remaining).unwrap();
    assert_eq!(remaining, 0);
}

#[test]
fn rounded_curve_joins_do_not_extend_butt_or_square_caps() {
    for path in [
        "M5 0A5 5 0 0 1 -5 0",
        "M5 0C5 7 -5 7 -5 0",
        "M5 0Q5 10 -5 0",
    ] {
        for (cap, above, corner) in [("butt", 0, 0), ("square", 255, 255), ("round", 255, 0)] {
            let svg = format!(
                "<svg width='48' height='48'><path transform='translate(24,24)' d='{path}' fill='none' stroke='black' stroke-width='10' stroke-linejoin='round' stroke-linecap='{cap}'/></svg>"
            );
            let image = render(&svg, Options::default()).unwrap();
            // Chrome canvas samples: outside the cap, square-only corner, body.
            for (x, y, expected) in [(32, 23, above), (33, 19, corner), (32, 24, 255)] {
                assert_eq!(
                    image.rgba[(y * 48 + x) * 4 + 3],
                    expected,
                    "{path} {cap} ({x},{y})"
                );
            }
        }
    }
}
