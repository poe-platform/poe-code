use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn malformed_bytes_are_escaped_in_tables_and_json() {
    // Recorded util-linux 2.39.3 output; no host reference executable is needed.
    for (input, escaped) in [
        (b"a\xffb c\n".as_slice(), "a\\xffb"),
        (b"a\xc3b c\n".as_slice(), "a\\xc3b"),
    ] {
        for (flags, expected) in [
            ("-t", format!("{escaped}  c\n")),
            (
                "-J -N A,B",
                format!(
                    "{{\n   \"table\": [\n      {{\n         \"a\": {},\n         \"b\": \"c\"\n      }}\n   ]\n}}\n",
                    serde_json::to_string(escaped).unwrap()
                ),
            ),
        ] {
            for source in ["", "input"] {
                let command = if source.is_empty() {
                    format!("LC_ALL=C.UTF-8 column {flags}")
                } else {
                    format!("cat > input; LC_ALL=C.UTF-8 column {flags} input")
                };
                let result = shell()
                    .exec_with_stream(&command, [Ok(input.to_vec())].into_iter())
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stderr, "", "{command}");
                assert_eq!(
                    stream_string_to_bytes(&result.stdout),
                    expected.as_bytes(),
                    "{command}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn byte_escapes_preserve_field_boundaries_unicode_and_alignment() {
    for (flags, input, expected) in [
        (
            "-t",
            b"a\xffb c\nx y\n".as_slice(),
            "a\\xffb  c\nx       y\n",
        ),
        ("-t -s x", b"a\xffbxc\n", "a\\xffb  c\n"),
        ("-t -s '\\'", b"a\xffb\\c\n", "a\\xffb  c\n"),
        ("-t", b"\xe2\x82 c\n", "\\xe2\\x82  c\n"),
        ("-t", b"\xc0\xaf c\n", "\\xc0\\xaf  c\n"),
        ("-t", b"\xed\xa0\x80 c\n", "\\xed\\xa0\\x80  c\n"),
        ("-t", "é界 c\nx y\n".as_bytes(), "é界  c\nx    y\n"),
        (
            "-t",
            "é\u{fffd}\u{e080} c\n".as_bytes(),
            "é\u{fffd}\u{e080}  c\n",
        ),
        ("-t", b"\xc3\xa9\xff\xe7\x95\x8c c\n", "é\\xff界  c\n"),
        ("-c 1", b"a\xffb\n", "a\\xffb\n"),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("column {flags}"),
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected.as_bytes(),
            "{flags}: {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn json_preserves_unicode_and_escapes_each_malformed_byte() {
    let result = shell()
        .exec_with_stream(
            "column -J -N A,B -s :",
            [Ok(b"\xc3\xa9\xff\xee\x82\x80:\"\\\t\x01\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let bytes = stream_string_to_bytes(&result.stdout);
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        json,
        serde_json::json!({"table": [{"a": "é\\xff\u{e080}", "b": "\"\\\t\u{1}"}]})
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn chunked_bytes_keep_utf8_boundaries_and_stream_limits() {
    let chunks = || [Ok(vec![0xc3]), Ok(vec![0xa9, 0xff]), Ok(b" c\n".to_vec())].into_iter();
    let mut shell = shell();
    let result = shell.exec_with_stream("column -t", chunks()).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        "é\\xff  c\n".as_bytes()
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 5,
        ..Default::default()
    });
    let error = shell.exec_with_stream("column -t", chunks()).unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_output_bytes: 9,
        ..Default::default()
    });
    let error = shell.exec_with_stream("column -t", chunks()).unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
