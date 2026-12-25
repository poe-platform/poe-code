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
