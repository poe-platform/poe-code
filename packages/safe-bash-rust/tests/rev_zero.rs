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
fn zero_records_preserve_terminators_across_stream_chunks() {
    // Recorded util-linux 2.41.5 behavior; no host rev executable is used.
    for locale in ["C", "C.UTF-8"] {
        for options in ["-0", "--zero", "--z", "--ze", "--zer", "-00"] {
            for (input, expected) in [
                ("", ""),
                ("abc", "cba"),
                ("\0\0", "\0\0"),
                ("abc\0def\0", "cba\0fed\0"),
                ("\0abc\0\0def", "\0cba\0\0fed"),
                ("ab\ncd\0ef\r\n\0g\th", "dc\nba\0\n\rfe\0h\tg"),
            ] {
                for chunk_size in [1, 3, 7, 65536] {
                    let result = shell()
                        .exec_with_stream(
                            &format!("LC_ALL={locale} rev {options}"),
                            input
                                .as_bytes()
                                .chunks(chunk_size)
                                .map(|chunk| Ok(chunk.to_vec()))
                                .collect::<Vec<_>>()
                                .into_iter(),
                        )
                        .unwrap();
                    assert_eq!(
                        result.exit_code, 0,
                        "{locale}/{options}/{input:?}: {result:?}"
                    );
                    assert_eq!(result.stdout, expected, "{locale}/{options}/{chunk_size}");
                    assert_eq!(result.stderr, "");
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}

#[test]
fn zero_records_preserve_utf8_and_raw_bytes() {
    for (locale, input, expected) in [
        (
            "C.UTF-8",
            "aé\0漢🙂e\u{301}".as_bytes(),
            "éa\0\u{301}e🙂漢".as_bytes(),
        ),
        ("C", b"a\xff\0\x80b", b"\xffa\0b\x80"),
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("LC_ALL={locale} rev -0"),
                input
                    .iter()
                    .map(|&byte| Ok(vec![byte]))
                    .collect::<Vec<_>>()
                    .into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn zero_options_permute_around_files_and_respect_option_boundaries() {
    let mut shell = shell();
    let setup = shell.exec("printf 'ab\\0cd' > input; printf 'ef\\0gh' > ./-0; printf 'ij\\0kl' > ./--zero; printf 'mn\\0op' > ./-").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (command, expected) in [
        ("rev input -0", "ba\0dc"),
        ("rev input --ze", "ba\0dc"),
        ("rev -0 input ./-0", "ba\0dcfe\0hg"),
        ("rev -0 -- input -0 --zero -", "ba\0dcfe\0hgji\0lknm\0po"),
        ("rev -- -0", "hg\0fe"),
        ("POSIXLY_CORRECT= rev input -0", "dc\0bahg\0fe"),
        ("POSIXLY_CORRECT= rev -0 input --zero", "ba\0dcji\0lk"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn zero_mode_rejects_invalid_options_and_keeps_encoding_errors() {
    for options in [
        "--zero=yes",
        "--ze=",
        "--zeroes",
        "-0x",
        "-z",
        "input --unknown",
    ] {
        let result = shell().exec(&format!("rev {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("option"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell()
        .exec("printf '\\377\\0' | LC_ALL=C.UTF-8 rev -0")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn zero_records_keep_stream_limits_and_large_record_boundaries() {
    let input = format!("ab{}\0cd", "x".repeat(65536));
    let expected = format!("{}ba\0dc", "x".repeat(65536));
    for (max_output_bytes, error) in [
        (input.len(), None),
        (input.len() - 1, Some("maxOutputBytes")),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            // Streaming stdin need not fit the buffered/file input allowance.
            max_input_bytes: 7,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "rev -0",
            input
                .as_bytes()
                .chunks(7)
                .map(|chunk| Ok(chunk.to_vec()))
                .collect::<Vec<_>>()
                .into_iter(),
        );
        if let Some(error) = error {
            let actual = result.err().unwrap_or_else(|| panic!("expected {error}"));
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn zero_records_preserve_file_limits_and_stream_read_errors() {
    for max_input_bytes in [7, 6] {
        let mut shell = shell();
        assert_eq!(
            shell.exec("printf 'abc\\0def' > input").unwrap().exit_code,
            0
        );
        shell.set_limits(ShellLimits {
            max_input_bytes,
            ..Default::default()
        });
        let result = shell.exec("rev -0 input");
        if max_input_bytes == 7 {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "cba\0fed");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        } else {
            assert!(result.unwrap_err().contains("maxInputBytes"));
        }
    }
    let result = shell()
        .exec_with_stream(
            "rev -0",
            [Ok(b"abc\0def".to_vec()), Err("input failed".into())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "cba\0");
    assert_eq!(result.stderr, "rev: input failed\n");
    assert!(!result.used_typescript_bridge);
}
