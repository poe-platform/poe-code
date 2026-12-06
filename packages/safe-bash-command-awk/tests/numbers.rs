use safe_bash_command_awk::{decimal_len, parse_number};

#[test]
fn numeric_input_preserves_decimal_values_and_classification() {
    for (source, expected, numeric) in [
        ("0777", 777.0_f64, true), ("0129", 129.0, true), (".25", 0.25, true),
        ("\x0b0\x0c", 0.0, true), ("\x0c-2\x0b", -2.0, true),
        (" 1.5e2\t", 150.0, true), ("2tail", 2.0, false),
        ("1e+", 1.0, false), ("0x10", 0.0, false), ("-0x10", 0.0, false),
        ("\u{a0}2", 0.0, false), ("2\u{a0}", 2.0, false),
        ("2\0", 2.0, false), ("", 0.0, false), (" \x0b", 0.0, false),
        ("+", 0.0, false), ("-.", 0.0, false),
    ] {
        let result = parse_number(source);
        assert_eq!(result.0.to_bits(), expected.to_bits(), "{source:?}");
        assert_eq!(result.1, numeric, "{source:?}");
    }
}

#[test]
fn numeric_input_distinguishes_signed_nonfinite_values_from_invalid_text() {
    for source in ["-0", "-1e-999", "-0tail"] {
        assert_eq!(parse_number(source).0.to_bits(), (-0.0_f64).to_bits(), "{source}");
    }
    for source in ["+inf", " +INF\x0b", "1e999"] { assert_eq!(parse_number(source), (f64::INFINITY, true)); }
    for source in ["-inf", "\t-INF\x0c", "-1e999"] { assert_eq!(parse_number(source), (f64::NEG_INFINITY, true)); }
    for (source, negative) in [("+NaN", false), (" -nan ", true)] {
        let (number, numeric) = parse_number(source);
        assert!(numeric && number.is_nan());
        assert_eq!(number.is_sign_negative(), negative);
    }
    for source in ["inf", "nan", "+infjunk", "+nan\0", "+infinity"] {
        assert_eq!(parse_number(source), (0.0, false), "{source}");
    }
}

#[test]
fn decimal_tokens_end_before_incomplete_exponents_and_nonnumeric_text() {
    for (source, expected) in [("1.25e-2+3", 7), (".25", 3), ("1e+", 1), ("1.e", 2), (".", 0), ("+2", 0)] {
        assert_eq!(decimal_len(source.as_bytes()), expected, "{source}");
    }
}
