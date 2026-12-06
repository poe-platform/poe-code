use safe_bash_command_numfmt::unit_size;

#[test]
fn unit_sizes_accept_decimal_and_binary_suffixes() {
    for (source, expected) in [
        ("1", 1), ("+1", 1), (" \t\r\n\x0b\x0c+2", 2),
        ("K", 1000), ("Ki", 1024), ("+2M", 2_000_000),
        ("2Mi", 2_097_152), ("E", 1_000_000_000_000_000_000),
        ("18446744073709551615", u64::MAX),
        ("18446744073709551K", 18_446_744_073_709_551_000),
    ] {
        assert_eq!(unit_size(source.as_bytes()), Some(expected), "{source:?}");
    }
    assert_eq!(unit_size(format!("{}1Ki", "0".repeat(1000)).as_bytes()), Some(1024));
    assert_eq!(unit_size(format!("{}1", " ".repeat(1000)).as_bytes()), Some(1));
}

#[test]
fn unit_sizes_reject_invalid_spelling_and_overflow() {
    for source in [
        "", " ", "0", "-1", "-0", "+K", " K", "1 ", "1\t", "1\n",
        "1\0", "\u{a0}1", "k", "KB", "1.5K", "1e3", "1KI", "1KiB",
        "18446744073709551616", "18446744073709552K", "16Ei", "Y", "1Yi",
    ] {
        assert_eq!(unit_size(source.as_bytes()), None, "{source:?}");
    }
}
