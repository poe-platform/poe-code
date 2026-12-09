use safe_bash_command_awk::format_number;

#[test]
fn integer_fields_preserve_signs_precision_and_64_bit_boundaries() {
    for (value, conversion, precision, flags, width, expected) in [
        ("0", 'o', Some(0), "#", 0, "0"),
        ("0", 'x', Some(0), "#", 0, "0"),
        ("0.5", 'x', Some(0), "#", 0, "0x0"),
        ("-0.5", 'd', None, "+0", 12, "+00000000000"),
        ("1", 'o', Some(5), "#", 12, "      000001"),
        ("-1", 'u', None, "", 0, "18446744073709551615"),
        ("-1", 'x', None, "", 0, "ffffffffffffffff"),
        ("4294967296", 'x', None, "", 0, "100000000"),
        ("9223372036854775808", 'd', None, "", 0, "9223372036854775808"),
        ("-9223372036854777856", 'u', None, "", 0, "-9.22337e+18"),
        ("18446744073709549568", 'u', None, "", 0, "18446744073709549568"),
        ("18446744073709551616", 'u', None, "", 0, "1.84467e+19"),
        ("1e20", 'd', None, "", 0, "100000000000000000000"),
        ("1e20", 'u', None, "", 0, "1e+20"),
        ("1e20", 'o', Some(5), "#", 12, "  1.0000e+20"),
        ("-1e20", 'u', None, "+0", 12, "-0000001e+20"),
    ] {
        assert_eq!(format_number(value.parse().unwrap(), conversion, precision, flags, width, |_| true).unwrap(), expected, "{value} {conversion} {precision:?} {flags} {width}");
    }
}

#[test]
fn integer_precision_and_alternate_forms_match_gnu_awk() {
    for (value, conversion, precision, flags, width, expected) in [
        (14.0, 'o', Some(5), "#", 0, "000016"),
        (14.0, 'o', Some(5), "#", 8, "  000016"),
        (14.0, 'o', Some(5), "-#", 8, "000016  "),
        (14.0, 'o', None, "#0", 5, "00016"),
        (14.0, 'o', Some(5), "", 0, "00016"),
        (0.5, 'o', Some(0), "#", 0, "00"),
        (-0.5, 'o', Some(0), "#", 0, "00"),
        (0.0, 'X', Some(0), "#", 0, "0"),
        (0.0, 'd', Some(0), "+", 0, ""),
        (0.0, 'd', Some(0), " ", 8, "        "),
    ] {
        assert_eq!(format_number(value, conversion, precision, flags, width, |_| true).unwrap(), expected);
    }
}

#[test]
fn octal_alternate_prefix_is_included_in_output_admission() {
    assert_eq!(
        format_number(14.0, 'o', Some(5), "#", 0, |length| length <= 5),
        Err("text buffer limit exceeded"),
    );
    assert_eq!(
        format_number(14.0, 'o', Some(5), "#", 0, |length| length <= 6).unwrap(),
        "000016",
    );
}
