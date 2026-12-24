use safe_bash_command_numfmt::{SuffixError, fixed, parse_decimal, parse_suffix};

#[test]
fn decimal_input_preserves_precision_sign_and_suffix_position() {
    let parsed = parse_decimal(b"-.125Ki", b".", b"").unwrap();
    assert_eq!(fixed(&parsed.value, 3, false), "-0.125");
    assert_eq!(
        (parsed.end, parsed.precision, parsed.work, parsed.loss),
        (5, 3, 3, false)
    );
    let parsed = parse_decimal(b"-000.000", b".", b"").unwrap();
    assert_eq!(fixed(&parsed.value, 3, false), "-0.000");
    assert_eq!((parsed.end, parsed.precision, parsed.work), (8, 3, 6));
}

#[test]
fn leading_zeroes_do_not_use_the_significant_digit_limit() {
    let input = format!("{}1.{}1", "0".repeat(1000), "0".repeat(1000));
    let parsed = parse_decimal(input.as_bytes(), b".", b"").unwrap();
    assert_eq!(
        (parsed.work, parsed.precision, parsed.loss),
        (2002, 1001, false)
    );
    assert!(
        parse_decimal(b"1234567890123456789", b".", b"")
            .unwrap()
            .loss
    );
    assert!(
        !parse_decimal(b"123456789012345678", b".", b"")
            .unwrap()
            .loss
    );
}

#[test]
fn malformed_and_overflowing_inputs_retain_the_charged_work() {
    for (input, work) in [(b"+1".as_slice(), 0), (b"1.", 1), (b"1.-2", 2), (b"-.", 0)] {
        let error = parse_decimal(input, b".", b"").unwrap_err();
        assert!(!error.overflow, "{input:?}");
        assert_eq!(error.work, work);
    }
    let error = parse_decimal(b"1234567890123456789012345678901234", b".", b"").unwrap_err();
    assert!(error.overflow);
    assert_eq!(error.work, 33);
}

#[test]
fn suffix_lookahead_retains_field_boundaries_and_explicit_separators() {
    for mode in ["auto", "iec-i"] {
        let parsed = parse_suffix(b" \0iX", 1, mode, None).unwrap();
        assert_eq!((parsed.end, parsed.base, parsed.power), (3, 1024, 0));
        assert!(parsed.reset_precision);
    }
    let parsed = parse_suffix(b"\xc2\xb7Ki", 4, "auto", Some(b"\xc2\xb7")).unwrap();
    assert_eq!((parsed.end, parsed.base, parsed.power), (4, 1024, 1));
    assert_eq!(
        parse_suffix(b" Ki", 3, "auto", Some(b"")).unwrap_err(),
        SuffixError::Invalid
    );
    let parsed = parse_suffix(b"_", 1, "none", Some(b"_")).unwrap();
    assert_eq!(parsed.end, 1);
    assert!(!parsed.reset_precision);
}

#[test]
fn locale_separators_preserve_offsets_precision_and_charged_work() {
    let parsed =
        parse_decimal("-1\u{202f}234,50Ki".as_bytes(), b",", "\u{202f}".as_bytes()).unwrap();
    assert_eq!(fixed(&parsed.value, 2, false), "-1234.50");
    assert_eq!((parsed.end, parsed.precision, parsed.work), (11, 2, 9));
    let parsed = parse_decimal(b"1,23.4,5", b".", b",").unwrap();
    assert_eq!(fixed(&parsed.value, 1, false), "123.4");
    assert_eq!((parsed.end, parsed.work), (6, 5));
}

#[test]
fn iec_i_accepts_unscaled_input_but_requires_i_after_a_prefix() {
    let parsed = parse_suffix(b"", 0, "iec-i", None).unwrap();
    assert_eq!((parsed.end, parsed.base, parsed.power), (0, 1024, 0));
    assert!(!parsed.reset_precision);
    let parsed = parse_suffix(b"Ki", 2, "iec-i", None).unwrap();
    assert_eq!((parsed.end, parsed.base, parsed.power), (2, 1024, 1));
    assert!(parsed.reset_precision);
    assert_eq!(
        parse_suffix(b"K", 1, "iec-i", None).unwrap_err(),
        SuffixError::MissingI
    );
}
