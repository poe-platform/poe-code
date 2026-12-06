use safe_bash_command_numfmt::{Rounding, decimal, fixed, render};

#[test]
fn decimal_parsing_rounds_each_extended_precision_step() {
    assert_eq!(
        fixed(&decimal(b"9007199254740993", b"", 0, false), 0, false),
        "9007199254740993"
    );
    assert_eq!(
        fixed(&decimal(b"8192", b"1", 12, false), 12, false),
        "8192.000000000001"
    );
    assert_eq!(fixed(&decimal(b"", b"", 0, true), 2, false), "-0.00");
}

#[test]
fn shares_scaled_and_unscaled_rounding() {
    let value = decimal(b"1000", b"", 0, false);
    let result = render(&value, None, 0, Some(1000), Rounding::FromZero, false).unwrap();
    assert_eq!((result.text.as_str(), result.power), ("1.0", 1));
    let value = decimal(b"1", b"1", 10, false);
    assert_eq!(
        render(&value, Some(0), 10, None, Rounding::Up, false)
            .unwrap()
            .text,
        "2"
    );
    let value = decimal(b"9999", b"9", 1, false);
    let result = render(&value, None, 1, Some(1000), Rounding::FromZero, false).unwrap();
    assert_eq!((result.text.as_str(), result.power), ("10", 1));
}

#[test]
fn bounds_precision_before_allocating_output() {
    let value = decimal(b"1", b"", 0, false);
    assert!(render(&value, Some(u64::MAX), 0, None, Rounding::Nearest, false).is_err());
    assert!(render(&value, Some(127), 0, Some(1000), Rounding::Nearest, false).is_err());
    assert_eq!(
        render(
            &value,
            Some(u64::MAX >> 1),
            0,
            Some(1000),
            Rounding::Nearest,
            false
        )
        .unwrap()
        .text,
        "1.000000"
    );
}
