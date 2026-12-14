// GOffice 0.10.61 gog-axis.c map_linear_auto_bound, GPL-2.0-or-later.
// Expected values were produced by compiling the original C function with
// its nextafter math helpers. Archive SHA-256 and authors: chart/NOTICE.md.
use safe_bash_rust::commands::spreadsheet::chart::automatic_linear_bounds;
#[test]
fn automatic_axis_bounds_match_the_native_goffice_oracle() {
    for (minimum, maximum, expected) in [
        (0.0, 0.0, [0.0, 1.2000000000000002, 0.2, 0.04]),
        (0.0, 15.0, [0.0, 16.0, 2.0, 0.4]),
        (1.0, 5.0, [0.0, 6.0, 1.0, 0.2]),
        (-7.0, -2.0, [-8.0, 0.0, 1.0, 0.2]),
        (-3.0, 12.0, [-4.0, 14.0, 2.0, 0.4]),
        (100.0, 105.0, [99.0, 106.0, 1.0, 0.2]),
        (0.0, 1.0, [0.0, 1.2000000000000002, 0.2, 0.04]),
        (0.1, 0.3, [0.0, 0.35000000000000003, 0.05, 0.01]),
        (1e-20, 3e-20, [0.0, 3.5e-20, 5e-21, 1e-21]),
        (
            1e+300,
            1.1e+300,
            [
                9.800000000000001e+299,
                1.12e+300,
                2.0000000000000002e+298,
                4e+297,
            ],
        ),
        (7.0, 7.0, [0.0, 8.0, 1.0, 0.2]),
        (-7.0, -7.0, [-8.0, 0.0, 1.0, 0.2]),
    ] {
        let actual = automatic_linear_bounds(minimum, maximum);
        for (a, b) in actual.into_iter().zip(expected) {
            assert!(
                (a - b).abs() <= b.abs().max(f64::MIN_POSITIVE) * f64::EPSILON * 2.,
                "{minimum}..{maximum}: {actual:?} != {expected:?}"
            );
        }
    }
}

#[test]
fn unrepresentable_axis_bounds_are_rejected() {
    for (low, high) in [
        (f64::NAN, 1.),
        (0., f64::INFINITY),
        (2., 1.),
        (-f64::MAX, f64::MAX),
        (0., f64::from_bits(1)),
    ] {
        let bounds = automatic_linear_bounds(low, high);
        assert!(bounds.iter().any(|n| !n.is_finite()), "{bounds:?}");
    }
}
