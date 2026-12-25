use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn legacy_locales_reverse_original_character_bytes_across_chunks() {
    // Recorded util-linux 2.41.5 and portable rev outputs; no host locales needed.
    for (locale, input, expected) in [
        ("en_US.ISO-8859-1", b"abc\n".as_slice(), b"cba\n".as_slice()),
        ("en_US.ISO-8859-1", b"A\xe9Z\n", b"Z\xe9A\n"),
        (
            "fr_FR.iso8859-1@custom",
            b"A\x80\xffZ\n\nA\xe9",
            b"Z\xff\x80A\n\n\xe9A",
        ),
        ("pl_PL.ISO-8859-2", b"a\xb1\n", b"\xb1a\n"),
        ("en_US.SHIFT_JIS", b"abc\n", b"cba\n"),
        (
            "ja_JP.SHIFT_JIS",
            b"A\x82\xa0\x82\xa2Z\n",
            b"Z\x82\xa2\x82\xa0A\n",
        ),
        (
            "ja_JP.SJIS",
            b"a\xa6\x82\xa0\n\n\x82\xa2Z",
            b"\x82\xa0\xa6a\n\nZ\x82\xa2",
        ),
        (
            "ja_JP.EUC-JP",
            b"a\xa4\xa2\xa4\xa4\n",
            b"\xa4\xa4\xa4\xa2a\n",
        ),
    ] {
        for chunk_size in [1, 2, 7, 65536] {
            let result = shell()
                .exec_with_stream(
                    &format!("LC_ALL={locale} rev"),
                    input
                        .chunks(chunk_size)
                        .map(|chunk| Ok(chunk.to_vec()))
                        .collect::<Vec<_>>()
                        .into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale}/{chunk_size}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{locale}/{chunk_size}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn legacy_locales_obey_precedence_and_preserve_virtual_file_bytes() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("printf 'A\\202\\240Z\\n' > input")
            .unwrap()
            .exit_code,
        0
    );
    for locale in [
        "LC_ALL=ja_JP.SHIFT_JIS LC_CTYPE=C LANG=C.UTF-8",
        "LC_ALL='' LC_CTYPE=ja_JP.SJIS LANG=C.UTF-8",
        "LC_ALL='' LC_CTYPE='' LANG=ja_JP.SHIFT_JIS",
    ] {
        let result = shell
            .exec(&format!("{locale} rev input > output; cat output"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), b"Z\x82\xa0A\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn malformed_legacy_records_fail_without_emitting_partial_characters() {
    for (locale, invalid) in [
        ("ja_JP.SHIFT_JIS", b"\x82".as_slice()),
        ("ja_JP.SHIFT_JIS", b"\x82\x20"),
        ("ja_JP.SHIFT_JIS", b"\xff"),
        ("ja_JP.EUC-JP", b"\xa4"),
        ("ja_JP.EUC-JP", b"\xa4\x20"),
    ] {
        for suffix in [b"".as_slice(), b"\nlater\n"] {
            for chunk_size in [1, 7, 65536] {
                let input = [b"good\na", invalid, suffix].concat();
                let result = shell()
                    .exec_with_stream(
                        &format!("LC_ALL={locale} rev"),
                        input
                            .chunks(chunk_size)
                            .map(|chunk| Ok(chunk.to_vec()))
                            .collect::<Vec<_>>()
                            .into_iter(),
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{locale}/{input:?}/{chunk_size}");
                assert_eq!(result.stdout, "doog\n");
                assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn legacy_encoding_failures_stop_reading_streams_and_later_files() {
    let result = shell()
        .exec_with_stream(
            "LC_ALL=ja_JP.SHIFT_JIS rev",
            std::iter::once(Ok(b"good\na\x82\x20\nlater\n".to_vec()))
                .chain(std::iter::from_fn(|| panic!("read after malformed record"))),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "doog\n");
    assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
    assert!(!result.used_typescript_bridge);

    let mut shell = shell();
    assert_eq!(
        shell
            .exec("printf 'good\\na\\202\\040\\n' > bad; printf 'later\\n' > later")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell
        .exec("LC_ALL=ja_JP.SHIFT_JIS rev bad later missing")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "doog\n");
    assert_eq!(result.stderr, "rev: bad: Illegal byte sequence\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn named_ascii_locales_keep_strict_validation() {
    for locale in ["en_US.ASCII", "en_US.US-ASCII", "en_US.ANSI_X3.4-1968"] {
        for (input, code) in [(b"abc\n".as_slice(), 0), (b"a\xe9\n", 1)] {
            let result = shell()
                .exec_with_stream(
                    &format!("LC_ALL={locale} rev"),
                    [Ok(input.to_vec())].into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, code, "{locale}: {result:?}");
            assert_eq!(result.stdout, if code == 0 { "cba\n" } else { "" });
            assert_eq!(
                result.stderr,
                if code == 0 {
                    ""
                } else {
                    "rev: stdin: Illegal byte sequence\n"
                }
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn unsupported_encodings_are_rejected_before_reading_input() {
    for locale in [
        "ja_JP.ISO-2022-JP",
        "en_US.UTF-16LE",
        "en_US.UTF-16BE",
        "en_US.UTF-7",
        "en_US.unknown",
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("LC_ALL={locale} rev"),
                std::iter::from_fn(|| panic!("unsupported locale read input")),
            )
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("rev: unsupported character encoding locale: '{locale}'\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn legacy_records_keep_streaming_output_limits_and_nul_delimiters() {
    let input = [
        b"A".as_slice(),
        &b"\x82\xa0".repeat(32768),
        b"Z\0a\n\x82\xa2",
    ]
    .concat();
    let expected = [
        b"Z".as_slice(),
        &b"\x82\xa0".repeat(32768),
        b"A\0\x82\xa2\na",
    ]
    .concat();
    for max_output_bytes in [input.len(), input.len() - 1] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 7,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "LC_ALL=ja_JP.SHIFT_JIS rev -0",
            input
                .chunks(7)
                .map(|chunk| Ok(chunk.to_vec()))
                .collect::<Vec<_>>()
                .into_iter(),
        );
        if max_output_bytes < input.len() {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn legacy_records_keep_file_input_limits_and_stream_read_errors() {
    for max_input_bytes in [5, 4] {
        let mut shell = shell();
        assert_eq!(
            shell
                .exec("printf 'A\\202\\240Z\\n' > input")
                .unwrap()
                .exit_code,
            0
        );
        shell.set_limits(ShellLimits {
            max_input_bytes,
            ..Default::default()
        });
        let result = shell.exec("LC_ALL=ja_JP.SHIFT_JIS rev input");
        if max_input_bytes == 4 {
            assert!(result.unwrap_err().contains("maxInputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(stream_string_to_bytes(&result.stdout), b"Z\x82\xa0A\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell()
        .exec_with_stream(
            "LC_ALL=ja_JP.SHIFT_JIS rev",
            [
                Ok(b"A\x82\xa0Z\na\x82".to_vec()),
                Err("input failed".into()),
            ]
            .into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(stream_string_to_bytes(&result.stdout), b"Z\x82\xa0A\n");
    assert_eq!(result.stderr, "rev: input failed\n");
    assert!(!result.used_typescript_bridge);
}
