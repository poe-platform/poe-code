use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dot_excludes_invalid_utf8_in_sed_and_nl() {
    // Recorded GNU sed 4.9 and nl 9.7/9.10, including byte-locale controls.
    for middle in [
        b"\xff".as_slice(),
        b"\xc3",
        b"\x80",
        b"\xed\xa0\x80",
        "é".as_bytes(),
        "😀".as_bytes(),
        "�".as_bytes(),
        "\u{e080}".as_bytes(),
        b"\0",
    ] {
        for locale in ["C.UTF-8", "C", "POSIX"] {
            let unicode = locale == "C.UTF-8";
            let valid = std::str::from_utf8(middle).is_ok();
            let input = [b"a", middle, b"b\n"].concat();
            let expected = if unicode && !valid {
                [b"X", middle, b"X\n"].concat()
            } else {
                [
                    vec![b'X'; if unicode { 3 } else { middle.len() + 2 }],
                    vec![b'\n'],
                ]
                .concat()
            };
            for (command, input, expected) in [
                ("sed 's/./X/g'", input.clone(), expected.clone()),
                ("sed -E 's/./X/g'", input, expected),
                (
                    "nl -w1 '-s|' '-bp^.$'",
                    [middle, b"\n"].concat(),
                    [
                        if middle != b"\0" && if unicode { valid } else { middle.len() == 1 } {
                            b"1|"
                        } else {
                            b"  "
                        },
                        middle,
                        b"\n",
                    ]
                    .concat(),
                ),
            ] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec_with_options(
                        command,
                        ExecOptions {
                            stdin: Some(bytes_to_stream_string(&input)),
                            env: [("LC_ALL".into(), locale.into())].into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    stream_string_to_bytes(&result.stdout),
                    expected,
                    "{command} {locale} {middle:?}"
                );
            }
        }
    }
}

#[test]
fn sed_utf8_captures_repeats_and_addresses_keep_invalid_bytes() {
    for (command, expected) in [
        (
            "sed 's/\\(.\\)/[\\1]/g'",
            b"[a]\xff[b]\n\xc3\n[\xc3\xa9]\n".as_slice(),
        ),
        ("sed 's/.*/X/g'", b"X\xffX\nX\xc3X\nX\n"),
        ("sed -n '/^.$/p'", b"\xc3\xa9\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(b"a\xffb\n\xc3\n\xc3\xa9\n")),
                    env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
    }
}

#[test]
fn sed_repeated_line_address_still_requires_valid_characters() {
    for (input, expected) in [
        (b"\xff\n\xff\n".as_slice(), b"".as_slice()),
        ("é\né\n".as_bytes(), "é\né\n".as_bytes()),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "sed -n 'N;/^\\(.*\\)\\n\\1$/p'",
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
    }
}
