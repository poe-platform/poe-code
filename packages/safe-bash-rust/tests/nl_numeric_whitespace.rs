use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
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
fn nl_numeric_options_match_recorded_gnu_whitespace_cases() {
    // GNU coreutils 9.7 and 9.10 agree on these exact stdout bytes and statuses.
    // The reference executables are not needed to run this test.
    let mut shell = shell();
    for (args, status, stdout) in [
        ("-v '2 '", 1, ""),
        ("-i '2 '", 1, ""),
        ("-w ' 2'", 0, " 1\tA\n   \n 2\tB\n"),
        ("-l ' 2'", 0, "     1\tA\n       \n     2\tB\n"),
    ] {
        let result = shell
            .exec(&format!(
                "printf 'A\\n\\nB\\n' | LC_ALL=C TZ=UTC0 nl {args}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, status, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{args}");
        assert_eq!(result.stderr.is_empty(), status == 0, "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn nl_accepts_only_leading_c_whitespace_in_numeric_options() {
    // Also checked against GNU coreutils 9.4 in the C locale.
    let mut shell = shell();
    for (option, stdout) in [
        ("-v", "     2\tA\n       \n     3\tB\n"),
        ("-i", "     1\tA\n       \n     3\tB\n"),
        ("-w", " 1\tA\n   \n 2\tB\n"),
        ("-l", "     1\tA\n       \n     2\tB\n"),
        ("--starting-line-number=", "     2\tA\n       \n     3\tB\n"),
        ("--line-increment=", "     1\tA\n       \n     3\tB\n"),
        ("--number-width=", " 1\tA\n   \n 2\tB\n"),
        ("--join-blank-lines=", "     1\tA\n       \n     2\tB\n"),
    ] {
        for whitespace in ["", " ", "\t", "\n", "\x0b", "\x0c", "\r", " \t\n\x0b\x0c\r"] {
            let result = shell
                .exec(&format!(
                    "printf 'A\\n\\nB\\n' | LC_ALL=C nl {option}'{whitespace}+2'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{option} {whitespace:?}: {result:?}");
            assert_eq!(result.stdout.as_bytes(), stdout.as_bytes());
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        for value in [
            "2 ",
            "2\t",
            "2\n",
            "2\x0b",
            "2\x0c",
            "2\r",
            "\u{a0}2",
            "2\u{a0}",
            "\u{2003}2",
            "2\u{2003}",
            "",
            " \t",
            "+",
            " + 2",
            "2 0",
            "2x",
        ] {
            let result = shell
                .exec(&format!(
                    "printf 'A\\n\\nB\\n' | LC_ALL=C nl {option}'{value}'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{option} {value:?}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(!result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn nl_preserves_signed_numbers_blank_grouping_and_numeric_limits() {
    let mut shell = shell();
    for (args, stdout) in [
        ("-v ' -2'", "    -2\tA\n       \n       \n    -1\tB\n"),
        ("-i ' -2'", "     1\tA\n       \n       \n    -1\tB\n"),
        ("-ba -l ' 2' -w ' 2'", " 1\tA\n   \n 2\t\n 3\tB\n"),
    ] {
        let result = shell
            .exec(&format!("printf 'A\\n\\n\\nB\\n' | LC_ALL=C nl {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes());
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    // Preserve the native profile's existing signed and width bounds.
    for args in [
        "-v ' 9223372036854775808'",
        "-v ' -9223372036854775809'",
        "-i ' 9223372036854775808'",
        "-i ' -9223372036854775809'",
        "-w ' 9007199254740992'",
        "-w ' 0'",
        "-w ' -2'",
        "-l ' -2'",
    ] {
        let result = shell.exec(&format!("printf 'A\\n' | nl {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn nl_leading_whitespace_preserves_output_budget() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl -w ' 100'",
            ExecOptions {
                stdin: Some("A\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
