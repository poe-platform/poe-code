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
fn groups_integer_digits_before_precision_zeroes_prefixes_and_width() {
    let locale = NumericLocale {
        thousands: ",".into(),
        ..NumericLocale::default()
    };
    // Recorded GNU Bash 5.3/glibc results under en_US.utf8.
    for (conversion, precision, flags, width, expected) in [
        ('x', None, "'", 0, "12d,687"),
        ('X', None, "'", 0, "12D,687"),
        ('o', None, "'", 0, "4,553,207"),
        ('x', None, "'#", 0, "0x12d,687"),
        ('o', None, "'#", 0, "04,553,207"),
        ('x', Some(9), "'+", 16, "      00012d,687"),
        ('d', None, "'", 0, "1,234,567"),
        ('u', None, "'", 0, "1,234,567"),
    ] {
        assert_eq!(
            format_integer(1234567, conversion, precision, flags, width, &locale).unwrap(),
            expected,
            "{conversion} {precision:?} {flags} {width}"
        );
    }
    for (conversion, expected) in [
        ('x', "12d687"),
        ('X', "12D687"),
        ('o', "4553207"),
        ('d', "1234567"),
        ('u', "1234567"),
    ] {
        assert_eq!(
            format_integer(1234567, conversion, None, "'", 0, &NumericLocale::default())
                .unwrap(),
            expected
        );
        assert_eq!(
            format_integer(1234567, conversion, None, "", 0, &locale).unwrap(),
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
