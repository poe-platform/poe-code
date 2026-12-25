use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, Shell, ShellLimits, ShellOptions,
};

fn utf32(text: &str, little_endian: bool) -> Vec<u8> {
    std::iter::once('\u{feff}')
        .chain(text.chars())
        .flat_map(|ch| {
            if little_endian {
                (ch as u32).to_le_bytes()
            } else {
                (ch as u32).to_be_bytes()
            }
        })
        .collect()
}

fn shell(bytes: &[u8]) -> Shell {
    let (base, _) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        base.fs().as_ref(),
        b"/a",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn utf32_matches_recorded_file_545_text_results() {
    // Recorded file/libmagic 5.45 results, including the hello 雪\n reproduction.
    // CI uses these results without invoking a host file executable.
    for (little_endian, encoding, description) in [
        (true, "utf-32le", "Unicode text, UTF-32, little-endian\n"),
        (false, "utf-32be", "Unicode text, UTF-32, big-endian\n"),
    ] {
        for text in ["hello 雪\n", "hi 😀\n", "hello", ""] {
            let bytes = utf32(text, little_endian);
            for operand in ["a", "- <a", "-"] {
                for (args, expected) in [
                    ("-b", description.to_owned()),
                    ("-bi", format!("text/plain; charset={encoding}\n")),
                    ("-b --mime-type", "text/plain\n".to_owned()),
                    ("-b --mime-encoding", format!("{encoding}\n")),
                ] {
                    let command = format!("file {args} {operand}");
                    let result = shell(&bytes)
                        .exec_with_stream(&command, [Ok(bytes.clone())].into_iter())
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                    assert_eq!(result.stdout, expected, "{encoding} {text:?}: {command}");
                    assert_eq!(result.stderr, "");
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}

#[test]
fn utf32_rejects_incomplete_units_invalid_scalars_and_binary_controls() {
    // Strict validation is the native contract for malformed input, independently
    // of libmagic's permissive BOM signature matching.
    for little_endian in [true, false] {
        let valid = utf32("hi\n", little_endian);
        let mut cases = Vec::new();
        for cut in 1..=3 {
            cases.push(valid[..valid.len() - cut].to_vec());
        }
        for code in [0u32, 1, 0x7f, 0x9f, 0xd800, 0xdfff, 0x110000, 0xffffffff] {
            let mut bytes = utf32("hi", little_endian);
            bytes.extend(if little_endian {
                code.to_le_bytes()
            } else {
                code.to_be_bytes()
            });
            cases.push(bytes);
        }
        for bytes in cases {
            for operand in ["a", "-"] {
                let result = shell(&bytes)
                    .exec_with_stream(
                        &format!("file -b {operand}; file -bi a"),
                        [Ok(bytes.clone())].into_iter(),
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(
                    result.stdout, "data\napplication/octet-stream; charset=binary\n",
                    "{bytes:?}"
                );
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn utf32_detection_preserves_neighboring_text_encodings() {
    for (bytes, encoding) in [
        (b"\xff\xfeh\0i\0\n\0".as_slice(), "utf-16le"),
        (b"\xfe\xff\0h\0i\0\n", "utf-16be"),
        (b"\xef\xbb\xbfhi\n", "utf-8"),
        (b"hi\n", "us-ascii"),
        (b"caf\xe9\n", "iso-8859-1"),
    ] {
        let result = shell(bytes).exec("file -bi a").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("text/plain; charset={encoding}\n"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn utf32_keeps_sampling_bounded_and_preserves_limits_and_cancellation() {
    for little_endian in [true, false] {
        let bytes = utf32("hi\n", little_endian);
        for length in 8..=11 {
            let input = [Ok(bytes[..length].to_vec())]
                .into_iter()
                .chain(std::iter::from_fn(|| panic!("read past sample")));
            let mut shell = shell(&bytes);
            shell.set_limits(ShellLimits {
                max_input_bytes: length,
                ..Default::default()
            });
            let result = shell
                .exec_with_stream(&format!("file -bi -Pbytes={length} -"), input)
                .unwrap();
            let expected = if length == 8 {
                if little_endian {
                    "text/plain; charset=utf-32le\n"
                } else {
                    "text/plain; charset=utf-32be\n"
                }
            } else {
                "application/octet-stream; charset=binary\n"
            };
            assert_eq!(result.stdout, expected);
            assert_eq!(result.exit_code, 0);
        }
        for (limits, diagnostic) in [
            (
                ShellLimits {
                    max_input_bytes: 8,
                    ..Default::default()
                },
                "maxInputBytes",
            ),
            (
                ShellLimits {
                    max_output_bytes: 8,
                    ..Default::default()
                },
                "maxOutputBytes",
            ),
        ] {
            let mut shell = shell(&bytes);
            shell.set_limits(limits);
            let error = shell
                .exec_with_stream("file -bi -", [Ok(bytes.clone())].into_iter())
                .unwrap_err();
            assert!(error.contains(diagnostic), "{error}");
        }
        let token = CancellationToken::new();
        token.cancel();
        let error = shell(&bytes)
            .exec_cancellable("file -bi a", ExecOptions::default(), token)
            .unwrap_err();
        assert!(error.contains("cancel"), "{error}");
    }
}
