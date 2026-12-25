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
fn invalid_bre_fails_before_numbering_or_opening_input() {
    // Recorded GNU coreutils 9.7/9.10 byte/status cases. The option replacement
    // controls were also checked with GNU 9.4; no reference binary runs in CI.
    let mut shell = shell();
    for pattern in [r"p\(unclosed", r"p\1", r"pa\{2,1\}"] {
        for option in [
            "-b",
            "-h",
            "-f",
            "--body-numbering",
            "--header-numbering",
            "--footer-numbering",
        ] {
            for suffix in [String::new(), format!(" {option} a"), " /missing".into()] {
                let command = format!("LC_ALL=C TZ=UTC0 nl {option} '{pattern}'{suffix}");
                let result = shell
                    .exec_with_options(
                        &command,
                        ExecOptions {
                            stdin: Some("a\nab\naa\né\n".into()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{command}: {result:?}");
                assert_eq!(result.stdout.as_bytes(), b"", "{command}");
                assert!(result.stderr.starts_with("nl: "), "{command}: {result:?}");
                assert!(!result.stderr.contains("/missing"), "{command}: {result:?}");
                assert!(!result.used_typescript_bridge, "{command}");
            }
        }
    }
}

#[test]
fn invalid_bre_does_not_pull_stdin_and_valid_patterns_keep_input_limits() {
    let mut shell = shell();
    for pattern in [r"p\(unclosed", r"p\1", r"pa\{2,1\}"] {
        let input = std::iter::from_fn(|| panic!("invalid BRE must not pull stdin"));
        let result = shell
            .exec_with_stream(&format!("nl -b '{pattern}' -b a"), input)
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
    let setup = shell.exec("printf 'a\\n' > /input").unwrap();
    assert_eq!(setup.exit_code, 0);
    shell.set_limits(ShellLimits {
        max_input_bytes: 1,
        ..Default::default()
    });
    let error = shell.exec("nl -b 'p^a' /input").unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}

#[test]
fn valid_bre_and_replaced_section_patterns_keep_recorded_numbering() {
    let mut shell = shell();
    for (args, input, expected) in [
        (
            r"-b 'p^\(a\)\1$'",
            "a\nab\naa\né\n",
            "  a\n  ab\n1:aa\n  é\n",
        ),
        (r"-b 'pa\{2,3\}'", "a\naa\naaa\n", "  a\n1:aa\n2:aaa\n"),
        ("-b p", "a\n\n", "1:a\n2:\n"),
        ("-b 'p^a' -b 'p^b'", "a\nb\n", "  a\n1:b\n"),
        ("-b 'p^a' -b n", "a\nb\n", "  a\n  b\n"),
        ("-b 'p^a' -b a", "a\nb\n", "1:a\n2:b\n"),
        (
            "-b 'p^a'",
            "a123\nb456\nx789\n\n",
            "1:a123\n  b456\n  x789\n  \n",
        ),
        (
            "-b 'p[0-9]'",
            "a123\nb456\nx789\n\n",
            "1:a123\n2:b456\n3:x789\n  \n",
        ),
        (
            "-b 'p^$'",
            "a123\nb456\nx789\n\n",
            "  a123\n  b456\n  x789\n1:\n",
        ),
        (
            "-b a",
            "a123\nb456\nx789\n\n",
            "1:a123\n2:b456\n3:x789\n4:\n",
        ),
        (
            "-b t",
            "a123\nb456\nx789\n\n",
            "1:a123\n2:b456\n3:x789\n  \n",
        ),
        (
            "-b n",
            "a123\nb456\nx789\n\n",
            "  a123\n  b456\n  x789\n  \n",
        ),
        (
            "-h 'p^header$' -b 'p^body$' -f 'p^footer$'",
            "\\:\\:\\:\nheader\nskip\n\\:\\:\nbody\nskip\n\\:\nfooter\nskip\n\\:\\:\nbody\n",
            "\n1:header\n  skip\n\n1:body\n  skip\n\n1:footer\n  skip\n\n1:body\n",
        ),
        (
            "-p -h 'p^header$' -b 'p^body$' -f 'p^footer$'",
            "\\:\\:\\:\nheader\nskip\n\\:\\:\nbody\nskip\n\\:\nfooter\nskip\n\\:\\:\nbody\n",
            "\n1:header\n  skip\n\n2:body\n  skip\n\n3:footer\n  skip\n\n4:body\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C nl -w1 -s: {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn repeated_pattern_matches_preserve_profile_and_output_budget() {
    let mut shell = shell();
    for size in [1, 100, 10_000] {
        let mut input = String::new();
        let mut expected = String::new();
        let mut number = 1;
        for index in 0..size {
            let line = ["a123", "b456", "x789", ""][index % 4];
            input.push_str(&format!("{line}\n"));
            if index % 4 < 2 {
                expected.push_str(&format!("{number}:{line}\n"));
                number += 1;
            } else {
                expected.push_str(&format!("  {line}\n"));
            }
        }
        let result = shell
            .exec_with_options(
                "LC_ALL=C nl -b 'p^[ab][0-9][0-9]*$' -w1 -s:",
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes());
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 48,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl -b 'p^[ab][0-9][0-9]*$'",
            ExecOptions {
                stdin: Some("a123\n".repeat(100)),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
