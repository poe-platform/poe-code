use safe_bash_command_numfmt::{FormatError, parse_format};

#[test]
fn formats_retain_signed_width_and_precision_beyond_wasm_word_size() {
    let format = parse_format(b"%-4294967296.9223372036854775807f");
    assert!(format.error.is_none());
    assert_eq!(format.width, -4294967296);
    assert_eq!(format.precision, Some(i64::MAX as u64));
    assert_eq!(parse_format(b"%9223372036854775807f").width, i64::MAX);
    assert_eq!(
        parse_format(b"%-9223372036854775808f").error,
        Some(FormatError::WidthOverflow)
    );
}

#[test]
fn escaped_percent_prefix_uses_gnu_byte_length() {
    let source = "é%%x%08.2f%%end".as_bytes();
    let format = parse_format(source);
    assert!(format.error.is_none());
    assert_eq!(&source[..format.prefix], "é%%".as_bytes());
    assert_eq!(&source[format.suffix..], b"%%end");
    assert_eq!(format.width, 8);
    assert!(format.zero);
}
