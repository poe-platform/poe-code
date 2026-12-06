use safe_bash_command_awk::fields::{FieldWidth, scan_width};

#[test]
fn parses_fixed_widths() {
    for (source, expected) in [
        ("", vec![]),
        (" \t ", vec![]),
        ("2 3", vec![(0, 2), (0, 3)]),
        ("+2\t1:+3 2:* ", vec![(0, 2), (1, 3), (2, u32::MAX)]),
        ("4294967295", vec![(0, u32::MAX)]),
        ("\x0b2 \r3", vec![(0, 2), (0, 3)]),
        ("1:\n2", vec![(1, 2)]),
    ] {
        let mut cursor = 0;
        let mut widths = Vec::new();
        while let Some(field) = scan_width(source.as_bytes(), &mut cursor).unwrap() {
            widths.push((field.skip, field.width));
        }
        assert_eq!(widths, expected, "{source:?}");
    }
}

#[test]
fn rejects_invalid_fixed_widths() {
    for source in ["0", "0:2", "0:*", "-1", "1:0", "1: 2", "1:\t2", "1:-2", "1.5", "1:", "1:x", "+*", "2*", "1:2*", "* 2", "*\u{a0}", "2\n3", "2\r3", "2\x0b3", "2\x0c3", "\n", "4294967296", "18446744073709551616", "4294967296:2"] {
        let mut cursor = 0;
        let error = loop {
            match scan_width(source.as_bytes(), &mut cursor) {
                Ok(Some(_)) => {},
                result => break result,
            }
        };
        assert!(error.is_err(), "{source:?}");
    }
}

#[test]
fn fixed_ranges_clip_and_preserve_empty_skipped_fields() {
    let field = FieldWidth { skip: 1, width: 2 };
    let mut cursor = 0;
    assert_eq!(field.range(&mut cursor, 7), Some(1..3));
    assert_eq!(field.range(&mut cursor, 7), Some(4..6));
    assert_eq!(field.range(&mut cursor, 7), Some(7..7));
    assert_eq!(field.range(&mut cursor, 7), None);
    let mut cursor = 0;
    assert_eq!(FieldWidth { skip: u32::MAX, width: u32::MAX }.range(&mut cursor, 2), Some(2..2));
    assert_eq!(field.range(&mut 0, 0), None);
}
