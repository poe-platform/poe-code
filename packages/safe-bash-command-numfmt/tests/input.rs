use safe_bash_command_numfmt::{fixed, parse_decimal};

#[test]
fn decimal_input_preserves_precision_sign_and_suffix_position() {
    let parsed = parse_decimal(b"-.125Ki").unwrap();
    assert_eq!(fixed(&parsed.value, 3, false), "-0.125");
    assert_eq!(
        (parsed.end, parsed.precision, parsed.work, parsed.loss),
        (5, 3, 3, false)
    );
    let parsed = parse_decimal(b"-000.000").unwrap();
    assert_eq!(fixed(&parsed.value, 3, false), "-0.000");
    assert_eq!((parsed.end, parsed.precision, parsed.work), (8, 3, 6));
}

#[test]
fn leading_zeroes_do_not_use_the_significant_digit_limit() {
    let input = format!("{}1.{}1", "0".repeat(1000), "0".repeat(1000));
    let parsed = parse_decimal(input.as_bytes()).unwrap();
    assert_eq!(
        (parsed.work, parsed.precision, parsed.loss),
        (2002, 1001, false)
    );
    assert!(parse_decimal(b"1234567890123456789").unwrap().loss);
    assert!(!parse_decimal(b"123456789012345678").unwrap().loss);
}

#[test]
fn malformed_and_overflowing_inputs_retain_the_charged_work() {
    for (input, work) in [(b"+1".as_slice(), 0), (b"1.", 1), (b"1.-2", 2), (b"-.", 0)] {
        let error = parse_decimal(input).unwrap_err();
        assert!(!error.overflow, "{input:?}");
        assert_eq!(error.work, work);
    }
    let error = parse_decimal(b"1234567890123456789012345678901234").unwrap_err();
    assert!(error.overflow);
    assert_eq!(error.work, 33);
}
