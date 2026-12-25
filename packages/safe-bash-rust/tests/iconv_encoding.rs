use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn iconv_converts_single_byte_and_neighboring_encodings_natively() {
    // CP1251, Latin-2 and Latin-9 byte pairs are recorded Debian glibc 2.42 iconv results.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "CP1251",
            b"\xd0\xaf".as_slice(),
            b"\xdf".as_slice(),
        ),
        ("CP1251", "UTF-8", b"\xdf", b"\xd0\xaf"),
        ("ASCII", "CP1251", b"A\0\n", b"A\0\n"),
        ("CP1251", "ASCII", b"A\0\n", b"A\0\n"),
        ("CP1251", "UTF-16LE", b"\xdf", b"\x2f\x04"),
        ("UTF-16BE", "CP1251", b"\x04\x2f", b"\xdf"),
        ("UTF-8", "CP1251", b"", b""),
        (
            "UTF-8",
            "ISO-8859-2",
            b"\xc4\x84".as_slice(),
            b"\xa1".as_slice(),
        ),
        ("ISO-8859-2", "UTF-8", b"\xa1", b"\xc4\x84"),
        ("UTF-8", "ISO-8859-15", b"\xe2\x82\xac", b"\xa4"),
        ("ISO-8859-15", "UTF-8", b"\xa4", b"\xe2\x82\xac"),
        ("ASCII", "ISO-8859-15", b"A\0\n", b"A\0\n"),
        ("ISO-8859-15", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-15", "UTF-16LE", b"\xa4", b"\xac\x20"),
        ("UTF-16BE", "ISO-8859-15", b"\x20\xac", b"\xa4"),
        ("UTF-8", "ISO-8859-15", b"", b""),
        ("ASCII", "ISO-8859-2", b"A\0\n", b"A\0\n"),
        ("ISO-8859-2", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-2", "UTF-16LE", b"\xa1", b"\x04\x01"),
        ("UTF-16BE", "ISO-8859-2", b"\x01\x04", b"\xa1"),
        ("ISO-8859-1", "UTF-8", b"\xa1\xe9", b"\xc2\xa1\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc2\xa1\xc3\xa9", b"\xa1\xe9"),
        ("UTF-8", "ASCII", b"hello", b"hello"),
        ("UTF-8", "UTF-8", b"\xc4\x84", b"\xc4\x84"),
        ("UTF-8", "ISO-8859-2", b"", b""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        for output in ["", "-o converted"] {
            let result = shell
                .exec(&format!("iconv -f {from} -t {to} {output} input"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{from} -> {to}: {result:?}");
            assert_eq!(result.stderr, "", "{result:?}");
            assert!(!result.used_typescript_bridge);
            let stdout = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat converted").unwrap().stdout
            };
            assert_eq!(stream_string_to_bytes(&stdout), expected, "{from} -> {to}");
        }
    }
}

#[test]
fn iconv_single_byte_rejects_invalid_or_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "CP1251",
            "UTF-8",
            b"A\x98B".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        ("CP1251", "UTF-8//IGNORE", b"A\x98B", b"AB", ""),
        (
            "UTF-8",
            "CP1251",
            b"A\xc2\x98B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "CP1251",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "CP1251",
            b"A\xd0",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "CP1251",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "CP1251//IGNORE", b"A\xf0\x9f\x98\x80B", b"AB", ""),
        (
            "CP1251",
            "ASCII",
            b"A\xdfB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-2",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-2",
            b"A\xc4",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-16LE",
            "ISO-8859-2",
            b"A\0\x04",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "ISO-8859-2",
            b"A\xc2\xa1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-2",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-2",
            "ASCII",
            b"A\xa1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-2",
            "ISO-8859-1",
            b"A\xa1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ASCII",
            "ISO-8859-2",
            b"A\xa1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "ISO-8859-2//IGNORE", b"A\xffB", b"AB", ""),
        (
            "UTF-8",
            "ISO-8859-15",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-15",
            b"A\xe2\x82",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-16LE",
            "ISO-8859-15",
            b"A\0\xac",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "ISO-8859-15",
            b"A\xc2\xa4B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-15",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-15",
            "ASCII",
            b"A\xa4B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-15",
            "ISO-8859-1",
            b"A\xa4B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ASCII",
            "ISO-8859-15",
            b"A\xa4B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "ISO-8859-15//IGNORE", b"A\xffB", b"AB", ""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{from} -> {to}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        if diagnostic.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(result.stderr.contains(diagnostic), "{result:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_latin_encodings_map_the_complete_byte_range_and_list_their_aliases() {
    for (encoding, aliases, upper, sample_byte, sample) in [
        (
            "ISO-8859-2",
            ["ISO-8859-2", "ISO8859-2", "LATIN-2", "LATIN2"],
            "\u{a0}Ą˘Ł¤ĽŚ§¨ŠŞŤŹ\u{ad}ŽŻ°ą˛ł´ľśˇ¸šşťź˝žżŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙",
            "\\241",
            "Ą",
        ),
        (
            "ISO-8859-15",
            ["ISO-8859-15", "ISO8859-15", "LATIN-9", "LATIN9"],
            "\u{a0}¡¢£€¥Š§š©ª«¬\u{ad}®¯°±²³Žµ¶·ž¹º»ŒœŸ¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ",
            "\\244",
            "€",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let bytes: Vec<u8> = (0..=255).collect();
        // Both ISO encodings preserve 00..9f; these literals record a0..ff.
        let expected = (0..=0x9f).map(char::from).collect::<String>() + upper;
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/unicode",
            expected.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {encoding} -t UTF-8 input"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let result = shell
            .exec(&format!("iconv -f UTF-8 -t {encoding} unicode"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), bytes);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);

        let listed = shell.exec("iconv -l").unwrap();
        for alias in aliases {
            assert!(
                listed
                    .stdout
                    .lines()
                    .any(|line| line == format!("{alias}//")),
                "{listed:?}"
            );
            let result = shell
                .exec(&format!(
                    "printf '{sample_byte}' | iconv -f {} -t UTF-8",
                    alias.to_ascii_lowercase()
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, sample);
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn iconv_single_byte_respects_caller_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0xa4; 64],
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "iconv -f ISO-8859-2 -t UTF-8 input",
        "iconv -f CP1251 -t UTF-8 input",
        "iconv -f ISO-8859-15 -t UTF-8 input",
        "iconv -f ISO-8859-15//IGNORE -t UTF-8 input",
        "iconv -f ISO-8859-15//TRANSLIT -t UTF-8 input",
    ] {
        for (limits, diagnostic) in [
            (
                ShellLimits {
                    max_input_bytes: 32,
                    ..Default::default()
                },
                "maxInputBytes",
            ),
            (
                ShellLimits {
                    max_output_bytes: 64,
                    ..Default::default()
                },
                "maxOutputBytes",
            ),
        ] {
            shell.set_limits(limits);
            let error = shell.exec(command).unwrap_err();
            assert!(error.contains(diagnostic), "{error}");
        }
        shell.set_limits(ShellLimits::default());
        let token = CancellationToken::new();
        token.cancel();
        let error = shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
    }
}
