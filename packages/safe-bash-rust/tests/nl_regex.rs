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
fn redundant_stars_match_recorded_gnu_numbering() {
    // GNU coreutils 9.7 and 9.10 agree on these bytes in both locales.
    // No reference executable is needed at test time.
    for locale in ["C", "C.UTF-8"] {
        let mut shell = shell();
        let result = shell
            .exec_with_options(
                "nl -b 'pa**'",
                ExecOptions {
                    stdin: Some("a\naa\nabab\nword\né\nЖ\n中\n\n".into()),
                    env: [
                        ("LC_ALL".into(), locale.into()),
                        ("TZ".into(), "UTC0".into()),
                    ]
                    .into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{locale}: {result:?}");
        assert_eq!(
            result.stdout.as_bytes(),
            "     1\ta\n     2\taa\n     3\tabab\n     4\tword\n     5\té\n     6\tЖ\n     7\t中\n     8\t\n".as_bytes(),
            "{locale}"
        );
        assert_eq!(result.stderr, "", "{locale}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn gnu_bre_repetitions_preserve_literals_groups_and_intervals() {
    // Additional GNU coreutils 9.4 recordings, LC_ALL=C, TZ=UTC0.
    let mut shell = shell();
    for (pattern, expected) in [
        (r"^a**$", "1:a\n2:aa\n  b\n  *\n  a*\n  a+\n3:\n"),
        (r"^a***$", "1:a\n2:aa\n  b\n  *\n  a*\n  a+\n3:\n"),
        (r"^a\**$", "1:a\n  aa\n  b\n  *\n2:a*\n  a+\n  \n"),
        (r"^[a*]**$", "1:a\n2:aa\n  b\n3:*\n4:a*\n  a+\n5:\n"),
        (r"^a\+*$", "1:a\n2:aa\n  b\n  *\n  a*\n  a+\n3:\n"),
        (r"^a\{2\}*$", "  a\n1:aa\n  b\n  *\n  a*\n  a+\n2:\n"),
        (r"^a+$", "  a\n  aa\n  b\n  *\n  a*\n1:a+\n  \n"),
        (r"^a\+$", "1:a\n2:aa\n  b\n  *\n  a*\n  a+\n  \n"),
        (r"^a**\**$", "1:a\n2:aa\n  b\n3:*\n4:a*\n  a+\n5:\n"),
        (r"^\(a*\)*$", "1:a\n2:aa\n  b\n  *\n  a*\n  a+\n3:\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C TZ=UTC0 nl -w1 -s: -b 'p{pattern}'"),
                ExecOptions {
                    stdin: Some("a\naa\nb\n*\na*\na+\n\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{pattern}"
        );
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{pattern}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn section_patterns_and_shared_csplit_bre_accept_redundant_stars() {
    let mut shell = shell();
    let result = shell
        .exec_with_options(
            "LC_ALL=C nl -w1 -s: -h 'pa**' -b 'pa**' -f 'pa**'",
            ExecOptions {
                stdin: Some("\\:\\:\\:\nH\n\n\\:\\:\nB\n\n\\:\nF\n\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "\n1:H\n2:\n\n1:B\n2:\n\n1:F\n2:\n");
    assert!(!result.used_typescript_bridge);

    let result = shell
        .exec_with_options(
            "LC_ALL=C csplit -s - '/a**/' && cat xx00 xx01",
            ExecOptions {
                stdin: Some("a\nb\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "a\nb\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn invalid_patterns_and_output_limits_remain_enforced() {
    let mut shell = shell();
    for pattern in [r"[", r"\(", r"\1", r"a\{2,1\}"] {
        let result = shell.exec(&format!("nl -b 'p{pattern}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}");
        assert_eq!(result.stdout, "", "{pattern}");
        assert!(result.stderr.starts_with("nl: "), "{pattern}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("find . -regextype posix-extended -regex 'a**'")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("nested quantifier is not supported"));
    assert!(!result.used_typescript_bridge);

    shell.set_limits(ShellLimits {
        max_output_bytes: 48,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl -b 'pa**'",
            ExecOptions {
                stdin: Some("b\n".repeat(100)),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
