use std::sync::Arc;

use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};

#[test]
fn hexdump_control_precision_truncates_labels_but_preserves_printable_bytes() {
    // Recorded util-linux hexdump 2.39.3 output, including partial final rows.
    let cases = [
        (r"\200A\n", "%.1_c", "2 A \\ \n"),
        (
            r"\000\007\010\t\n\r\033\177",
            "%.1_c",
            "\\ \\ \\ \\\n\\ \\ 0 1\n",
        ),
        (
            r"\001\002\003\004\005\006\007\010\t\n\013\014\r\016\017\020\021",
            "%.1_c",
            "0 0 0 0\n0 0 \\ \\\n\\ \\ \\ \\\n\\ 0 0 0\n0   \n",
        ),
        (r"\200A\n", "%.0_c", " A  \n"),
        (r"\200A\n", "%.2_c", "20 A \\n \n"),
        (r"\200A\n", "%.3_c", "200 A \\n \n"),
        (r"\200A\n", "%_c", "200 A \\n \n"),
        (r"\200A\n", "%3.1_c", "  2   A   \\    \n"),
        (r"\200A\n", "%-3.1_c", "2   A   \\      \n"),
        (r" !~A", "%.0_c", "  ! ~ A\n"),
        ("", "%.1_c", ""),
    ];
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, conversion, expected) in cases {
        let command =
            format!("LC_ALL=C; printf '{input}' | hexdump -e '4/1 \"{conversion} \" \"\\n\"'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn hexdump_control_precision_preserves_stream_output_limits() {
    for (output_limit, error) in [(7, None), (6, Some("maxOutputBytes"))] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "hexdump -e '4/1 \"%.1_c \" \"\\n\"'",
            [Ok(vec![128]), Ok(vec![b'A']), Ok(vec![b'\n'])].into_iter(),
        );
        if let Some(error) = error {
            let actual = result.unwrap_err();
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "2 A \\ \n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
