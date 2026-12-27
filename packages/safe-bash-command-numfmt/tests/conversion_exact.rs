use safe_bash_command_numfmt::{Rounding, binary, decimal, fixed, render};

#[test]
fn decimal_accumulation_preserves_each_extended_precision_rounding_step() {
    for (digits, expected) in [
        ("0", "0"),
        ("00012345", "12345"),
        ("9007199254740993", "9007199254740993"),
        ("18446744073709551615", "18446744073709551615"),
        ("18446744073709551616", "18446744073709551616"),
        ("18446744073709551619", "18446744073709551620"),
        ("184467440737095516159", "184467440737095516160"),
        (
            "999999999999999999999999999999999",
            "1000000000000000000040638980554752",
        ),
    ] {
        for negative in [false, true] {
            let actual = decimal(digits.as_bytes(), b"", 0, negative);
            assert_eq!(
                fixed(&actual, 0, false),
                format!("{}{expected}", if negative { "-" } else { "" }),
                "{digits}"
            );
        }
    }
    assert_eq!(
        fixed(
            &decimal(b"0", b"18446744073709551615", 20, false),
            20,
            false
        ),
        "0.18446744073709551615"
    );
    assert_eq!(fixed(&decimal(b"0", b"", 5000, true), 1, false), "-0.0");
}

#[test]
fn scaled_conversion_keeps_rounding_carries_and_magnitude_limits() {
    for (digits, expected, power) in [
        ("0", "0", 0),
        ("1023", "1023", 0),
        ("1024", "1.0", 1),
        ("12345", "13", 1),
        ("1048575", "1.0", 2),
        ("12345000", "12", 2),
        ("649037107316853453566312041152512", "513", 10),
    ] {
        for negative in [false, true] {
            let result = render(
                &decimal(digits.as_bytes(), b"", 0, negative),
                None,
                0,
                Some(1024),
                Rounding::FromZero,
                false,
            )
            .unwrap();
            assert_eq!(
                result.text,
                format!(
                    "{}{expected}",
                    if negative && digits != "0" { "-" } else { "" }
                ),
                "{digits}"
            );
            assert_eq!(result.power, power);
        }
    }
    let rounded_to_limit = decimal(b"999999999999999999999999999999999", b"", 0, false);
    assert!(
        render(
            &rounded_to_limit,
            None,
            0,
            Some(1024),
            Rounding::FromZero,
            false
        )
        .is_err()
    );
    let excessive = binary(1.into(), 1.into(), 110);
    assert!(render(&excessive, None, 0, Some(1024), Rounding::FromZero, false).is_err());
}

#[test]
fn iec_scaling_preserves_the_exact_binary_value_at_every_unit_boundary() {
    use safe_bash_command_numfmt::{compare, divide};
    use std::cmp::Ordering;
    let base = binary(1024.into(), 1.into(), 0);
    for exponent in -20..=109 {
        for coefficient in [1_i128, 3, 1023, 1025, 9007199254740993, 18446744073709551615] {
            for sign in [-1, 1] {
                let value = binary((coefficient * sign).into(), 1.into(), exponent - 64);
                let mut scaled = value.clone();
                let mut power = 0;
                while compare(&scaled.absolute(), &base) != Ordering::Less {
                    scaled = divide(&scaled, &base);
                    power += 1;
                }
                let actual = render(&value, None, 0, Some(1024), Rounding::FromZero, false).unwrap();
                assert_eq!(actual.scaled.coefficient, scaled.coefficient);
                assert_eq!(actual.scaled.exponent, scaled.exponent);
                assert_eq!(actual.scaled.negative_zero, scaled.negative_zero);
                assert_eq!(actual.scaled_power, power);
            }
        }
    }
    for negative in [false, true] {
        let value = decimal(b"0", b"", 0, negative);
        let actual = render(&value, None, 0, Some(1024), Rounding::FromZero, false).unwrap();
        assert_eq!(actual.scaled.exponent, value.exponent);
        assert_eq!(actual.scaled.negative_zero, negative);
        assert_eq!(actual.scaled_power, 0);
    }
}
