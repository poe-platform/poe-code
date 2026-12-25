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

const INPUT: &[u8] = b"AB\0ABC\0ABCDE\0";

#[test]
fn legacy_minimum_overrides_explicit_minimum_in_either_order() {
    // Recorded GNU binutils 2.42/2.44 behavior; no host binary is invoked.
    for explicit in ["-n 5", "-n5", "--bytes 5", "--bytes=5", "-an 5", "-an5"] {
        for options in [format!("-3 {explicit}"), format!("{explicit} -3")] {
            for chunk_size in [1, 3, INPUT.len()] {
                let result = shell()
                    .exec_with_stream(
                        &format!("LC_ALL=C TZ=UTC strings {options}"),
                        INPUT.chunks(chunk_size).map(|chunk| Ok(chunk.to_vec())),
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{options}: {result:?}");
                assert_eq!(result.stdout, "ABC\nABCDE\n", "{options}");
                assert_eq!(result.stderr, "", "{options}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    for (options, expected) in [
        ("", "ABCDE\n"),
        ("-3", "ABC\nABCDE\n"),
        ("-n3 -n5", "ABCDE\n"),
        ("-n5 -n3", "ABC\nABCDE\n"),
        ("-3 -n2 -n5", "ABC\nABCDE\n"),
        ("-5 -n3", "ABCDE\n"),
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("strings {options}"),
                [Ok(INPUT.to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn legacy_precedence_does_not_hide_invalid_minimums() {
    for options in [
        "-3 -n0",
        "-n0 -3",
        "-0 -n3",
        "-n3 -0",
        "-3 --bytes=bad",
        "-3 -n",
    ] {
        let result = shell()
            .exec_with_stream(
                &format!("strings {options}"),
                [Ok(INPUT.to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(!result.stderr.is_empty(), "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn legacy_minimum_keeps_stream_input_and_output_bounded() {
    for (max_input_bytes, max_output_bytes, error) in [
        (INPUT.len(), 10, None),
        (INPUT.len() - 1, 10, Some("maxInputBytes")),
        (INPUT.len(), 9, Some("maxOutputBytes")),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "strings -3 -n5",
            INPUT.chunks(1).map(|chunk| Ok(chunk.to_vec())),
        );
        if let Some(error) = error {
            let actual = result.unwrap_err();
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, "ABC\nABCDE\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
