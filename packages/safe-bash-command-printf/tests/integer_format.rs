use safe_bash_command_printf::NumericLocale;
use safe_bash_command_printf::format_integer;

#[test]
fn preserves_integer_signs_prefixes_and_precision_before_padding() {
    for (value, conversion, precision, flags, width, expected) in [
        (-42, 'd', None, "+0", 8, "-0000042"),
        (42, 'i', None, " +0", 8, "+0000042"),
        (42, 'd', Some(4), "0", 8, "    0042"),
        (-42, 'd', Some(4), "-0", 8, "-0042   "),
        (42, 'd', None, " ", 0, " 42"),
        (0, 'd', Some(0), "+", 4, "   +"),
        (0, 'x', Some(0), "#", 4, "    "),
        (0, 'o', Some(0), "#", 4, "   0"),
        (42, 'o', Some(4), "#", 0, "0052"),
        (42, 'x', None, "#0", 8, "0x00002a"),
        (42, 'X', Some(4), "#0", 8, "  0X002A"),
        (42, 'u', None, "+ ", 0, "42"),
        (i64::MIN as i128, 'd', None, "", 0, "-9223372036854775808"),
        (u64::MAX as i128, 'u', None, "", 0, "18446744073709551615"),
        (u64::MAX as i128, 'x', None, "#", 0, "0xffffffffffffffff"),
    ] {
        assert_eq!(
            format_integer(
                value,
                conversion,
                precision,
                flags,
                width,
                &NumericLocale::default()
            )
            .unwrap(),
            expected
        );
    }
}

#[test]
fn rejects_integer_field_limits_before_allocating() {
    assert_eq!(
        format_integer(1, 'd', None, "", 1_000_001, &NumericLocale::default()),
        Err("format width or precision is too large")
    );
    assert_eq!(
        format_integer(1, 'd', Some(1001), "", 0, &NumericLocale::default()),
        Err("format width or precision is too large")
    );
    assert_eq!(
        format_integer(1, 'd', None, "", usize::MAX, &NumericLocale::default()),
        Err("format width or precision is too large")
    );
}
