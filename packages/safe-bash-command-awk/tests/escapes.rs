use safe_bash_command_awk::decode_string;

#[test]
fn byte_escapes_preserve_every_byte_and_truncate_octal_overflow() {
    for value in 0..512u16 {
        assert_eq!(decode_string(format!("\\{value:03o}").as_bytes()), [value as u8]);
        if value < 256 {
            assert_eq!(decode_string(format!("\\x{value:02x}").as_bytes()), [value as u8]);
        }
    }
}

#[test]
fn escapes_keep_digit_boundaries_controls_and_line_continuations() {
    for (source, expected) in [
        (b"\\a\\b\\f\\n\\r\\t\\v".as_slice(), b"\x07\x08\x0c\n\r\t\x0b".as_slice()),
        (b"\\x4142\\1234", b"A42S4"),
        (b"before\\\nafter", b"beforeafter"),
        (b"\\8\\9\\q\\/\\xZ", b"89q/xZ"),
        (b"end\\", b"end\\"),
        (b"\\\\\\\"", b"\\\""),
        (b"\xff\\x80\xc3\xa9", b"\xff\x80\xc3\xa9"),
    ] { assert_eq!(decode_string(source), expected); }
}
