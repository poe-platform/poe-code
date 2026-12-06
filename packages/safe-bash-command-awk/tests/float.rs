use safe_bash_command_awk::format;

#[test]
fn rounds_binary64_to_even_and_preserves_negative_zero() {
    for (value, kind, precision, alternate, expected) in [
        (0.5, 'f', 0, false, "0"),
        (2.5, 'f', 0, false, "2"),
        (1.25, 'f', 1, false, "1.2"),
        (-0.0, 'f', 0, false, "-0"),
        (-0.5, 'f', 0, false, "-0"),
        (2.675, 'f', 2, false, "2.67"),
        (1e21, 'f', 0, false, "1000000000000000000000"),
        (2.5, 'e', 0, false, "2e+00"),
        (9.96875, 'e', 1, false, "1.0e+01"),
        (2.5, 'g', 0, false, "2"),
        (99.5, 'G', 2, true, "1.E+02"),
        (999.5, 'g', 3, true, "1.e+03"),
        (-99.5, 'g', 2, true, "-1.e+02"),
        (100.0, 'g', 2, true, "1.0e+02"),
        (999.5, 'g', 2, true, "1.0e+03"),
        (10.0, 'G', 1, true, "1.E+01"),
        (0.000099999, 'g', 1, false, "0.0001"),
        (0.0000099999, 'g', 1, false, "1e-05"),
        (f64::from_bits(1), 'g', 1, false, "5e-324"),
        (f64::MAX, 'g', 1, false, "2e+308"),
    ] {
        assert_eq!(
            format(value, kind, precision, alternate, |_| true).unwrap(),
            expected,
            "{value} {kind} {precision} {alternate}"
        );
    }
}

#[test]
fn general_precision_does_not_round_through_binary64_twice() {
    assert_eq!(
        format(0.000125, 'g', 100, false, |_| true).unwrap(),
        "0.000125000000000000002602085213965210641617886722087860107421875"
    );
    assert_eq!(format(0.25, 'g', 101, false, |_| true).unwrap(), "0.25");
    assert_eq!(
        format(0.25, 'f', 101, false, |_| true).unwrap(),
        format!("0.25{}", "0".repeat(99))
    );
    assert_eq!(
        format(0.25, 'e', 101, false, |_| true).unwrap(),
        format!("2.5{}e-01", "0".repeat(100))
    );
}

#[test]
fn admits_large_padding_before_allocating_and_accepts_exact_limits() {
    for kind in ['f', 'e', 'g'] {
        for alternate in [false, true] {
            for value in [0.0, -0.0, 0.25, 1e21, f64::from_bits(1), f64::MAX] {
                let expected = format(value, kind, 1100, alternate, |_| true).unwrap();
                assert_eq!(
                    format(value, kind, 1100, alternate, |length| length
                        <= expected.len())
                    .unwrap(),
                    expected
                );
                assert!(
                    format(value, kind, 1100, alternate, |length| length
                        < expected.len())
                    .is_err()
                );
            }
        }
        assert!(format(1.0, kind, 1_000_000_000, true, |length| length <= 1024).is_err());
        assert!(format(1.0, kind, usize::MAX, true, |_| true).is_err());
    }
}

#[test]
fn nonfinite_numbers_keep_their_sign_and_admit_the_complete_spelling() {
    for (number, expected) in [(f64::INFINITY, "+inf"), (f64::NEG_INFINITY, "-inf"),
        (f64::NAN, "+nan"), (f64::NAN.copysign(-1.0), "-nan")] {
        for conversion in ['d', 'i', 'u', 'o', 'x', 'X', 'f', 'F', 'e', 'E', 'g', 'G'] {
            let text = if conversion.is_ascii_uppercase() {expected.to_uppercase()} else {expected.into()};
            assert_eq!(format(number, conversion, 1000, true, |length| length <= 4).unwrap(), text);
            assert!(format(number, conversion, 0, false, |length| length <= 3).is_err());
        }
    }
}
