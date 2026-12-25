use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn empty_separator_keeps_each_record_as_one_field() {
    // Recorded util-linux output; no host column executable is needed.
    let input = "alpha 1 red\nb 22 blue\nlong 333 green\n";
    for options in [
        "-s ''",
        "--separator ''",
        "--separator=",
        "--input-separator ''",
        "--input-separator=",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for source in ["", "input"] {
            let command = if source.is_empty() {
                format!("printf %s '{input}' | column -t {options}")
            } else {
                format!("printf %s '{input}' > input; column -t {options} input")
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert_eq!(result.stdout, input, "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn default_and_nonempty_separators_still_split_fields() {
    for (options, input, expected) in [
        ("", "a 1\nlong 22\n", "a     1\nlong  22\n"),
        ("", " \ta\t 1 \t\nlong\t22\n", "a     1\nlong  22\n"),
        ("-s '\r'", "a\r1\nlong\r22\n", "a     1\nlong  22\n"),
        ("-s :", "a:1\nlong:22\n", "a     1\nlong  22\n"),
        ("-s '' -s :", "a:1\nlong:22\n", "a     1\nlong  22\n"),
        ("-s : -s ''", "a:1\nlong:22\n", "a:1\nlong:22\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("printf %s '{input}' | column -t {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
}

#[test]
fn separator_without_an_argument_is_still_invalid() {
    for option in ["-s", "--separator", "--input-separator"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("column -t {option}")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert_eq!(
            result.stderr,
            format!("column: EINVAL: option {option} requires an argument\n")
        );
        assert!(!result.used_typescript_bridge, "{option}");
    }
}

#[test]
fn empty_separator_respects_stream_boundaries_and_limits() {
    let input = b"alpha 1 red\nb 22 blue\nlong 333 green\n";
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_stream("column -t -s ''", input.iter().map(|&byte| Ok(vec![byte])))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout.as_bytes(), input);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    for (command, limits, expected) in [
        (
            // A bounded reader admits the shared forward-only stream.
            "head -c1; column -t -s ''",
            ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            "column -t -s ''",
            ShellLimits {
                max_output_bytes: input.len() - 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell
            .exec_with_stream(command, input.iter().map(|&byte| Ok(vec![byte])))
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn default_separator_preserves_controls_in_json_fields() {
    // Recorded util-linux field values; control escaping is checked byte for byte.
    for (control, escaped) in [('\r', "\\r"), ('\x0b', "\\u000b"), ('\x0c', "\\f")] {
        for options in ["", "-L", "-l 2"] {
            let input = format!("a{control}b c\nx y\n");
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec_with_stream(
                    &format!("column -J -N A,B,C {options}"),
                    input.into_bytes().into_iter().map(|byte| Ok(vec![byte])),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{control:?} {options}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                format!(
                    "{{\n   \"table\": [\n      {{\n         \"a\": \"a{escaped}b\",\n         \"b\": \"c\",\n         \"c\": null\n      }},{{\n         \"a\": \"x\",\n         \"b\": \"y\",\n         \"c\": null\n      }}\n   ]\n}}\n"
                ),
                "{control:?} {options}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn default_separator_preserves_controls_in_table_fields() {
    for control in ['\r', '\x0b', '\x0c'] {
        for options in ["", "-L"] {
            for (input, expected) in [
                (format!("a{control}b c\n"), format!("a{control}b  c\n")),
                (format!("{control}\n"), format!("{control}\n")),
            ] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec_with_stream(
                        &format!("column -t {options}"),
                        input.into_bytes().into_iter().map(|byte| Ok(vec![byte])),
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{control:?} {options}: {result:?}");
                assert_eq!(result.stderr, "");
                assert_eq!(result.stdout, expected, "{control:?} {options}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
