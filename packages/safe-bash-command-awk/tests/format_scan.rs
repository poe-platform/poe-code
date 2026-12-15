use safe_bash_command_awk::{scan_format, FormatAmount, FormatError};

#[test]
fn fields_share_flags_width_precision_and_length_modifiers() {
    for (source, width, precision, conversion) in [
        ("%d", FormatAmount::Literal(0), None, b'd'),
        ("%+012.5d", FormatAmount::Literal(12), Some(FormatAmount::Literal(5)), b'd'),
        ("%*.*f", FormatAmount::Argument, Some(FormatAmount::Argument), b'f'),
        ("%.s", FormatAmount::Literal(0), Some(FormatAmount::Literal(0)), b's'),
        ("%ld", FormatAmount::Literal(0), None, b'd'),
        ("%hd", FormatAmount::Literal(0), None, b'd'),
        ("%Lf", FormatAmount::Literal(0), None, b'f'),
        ("%4294967296u", FormatAmount::Literal(4294967296), None, b'u'),
    ] {
        let field = scan_format(source.as_bytes(), 0).unwrap();
        assert_eq!((field.end, field.width, field.precision, field.conversion), (source.len(), width, precision, conversion), "{source}");
    }
    let field = scan_format(b"prefix:%-+ #012.5x:suffix", 7).unwrap();
    assert_eq!(field.end, 18);
    assert_eq!(field.flags, "-+ #0");
}

#[test]
fn scanner_rejects_unsupported_and_excessive_fields_without_wrapping() {
    for source in ["%", "%q", "%lld", "%..d"] {
        assert_eq!(scan_format(source.as_bytes(), 0), Err(FormatError::Unsupported), "{source}");
    }
    for source in ["%9007199254740992d", "%.9007199254740992g", "%9999999999999999999999999999999999s"] {
        assert_eq!(scan_format(source.as_bytes(), 0), Err(FormatError::Excessive), "{source}");
    }
}

#[test]
fn gnu_fields_scan_positions_hexadecimal_and_grouping() {
    let field = scan_format(b"%3$'0*1$.*2$A", 0).unwrap();
    assert_eq!(field.position, Some(3));
    assert_eq!(field.flags, "'0");
    assert_eq!(field.width, FormatAmount::Positioned(1));
    assert_eq!(field.precision, Some(FormatAmount::Positioned(2)));
    assert_eq!(field.conversion, b'A');
    assert_eq!(field.end, 13);
    for source in ["%0$d", "%1$*0$d", "%$d", "%1$.*0$f"] {
        assert_eq!(scan_format(source.as_bytes(), 0), Err(FormatError::Unsupported), "{source}");
    }
    for source in ["%9007199254740992$d", "%1$*9007199254740992$d"] {
        assert_eq!(scan_format(source.as_bytes(), 0), Err(FormatError::Excessive), "{source}");
    }
}
