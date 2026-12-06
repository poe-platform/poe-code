use safe_bash_command_awk::bitwise;

#[test]
fn bitwise_preserves_word_boundaries_and_exact_results() {
    for (operation, values, expected) in [
        (b'o', [9007199254740992.0, 1.0], 1.0),
        (b'x', [9007199254740994.0, 1.0], 3.0),
        (b'c', [1.0, 0.0], 18014398509481982.0),
        (b'l', [3.0, 64.0], 0.0),
        (b'r', [3.0, 18446744073709551616.0], 0.0),
        (b'o', [18446744073709555712.0, 1.0], 4097.0),
        (b'a', [1e100, 3.0], 0.0),
    ] {
        assert_eq!(bitwise(operation, &values), Some(expected));
    }
    assert_eq!(bitwise(b'o', &[1.0, 2.0, 4.0, 8.0]), Some(15.0));
}

#[test]
fn bitwise_rejects_negative_and_nonfinite_operands() {
    for operation in *b"aoxclr" {
        for value in [-1.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
            assert_eq!(bitwise(operation, &[value, 1.0]), None);
            if operation != b'c' { assert_eq!(bitwise(operation, &[1.0, value]), None); }
        }
    }
}
