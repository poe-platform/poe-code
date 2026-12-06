use num_bigint_dig::BigInt;
use safe_bash_command_numfmt::{
    Rounding, add, binary, divide, fixed, general, multiply, negate, power, round,
};

#[test]
fn retains_extended_precision_and_directed_rounding() {
    assert_eq!(
        fixed(&binary(9007199254740993_i64.into(), 1.into(), 0), 0, false),
        "9007199254740993"
    );
    let above_one = binary(10000000001_i64.into(), 10000000000_i64.into(), 0);
    let below_one = binary(9999999999_i64.into(), 10000000000_i64.into(), 0);
    assert_eq!(fixed(&round(&above_one, Rounding::Up), 0, false), "2");
    assert_eq!(fixed(&round(&below_one, Rounding::Down), 0, false), "0");
    assert_eq!(
        fixed(
            &round(&binary((-5).into(), 2.into(), 0), Rounding::FromZero),
            0,
            false
        ),
        "-3"
    );
}

#[test]
fn rounds_binary80_halfway_values_to_even() {
    let boundary = BigInt::from(1) << 64;
    assert_eq!(
        fixed(&binary(&boundary + 1, 1.into(), 0), 0, false),
        "18446744073709551616"
    );
    assert_eq!(
        fixed(&binary(&boundary + 3, 1.into(), 0), 0, false),
        "18446744073709551620"
    );
}

#[test]
fn preserves_negative_zero_and_underflow() {
    let zero = binary(0.into(), 1.into(), 0);
    let negative = negate(&zero);
    assert_eq!(fixed(&negative, 2, false), "-0.00");
    assert_eq!(general(&negative, false), "-0");
    assert_eq!(general(&add(&negative, &negative), false), "-0");
    assert_eq!(
        general(&multiply(&zero, &binary((-1).into(), 1.into(), 0)), false),
        "-0"
    );
    assert_eq!(
        general(
            &divide(&binary((-1).into(), 1.into(), 0), &power(10, 5000)),
            false
        ),
        "-0"
    );
}

#[test]
fn formats_decimal_ties_grouping_and_notation_boundaries() {
    assert_eq!(fixed(&binary(5.into(), 2.into(), 0), 0, false), "2");
    assert_eq!(fixed(&binary(7.into(), 2.into(), 0), 0, false), "4");
    assert_eq!(
        fixed(&binary(12345675.into(), 10.into(), 0), 1, true),
        "1,234,567.5"
    );
    assert_eq!(
        general(&binary(9999995.into(), 10.into(), 0), false),
        "1e+06"
    );
    assert_eq!(general(&binary(1.into(), 10000.into(), 0), false), "0.0001");
    assert_eq!(general(&binary(1.into(), 100000.into(), 0), true), "1E-05");
}
