use safe_bash_command_numfmt::{FieldError, field_ranges};

#[test]
fn ranges_are_merged_without_losing_64_bit_endpoints() {
    assert_eq!(
        field_ranges(b"3-5,1-3,7-", 3),
        Ok(vec![(1, 5), (7, u64::MAX)])
    );
    assert_eq!(
        field_ranges(b"4294967296,18446744073709551614", 2),
        Ok(vec![(4294967296, 4294967296), (u64::MAX - 1, u64::MAX - 1)])
    );
    assert_eq!(field_ranges(b"-", 1), Ok(vec![(1, u64::MAX)]));
    assert_eq!(field_ranges(b"1\t2", 2), Ok(vec![(1, 1), (2, 2)]));
}

#[test]
fn errors_retain_the_relevant_source_bytes() {
    for (source, error) in [
        (&b"0-2"[..], FieldError::NumberedFromOne),
        (&b"1--2"[..], FieldError::InvalidRange),
        (&b"3-2"[..], FieldError::DecreasingRange),
        (&b"1x"[..], FieldError::InvalidValue(b"x")),
        (
            &b"2-18446744073709551615,1"[..],
            FieldError::TooLarge(b"18446744073709551615"),
        ),
    ] {
        assert_eq!(field_ranges(source, usize::MAX), Err(error));
    }
}

#[test]
fn limits_charge_ranges_before_merging() {
    assert_eq!(field_ranges(b"1,1", 1), Err(FieldError::Limit));
    assert_eq!(field_ranges(b"1,1", 2), Ok(vec![(1, 1)]));
    assert_eq!(field_ranges(b"1", 0), Err(FieldError::Limit));
}
