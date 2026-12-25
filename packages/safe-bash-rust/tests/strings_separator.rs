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
fn explicitly_empty_long_separator_matches_recorded_gnu_2_44_output() {
    // Recorded reference output; no host strings binary is invoked.
    let result = shell()
        .exec_with_stream(
            "LC_ALL=C TZ=UTC strings --output-separator=",
            [Ok(b"AB\0ABC\0ABCDE\0".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "ABCDE");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn separators_concatenate_multiple_strings_and_preserve_option_parsing() {
    let input = b"ABCD\0EFGH\0last";
    for (options, expected) in [
        ("--output-separator=", "ABCDEFGHlast"),
        ("--output-separator ''", "ABCDEFGHlast"),
        ("-s ''", "ABCDEFGHlast"),
        ("-as ''", "ABCDEFGHlast"),
        ("--output-separator='|'", "ABCD|EFGH|last|"),
        ("--output-separator '|'", "ABCD|EFGH|last|"),
        ("-s'|'", "ABCD|EFGH|last|"),
        ("-s '|'", "ABCD|EFGH|last|"),
        ("-as'|'", "ABCD|EFGH|last|"),
        ("-s'|' --output-separator=", "ABCDEFGHlast"),
        ("--output-separator= -s'|'", "ABCD|EFGH|last|"),
        ("--output-separator= -n 5", ""),
        ("", "ABCD\nEFGH\nlast\n"),
    ] {
        for chunk_size in [1, 3, input.len()] {
            let result = shell()
                .exec_with_stream(
                    &format!("strings {options}"),
                    input.chunks(chunk_size).map(|chunk| Ok(chunk.to_vec())),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}: {result:?}");
            assert_eq!(
                result.stdout, expected,
                "{options}, chunk size {chunk_size}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn missing_separator_arguments_still_fail() {
    for options in ["-s", "--output-separator", "-as"] {
        let result = shell().exec(&format!("strings {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn empty_separator_keeps_chunked_input_and_output_bounded() {
    let input = b"ABCD\0EFGH\0";
    for (max_input_bytes, max_output_bytes, error) in [
        (input.len(), 8, None),
        (input.len() - 1, 8, Some("maxInputBytes")),
        (input.len(), 7, Some("maxOutputBytes")),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "strings --output-separator=",
            input.chunks(1).map(|chunk| Ok(chunk.to_vec())),
        );
        if let Some(error) = error {
            let actual = result.unwrap_err();
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "ABCDEFGH");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
