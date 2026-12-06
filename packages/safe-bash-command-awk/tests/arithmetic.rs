use safe_bash_command_awk::arithmetic;

#[test]
fn arithmetic_preserves_nonfinite_results_and_portable_power_rounding() {
    for (operator, left, right, expected) in [
        (b'^', 1.0, f64::NAN, 1.0),
        (b'^', -1.0, f64::INFINITY, 1.0),
        (b'^', 2.5, 2.5, 9.882117688026186),
        (b'^', 0.0, -1.0, f64::INFINITY),
        (b'*', -0.0, 1.0, -0.0),
        (b'*', f64::MAX, 2.0, f64::INFINITY),
        (b'/', 1.0, f64::NEG_INFINITY, -0.0),
    ] {
        assert_eq!(arithmetic(operator, left, right).to_bits(), expected.to_bits());
    }
    assert!(arithmetic(b'-', f64::INFINITY, f64::INFINITY).is_nan());
    assert!(arithmetic(b'+', f64::NAN, 1.0).is_nan());
}
