use safe_bash_command_numfmt::{header_count, padding_width};

#[test]
fn option_bounds_are_independent_of_pointer_width() {
    assert_eq!(header_count(b"18446744073709551615"), Some(u64::MAX));
    assert_eq!(header_count(b"18446744073709551616"), None);
    assert_eq!(padding_width(b"9223372036854775807"), Some(i64::MAX));
    assert_eq!(padding_width(b"-9223372036854775807"), Some(-i64::MAX));
    assert_eq!(padding_width(b"-9223372036854775808"), None);
    assert_eq!(padding_width(b"9223372036854775808"), None);
}

#[test]
fn options_accept_ascii_leading_space_and_require_complete_positive_magnitudes() {
    assert_eq!(header_count(b" \t\n\x0b\x0c\r+2"), Some(2));
    assert_eq!(padding_width(b" \t-2"), Some(-2));
    for input in [
        b"".as_slice(),
        b"+",
        b" -",
        b"0",
        b"-0",
        b"+0",
        b"2 ",
        b"2x",
        b"1\0",
    ] {
        assert_eq!(header_count(input), None, "{input:?}");
        assert_eq!(padding_width(input), None, "{input:?}");
    }
    assert_eq!(header_count(b"-1"), None);
    assert_eq!(header_count("\u{a0}2".as_bytes()), None);
}
