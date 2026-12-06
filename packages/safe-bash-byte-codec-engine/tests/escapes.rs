use safe_bash_byte_codec_engine::escapes::{Options, ShellMode, decode};

#[test]
fn decoding_distinguishes_printf_echo_and_ansi_c_rules() {
    let options = Options {
        zero_octal: true,
        bare_octal: true,
        unicode: Some(true),
        ..Options::default()
    };
    let decoded = decode(
        br"\1|\01|\\c|\ud800|\U4000000|\x|\u|\U|\Uffffffff",
        usize::MAX,
        options,
    );
    assert_eq!(
        decoded.bytes,
        b"\x01|\x01|\\c|\xed\xa0\x80|\xfc\x84\x80\x80\x80\x80|\\x|\\u|\\U|"
    );
    assert_eq!(decoded.warnings, b"xuU");
    assert!(!decoded.stop);
    let echoed = decode(
        br"\1|\01|\cTAIL",
        usize::MAX,
        Options {
            bare_octal: false,
            ..options
        },
    );
    assert_eq!(echoed.bytes, b"\\1|\x01|");
    assert!(echoed.stop);
    let literal = decode(
        br#"a\cZ\'\"\?"#,
        usize::MAX,
        Options {
            literal: true,
            ..options
        },
    );
    assert_eq!(literal.bytes, b"a\\cZ'\"?");
    assert!(!literal.stop);
    let ansi = decode(
        "\\cé\\c@TAIL".as_bytes(),
        usize::MAX,
        Options {
            shell: Some(ShellMode::Quote),
            ..options
        },
    );
    assert_eq!(ansi.bytes, b"\x03\xa9");
    assert!(ansi.stop);
}

#[test]
fn parameter_control_escapes_do_not_consume_the_next_backslash() {
    for (input, expected) in [
        (&br"\c\\n"[..], &b"\x1c\n"[..]),
        (&br"\c\\0tail"[..], &b"\x1c"[..]),
        (&br"\c\\x41"[..], &b"\x1cA"[..]),
    ] {
        let decoded = decode(
            input,
            usize::MAX,
            Options {
                shell: Some(ShellMode::Parameter),
                unicode: Some(true),
                ..Options::default()
            },
        );
        assert_eq!(decoded.bytes, expected);
    }
    let quoted = decode(
        br"\c\\n",
        usize::MAX,
        Options {
            shell: Some(ShellMode::Quote),
            ..Options::default()
        },
    );
    assert_eq!(quoted.bytes, b"\x1cn");
}

#[test]
fn c_locale_normalizes_unicode_and_discards_values_outside_gnu_wide_range() {
    let decoded = decode(
        br"\uE9|\U200000|\U80000000|\Uffffffff",
        usize::MAX,
        Options {
            unicode: Some(false),
            ..Options::default()
        },
    );
    assert_eq!(decoded.bytes, br"\u00E9|\U00200000||");
    assert!(decoded.warnings.is_empty());
    let literal = decode(br"\uE9|\x", usize::MAX, Options::default());
    assert_eq!(literal.bytes, br"\uE9|\x");
    assert!(literal.warnings.is_empty());
}

#[test]
fn bounded_decoding_finishes_the_current_escape_without_splitting_it() {
    for offset in 1016..1025 {
        let mut source = vec![b'a'; offset];
        source.extend_from_slice(br"\U7fffffff\xFFz");
        let options = Options {
            unicode: Some(true),
            ..Options::default()
        };
        let mut bytes = Vec::new();
        let mut position = 0;
        while position < source.len() {
            let result = decode(&source[position..], 1024, options);
            assert!(result.read > 0 && result.read <= 1033);
            position += result.read;
            bytes.extend(result.bytes);
        }
        let mut expected = vec![b'a'; offset];
        expected.extend_from_slice(b"\xfd\xbf\xbf\xbf\xbf\xbf\xffz");
        assert_eq!(bytes, expected);
    }
}
