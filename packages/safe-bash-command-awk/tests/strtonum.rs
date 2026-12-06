use safe_bash_command_awk::strtonum;

#[test]
fn conversion_preserves_radix_boundaries_and_rounding() {
    for (source, expected) in [
        ("0x35d668774c43bd5", f64::from_bits(0x438aeb343ba621de)),
        ("05126666075415525057", f64::from_bits(0x4374adb61ec36aa2)),
        ("0777", 511.0), ("0777x8", 511.0), ("0777e", 777.0),
        ("0777e+", 777.0), ("0777e2", 77700.0), ("0777.5", 777.5),
        ("0129", 129.0), (" 0777", 777.0), ("-0777", -777.0),
        ("0x10000000000000000", 18446744073709551616.0),
        ("0xfffffffffffffffff", 295147905179352825856.0),
        ("07777777777777777777777", 73786976294838206464.0),
        ("\x0b2", 2.0), ("\x0c2", 2.0), ("\u{a0}2", 0.0),
    ] {
        assert_eq!(strtonum(source), expected, "{source:?}");
    }
}

#[test]
fn conversion_preserves_signed_zero_and_nonfinite_values() {
    for source in ["-0", "-0foo", "-1e-999"] {
        assert_eq!(strtonum(source).to_bits(), (-0.0_f64).to_bits(), "{source}");
    }
    for source in ["-0x", "-0X10", "+inf\0", "inf", "+infinity", "nan(payload)"] {
        assert_eq!(strtonum(source).to_bits(), 0.0_f64.to_bits(), "{source}");
    }
    for source in ["+inf", " +INF\x0b", "1e999"] { assert_eq!(strtonum(source), f64::INFINITY); }
    for source in ["-inf", "\t-INF\x0c", "-1e999"] { assert_eq!(strtonum(source), f64::NEG_INFINITY); }
    for (source, negative) in [("+NaN", false), (" -nan ", true)] {
        let value = strtonum(source);
        assert!(value.is_nan());
        assert_eq!(value.is_sign_negative(), negative);
    }
}
