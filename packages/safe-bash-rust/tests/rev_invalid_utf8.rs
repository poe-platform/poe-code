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
fn malformed_records_are_discarded_without_losing_completed_records() {
    // Recorded util-linux 2.41.5 output; no host rev executable is used.
    for invalid in [
        b"\xff".as_slice(),
        b"\xc3b",
        b"\x80",
        b"\xc0\xaf",
        b"\xed\xa0\x80",
    ] {
        for (prefix, expected) in [("", ""), ("abc\n\né🙂\n", "cba\n\n🙂é\n")] {
            for suffix in [b"b\nlater\n".as_slice(), b"b"] {
                let input = [prefix.as_bytes(), b"a", invalid, suffix].concat();
                for chunk_size in [1, 2, 7, 65536] {
                    let result = shell()
                        .exec_with_stream(
                            "LC_ALL=C.UTF-8 rev",
                            input
                                .chunks(chunk_size)
                                .map(|chunk| Ok(chunk.to_vec()))
                                .collect::<Vec<_>>()
                                .into_iter(),
                        )
                        .unwrap();
                    assert_eq!(result.exit_code, 1, "{input:?}/{chunk_size}");
                    assert_eq!(result.stdout, expected, "{input:?}/{chunk_size}");
                    assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}

#[test]
fn encoding_failure_stops_before_later_file_operands() {
    for malformed in ["\\377\\n", "a\\377b\\n", "a\\377b"] {
        let mut shell = shell();
        let setup = shell
            .exec(&format!(
                "printf 'first\\n' > first; printf 'good\\n{malformed}' > bad; printf 'later\\n' > later"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec("LC_ALL=C.UTF-8 rev first bad later missing")
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "tsrif\ndoog\n");
        assert_eq!(result.stderr, "rev: bad: Illegal byte sequence\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn encoding_failure_stops_reading_the_stream() {
    let input = std::iter::once(Ok(b"good\na\xffb\n".to_vec()))
        .chain(std::iter::from_fn(|| panic!("read after malformed record")));
    let result = shell()
        .exec_with_stream("LC_ALL=C.UTF-8 rev", input)
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "doog\n");
    assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn large_invalid_record_never_emits_its_prefix() {
    let prefix = format!("{}ab\n", "x".repeat(17000));
    let expected = format!("ba{}\n", "x".repeat(17000));
    let input = [prefix.as_bytes(), &vec![b'y'; 65536], b"\xff\n"].concat();
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_input_bytes: 7,
        max_output_bytes: expected.len() + "rev: stdin: Illegal byte sequence\n".len(),
        ..Default::default()
    });
    let result = shell
        .exec_with_stream(
            "LC_ALL=C.UTF-8 rev",
            input
                .chunks(7)
                .map(|chunk| Ok(chunk.to_vec()))
                .collect::<Vec<_>>()
                .into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, expected);
    assert_eq!(result.stderr, "rev: stdin: Illegal byte sequence\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn byte_locales_keep_non_utf8_records() {
    for locale in ["C", "POSIX"] {
        let result = shell()
            .exec_with_stream(
                &format!("LC_ALL={locale} rev"),
                [Ok(b"ab\na\xffb\nlater".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(stream_string_to_bytes(&result.stdout), b"ba\nb\xffa\nretal");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
