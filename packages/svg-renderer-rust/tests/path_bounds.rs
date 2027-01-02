use svg_renderer_rust::path_bounds;

#[test]
fn path_bounds_reuse_the_bounded_curve_parser_without_rasterization() {
    assert_eq!(
        path_bounds("M2 3H12V8H2Z", &mut 10_000).unwrap(),
        [2., 3., 12., 8.]
    );
    let curve = path_bounds("M0 0C0 10 10 10 10 0", &mut 10_000).unwrap();
    assert!(curve[0] <= 0. && curve[2] >= 10. && curve[3] >= 7.5 && curve[3] < 7.53);
    let arc = path_bounds("M0 0A10 10 0 0 1 20 0", &mut 10_000).unwrap();
    assert!(arc[1] <= -10. && arc[1] > -10.03);
    assert!(path_bounds("M0 0L1 1", &mut 1).is_err());
    assert!(path_bounds("M0 0A1 1 0 2 1 3 4", &mut 10_000).is_err());
}

#[test]
fn transformed_bounds_use_curve_extrema_and_not_rotated_boxes() {
    use svg_renderer_rust::path_bounds_transformed;
    let rotation = |angle: f64, sx: f64, sy: f64| {
        let (sin, cos) = angle.to_radians().sin_cos();
        [cos * sx, sin * sx, -sin * sy, cos * sy, 0., 0.]
    };
    // Recorded Chrome Vega polynomial extrema; arc values use actual ellipse geometry.
    for (source, matrix, expected) in [
        (
            "M0 0C0 40 40 -20 50 5",
            rotation(31., 1., 1.),
            [-4.03591068165139, 0., 40.487993362263865, 30.03774024901327],
        ),
        (
            "M0 0Q20 40 50 0",
            rotation(30., 1.5, -0.75),
            [0., -2.027817789089229, 64.9519052838329, 37.5],
        ),
        (
            "M5 3c0 20 20 -20 30 0s20 20 30 0",
            rotation(-17., 1., 1.),
            [
                5.658638893983387,
                -16.135246539088783,
                63.03692425176551,
                6.312498244141729,
            ],
        ),
        (
            "M5 3q15 25 30 0t30 0",
            rotation(-17., 1., 1.),
            [
                5.658638893983387,
                -24.105721920144184,
                63.03692425176551,
                9.377531125330819,
            ],
        ),
        (
            "M0 0A15 15 0 0 1 30 0",
            rotation(23., 1., 1.),
            [
                0.,
                -9.139033072660894,
                28.807572801786606,
                11.721933854678213,
            ],
        ),
        (
            "M0 0A15 15 0 0 1 30 0",
            rotation(45., 1., 1.),
            [
                0.,
                -4.393398282201789,
                25.606601717798213,
                21.21320343559642,
            ],
        ),
        (
            "M0 0A0 10 0 0 1 20 10",
            rotation(30., 1., 1.),
            [0., 0., 12.320508075688775, 18.660254037844386],
        ),
        (
            "M2 3h10v5h-10z",
            [2., 0., 0., -3., 7., 11.],
            [11., -13., 31., 2.],
        ),
    ] {
        let actual = path_bounds_transformed(source, matrix, &mut 10_000).unwrap();
        for (actual, expected) in actual.into_iter().zip(expected) {
            assert!(
                (actual - expected).abs() < 1e-9,
                "{source}: {actual} != {expected}"
            );
        }
    }
}

#[test]
fn transformed_bounds_preserve_parser_errors_and_debit_the_caller_budget() {
    use svg_renderer_rust::path_bounds_transformed;
    let identity = [1., 0., 0., 1., 0., 0.];
    for source in ["M0 0Q10 20 30 0", "M0 0A5 10 20 1 0 30 0", "M0 0L1 1Z"] {
        let mut remaining = 10_000;
        path_bounds_transformed(source, identity, &mut remaining).unwrap();
        let required = 10_000 - remaining;
        assert!(required > source.len());
        assert!(path_bounds_transformed(source, identity, &mut { required - 1 }).is_err());
        assert!(path_bounds_transformed(source, identity, &mut { required }).is_ok());
    }
    for source in ["L1 2", "M0 0A1 1 0 2 1 3 4", "M0 0C1 2", "M0 0L1e999 2"] {
        assert!(path_bounds_transformed(source, identity, &mut 10_000).is_err());
    }
    assert_eq!(
        path_bounds_transformed("", identity, &mut 0).unwrap(),
        [0.; 4]
    );
    assert!(path_bounds_transformed("M0 0", [f64::NAN; 6], &mut 100).is_err());
}

#[test]
fn transformed_ellipses_handle_reflection_sweeps_and_degenerate_segments() {
    use svg_renderer_rust::path_bounds_transformed;
    for (source, matrix, expected) in [
        (
            "M10 0A10 5 0 1 1 -10 0A10 5 0 1 1 10 0",
            [0., -2., -3., 0., 7., 11.],
            [-8., -9., 22., 31.],
        ),
        (
            "M0 10A10 5 90 0 1 0 -10",
            [-2., 0., 0., 3., 0., 0.],
            [0., -30., 10., 30.],
        ),
        (
            "M0 10A10 5 90 0 0 0 -10",
            [-2., 0., 0., 3., 0., 0.],
            [-10., -30., 0., 30.],
        ),
        (
            "M1 2A5 3 17 1 0 1 2",
            [1., 0., 0., 1., 3., 4.],
            [4., 6., 4., 6.],
        ),
        (
            "M0 0Q1 2 3 0L5 0T10 0",
            [1., 0., 0., 1., 0., 0.],
            [0., 0., 10., 1.],
        ),
    ] {
        let actual = path_bounds_transformed(source, matrix, &mut 10_000).unwrap();
        for (actual, expected) in actual.into_iter().zip(expected) {
            assert!(
                (actual - expected).abs() < 1e-9,
                "{source}: {actual} != {expected}"
            );
        }
    }
}

#[test]
fn transformed_bezier_extrema_do_not_overflow_for_finite_large_coordinates() {
    use svg_renderer_rust::path_bounds_transformed;
    let matrix = [1e200, 0., 0., 1e200, 0., 0.];
    for (source, height) in [
        ("M0 0C0 1 1 1 1 0", 0.75),
        ("M0 0Q0.5 1 1 0", 0.5),
        ("M0 0C0 40 40 -20 50 5", 14.17528165688312),
    ] {
        let bounds = path_bounds_transformed(source, matrix, &mut 10_000).unwrap();
        assert!(
            (bounds[3] / 1e200 - height).abs() < 1e-12,
            "{source}: {bounds:?}"
        );
    }
}
