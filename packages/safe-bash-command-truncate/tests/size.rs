use safe_bash_command_truncate::{Mode, Size, SizeError, SizeErrorKind, parse_size};

#[test]
fn signed_bounds_and_units_do_not_depend_on_pointer_width() {
    for (input, value) in [
        ("9223372036854775807", i64::MAX),
        ("-9223372036854775808", i64::MIN),
        ("+9223372036854775807", i64::MAX),
        ("-8E", i64::MIN),
        ("1KiB", 1024),
        ("1KB", 1000),
        ("MD", 1_000_000),
        ("0Q", 0),
        ("0QiB", 0),
        ("-0QB", 0),
    ] {
        let result = parse_size(input.as_bytes(), Mode::Absolute).unwrap();
        assert_eq!(result.value, value, "{input}");
        assert_eq!(
            result.mode,
            if input.starts_with(['+', '-']) {
                Mode::Relative
            } else {
                Mode::Absolute
            }
        );
    }
    for input in [
        "9223372036854775808",
        "-9223372036854775809",
        "8E",
        "Q",
        "1QiB",
        "184467440737095516160",
    ] {
        assert_eq!(
            parse_size(input.as_bytes(), Mode::Absolute)
                .unwrap_err()
                .kind,
            SizeErrorKind::Overflow,
            "{input}"
        );
    }
}

#[test]
fn complete_suffix_and_numeric_grammar_precedes_overflow() {
    for prefix in [
        "k", "K", "m", "M", "g", "G", "t", "T", "P", "E", "Z", "Y", "R", "Q",
    ] {
        for tail in ["", "B", "D", "iB"] {
            assert_eq!(
                parse_size(format!("0{prefix}{tail}").as_bytes(), Mode::Absolute)
                    .unwrap()
                    .value,
                0
            );
        }
    }
    for input in [
        "",
        "+",
        "-",
        "+K",
        "-K",
        "1 ",
        "1\0",
        "1b",
        "1e",
        "1kiB!",
        "184467440737095516160x",
        "1é",
    ] {
        assert_eq!(
            parse_size(input.as_bytes(), Mode::Absolute)
                .unwrap_err()
                .kind,
            SizeErrorKind::Invalid,
            "{input:?}"
        );
    }
    assert_eq!(
        parse_size(b"\xff", Mode::Absolute),
        Err(SizeError {
            kind: SizeErrorKind::Invalid,
            start: 0
        })
    );
}

#[test]
fn modifiers_retain_state_and_numeric_diagnostic_offsets() {
    for (input, previous, value, mode) in [
        (" \t\n\x0b\x0c\r< \t2", Mode::Absolute, 2, Mode::Maximum),
        (">4", Mode::Relative, 4, Mode::Minimum),
        ("/3", Mode::Absolute, 3, Mode::Down),
        ("%3", Mode::Maximum, 3, Mode::Up),
        ("3", Mode::Relative, 3, Mode::Relative),
        ("3", Mode::Down, 3, Mode::Down),
        (" -2", Mode::Absolute, -2, Mode::Relative),
    ] {
        assert_eq!(
            parse_size(input.as_bytes(), previous),
            Ok(Size { value, mode }),
            "{input:?}"
        );
    }
    for input in ["<-1", ">+1", "/-0", "%+2"] {
        assert_eq!(
            parse_size(input.as_bytes(), Mode::Absolute)
                .unwrap_err()
                .kind,
            SizeErrorKind::MultipleModifiers
        );
    }
    assert_eq!(
        parse_size(b"+1", Mode::Relative).unwrap_err().kind,
        SizeErrorKind::MultipleModifiers
    );
    assert_eq!(
        parse_size(b"0", Mode::Down).unwrap_err().kind,
        SizeErrorKind::DivisionByZero
    );
    assert_eq!(
        parse_size(b"% 0", Mode::Absolute).unwrap_err().kind,
        SizeErrorKind::DivisionByZero
    );
    assert_eq!(
        parse_size(b" \t<  1x", Mode::Absolute),
        Err(SizeError {
            kind: SizeErrorKind::Invalid,
            start: 5
        })
    );
}
