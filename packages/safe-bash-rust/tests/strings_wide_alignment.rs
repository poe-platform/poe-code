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

fn wide(text: &[u8], encoding: &str) -> Vec<u8> {
    let width = if matches!(encoding, "l" | "b") { 2 } else { 4 };
    let mut bytes = vec![0; text.len() * width];
    for (unit, &byte) in bytes.chunks_mut(width).zip(text) {
        unit[if matches!(encoding, "l" | "L") {
            0
        } else {
            width - 1
        }] = byte;
    }
    bytes
}

fn assert_strings(options: &str, input: &[u8], expected: &str) {
    for chunk_size in [1, 3, input.len().max(1)] {
        let result = shell()
            .exec_with_stream(
                &format!("LC_ALL=C TZ=UTC strings {options}"),
                input
                    .chunks(chunk_size)
                    .map(|chunk| Ok(chunk.to_vec()))
                    .collect::<Vec<_>>()
                    .into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(
            result.stdout, expected,
            "{options}, chunk size {chunk_size}"
        );
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn unaligned_utf16_matches_recorded_gnu_2_44_output() {
    // Recorded reference output; the test never invokes a host strings binary.
    for encoding in ["l", "b"] {
        let mut input = vec![0xff];
        input.extend(wide(b"ABCD\0XY\0last", encoding));
        for (minimum, expected) in [
            (1, "      1 ABCD\n      b XY\n     11 last\n"),
            (3, "      1 ABCD\n     11 last\n"),
        ] {
            assert_strings(
                &format!("-e {encoding} -n {minimum} -t x"),
                &input,
                expected,
            );
        }
    }
}

#[test]
fn wide_strings_recover_every_byte_alignment_and_preserve_offsets() {
    for encoding in ["l", "b", "L", "B"] {
        for text in [b"ABC".as_slice(), b"ABCD"] {
            let first = wide(text, encoding);
            let width = first.len() / text.len();
            for prefix in 0..width {
                let mut input = vec![0xff; prefix];
                input.extend(&first);
                input.push(0xff);
                input.extend(wide(b"EFGH\0", encoding));
                // An incomplete final character must not be emitted.
                input.extend(&wide(b"Z", encoding)[..width - 1]);
                let mut expected = if text.len() == 4 {
                    format!("{prefix:7x} ABCD\n")
                } else {
                    String::new()
                };
                expected.push_str(&format!("{:7x} EFGH\n", prefix + first.len() + 1));
                assert_strings(&format!("-e {encoding} -n 4 -t x"), &input, &expected);
            }
        }
    }
}

#[test]
fn wide_strings_keep_whitespace_minimum_and_invalid_input_behavior() {
    for encoding in ["l", "b", "L", "B"] {
        let input = wide(b"ab\tcd\nef\0", encoding);
        assert_strings(&format!("-e {encoding} -n 3"), &input, "ab\tcd\n");
        assert_strings(&format!("-e {encoding} -n 3 -w"), &input, "ab\tcd\nef\n");
        assert_strings(&format!("-e {encoding} -n 9 -w"), &input, "");
        for input in [vec![], vec![0xff; 17], vec![0; 17]] {
            assert_strings(&format!("-e {encoding} -n 1"), &input, "");
        }
        let unit = wide(b"X", encoding);
        for end in 1..unit.len() {
            assert_strings(&format!("-e {encoding} -n 1"), &unit[..end], "");
        }
    }
    assert_strings(
        "-n 3 -t x",
        b"\xffABCD\0XY\0last",
        "      1 ABCD\n      9 last\n",
    );
}

#[test]
fn unaligned_wide_strings_obey_stream_input_and_output_limits() {
    for encoding in ["l", "b", "L", "B"] {
        let mut input = vec![0xff];
        input.extend(wide(b"ABCD", encoding));
        for (max_input_bytes, max_output_bytes, error) in [
            (input.len(), 5, None),
            (input.len() - 1, 5, Some("maxInputBytes")),
            (input.len(), 4, Some("maxOutputBytes")),
        ] {
            let mut shell = shell();
            shell.set_limits(ShellLimits {
                max_input_bytes,
                max_output_bytes,
                ..Default::default()
            });
            let result = shell.exec_with_stream(
                &format!("strings -e {encoding}"),
                input.clone().into_iter().map(|byte| Ok(vec![byte])),
            );
            if let Some(error) = error {
                let actual = result.unwrap_err();
                assert!(actual.contains(error), "{encoding}: {actual}");
            } else {
                let result = result.unwrap();
                assert_eq!(result.stdout, "ABCD\n");
                assert_eq!(result.exit_code, 0);
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
