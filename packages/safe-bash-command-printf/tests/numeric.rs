use num_traits::Pow;
use safe_bash_command_printf::NumericLocale;
use safe_bash_command_printf::format_float;

#[test]
fn formats_extended_precision_decimal_and_hexadecimal_values() {
    for (specifier, precision, input, expected) in [
        ('f', Some(0), "9007199254740993", "9007199254740993"),
        ('f', Some(0), "18446744073709551619", "18446744073709551620"),
        ('g', None, "0x1p0", "1"),
        ('a', None, "1.5", "0xcp-3"),
        ('e', Some(20), "1e400", "1.00000000000000000003e+400"),
        ('a', None, "0x1p-16445", "0x0.000000000000001p-16385"),
    ] {
        let result = format_float(
            input,
            specifier,
            precision,
            "",
            0,
            &NumericLocale::default(),
        )
        .unwrap();
        assert_eq!(result.text, expected, "{input}");
        assert_eq!(result.error, None, "{input}");
    }
}

#[test]
fn preserves_flags_signed_zero_and_padding() {
    for (specifier, precision, flags, width, input, expected) in [
        ('e', Some(1), "+", 0, "2", "+2.0e+00"),
        ('f', Some(0), "#", 0, "2", "2."),
        ('g', None, "0", 12, "-1e-400", "-000001e-400"),
        ('A', Some(3), "#", 0, "-0x1p-1075", "-0X8.000P-1078"),
        ('f', Some(2), "+", 0, "-0", "-0.00"),
        ('g', None, "0+", 8, "inf", "    +inf"),
        ('g', Some(2), "#", 0, "99.5", "1.e+02"),
        ('g', Some(2), "#", 0, "100", "1.0e+02"),
        ('g', Some(2), "#", 0, "9.95", "9.9"),
    ] {
        assert_eq!(
            format_float(
                input,
                specifier,
                precision,
                flags,
                width,
                &NumericLocale::default()
            )
            .unwrap()
            .text,
            expected
        );
    }
}

#[test]
fn preserves_numeric_prefix_and_range_diagnostics() {
    for (input, expected, error) in [
        ("1junk", "1", "invalid number"),
        ("1e+", "1", "invalid number"),
        ("", "0", "invalid number"),
        ("  +1.25 ", "1.25", "invalid number"),
        ("1e5000", "inf", "Numerical result out of range"),
        ("-1e-5000", "-0", "Numerical result out of range"),
    ] {
        let result = format_float(input, 'g', None, "", 0, &NumericLocale::default()).unwrap();
        assert_eq!(result.text, expected, "{input}");
        assert_eq!(result.error, Some(error), "{input}");
    }
}

#[test]
fn rejects_excessive_width_and_precision_before_allocation() {
    assert_eq!(
        format_float("1", 'f', Some(101), "", 0, &NumericLocale::default()).unwrap_err(),
        "floating-point precision is too large"
    );
    assert_eq!(
        format_float("1", 'f', None, "", 1_000_001, &NumericLocale::default()).unwrap_err(),
        "format width or precision is too large"
    );
}

#[test]
fn preserves_long_numeric_prefixes() {
    let result = format_float(
        &format!("1{}", "é".repeat(3000)),
        'g',
        None,
        "",
        0,
        &NumericLocale::default(),
    )
    .unwrap();
    assert_eq!(result.text, "1");
    assert_eq!(result.error, Some("invalid number"));
}

#[test]
fn rounds_subnormal_midpoints_without_losing_the_low_bit() {
    // These values straddle half of the minimum positive extended float.
    // Preserve the low bit even when the significand shifts into subnormal range.
    for (operand, expected) in [
        ("0x1p-16446", "0x0p+0"),
        ("0x1.0000000000000001p-16446", "0x0.000000000000001p-16385"),
    ] {
        let result = format_float(operand, 'a', None, "", 0, &NumericLocale::default()).unwrap();
        assert_eq!(result.text, expected);
        assert_eq!(result.error, Some("Numerical result out of range"));
    }
}

#[test]
fn detects_tininess_after_rounding_the_full_significand() {
    for (operand, error) in [
        ("0x1.ffffffffffffffffp-16383", None),
        (
            "0x1.fffffffffffffffep-16383",
            Some("Numerical result out of range"),
        ),
    ] {
        let result = format_float(operand, 'a', None, "", 0, &NumericLocale::default()).unwrap();
        assert_eq!(result.text, "0x8p-16385");
        assert_eq!(result.error, error, "{operand}");
    }
}

#[test]
fn parses_long_float_operands_without_changing_their_value() {
    for zeros in [4094, 4095, 4096, 20000] {
        for operand in [
            format!("{}1", "0".repeat(zeros)),
            format!("1.{}", "0".repeat(zeros)),
            format!("1{}e-{zeros}", "0".repeat(zeros)),
            format!("0.{}1e{}", "0".repeat(zeros), zeros + 1),
            format!("0x{}1p0", "0".repeat(zeros)),
            format!("1e+{}0", "0".repeat(zeros)),
        ] {
            let result =
                format_float(&operand, 'g', None, "", 0, &NumericLocale::default()).unwrap();
            assert_eq!(result.text, "1", "length {}", operand.len());
            assert_eq!(result.error, None);
        }
    }
}

#[test]
fn long_significands_preserve_exact_ties_and_nonzero_tails() {
    // 1 + 2^-64 is exactly halfway between extended floats at 1.
    for midpoint in [
        "1.0000000000000000000542101086242752217003726400434970855712890625",
        "0x1.0000000000000001",
    ] {
        let exact = format!("{midpoint}{}", "0".repeat(20000));
        for (operand, expected) in [
            (exact.clone(), "0x8p-3"),
            (exact + "1", "0x8.000000000000001p-3"),
        ] {
            let result =
                format_float(&operand, 'a', None, "", 0, &NumericLocale::default()).unwrap();
            assert_eq!(result.text, expected);
            assert_eq!(result.error, None);
        }
    }
    // The smallest midpoint is 2^-16446, exactly 5^16446 * 10^-16446.
    let digits = num_bigint_dig::BigInt::from(5).pow(16446_u32).to_string();
    let midpoint = format!(
        "0.{}{}{}",
        "0".repeat(16446 - digits.len()),
        digits,
        "0".repeat(20000)
    );
    for (operand, expected) in [
        (midpoint.clone(), "0x0p+0"),
        (midpoint + "1", "0x0.000000000000001p-16385"),
    ] {
        let result = format_float(&operand, 'a', None, "", 0, &NumericLocale::default()).unwrap();
        assert_eq!(result.text, expected);
        assert_eq!(result.error, Some("Numerical result out of range"));
    }
}
