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
fn nl_collating_and_equivalence_brackets_match_recorded_gnu_bytes() {
    // GNU coreutils 9.7 and 9.10 agree on both cases in LC_ALL=C, TZ=UTC0.
    // Reference binaries are not needed at test time.
    let mut shell = shell();
    for locale in ["C", "POSIX"] {
        for pattern in ["[[.a.]]", "[[=a=]]"] {
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL={locale} TZ=UTC0 nl -b 'p{pattern}'"),
                    ExecOptions {
                        stdin: Some("a\nab\naa\né\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {pattern}: {result:?}");
            assert_eq!(
                result.stdout.as_bytes(),
                "     1\ta\n     2\tab\n     3\taa\n       é\n".as_bytes(),
                "{locale} {pattern}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn nl_bracket_elements_compose_with_ranges_negation_and_literals() {
    // Additional exact stdout/status controls recorded with GNU coreutils 9.4.
    let mut shell = shell();
    for (pattern, input, expected) in [
        (
            "[[:alpha:]]",
            "a\nb\n1\n",
            "     1\ta\n     2\tb\n       1\n",
        ),
        (
            "[[.a.]-[.c.]]",
            "a\nb\nc\nd\n",
            "     1\ta\n     2\tb\n     3\tc\n       d\n",
        ),
        ("[^x[=a=]]", "a\nx\nb\n", "       a\n       x\n     1\tb\n"),
        ("[[.].]]", "]\na\n", "     1\t]\n       a\n"),
        ("[[.-.]]", "-\na\n", "     1\t-\n       a\n"),
        ("[[.\\.]]", "\\\na\n", "     1\t\\\n       a\n"),
        ("[[[.a.]]", "[\na\nb\n", "     1\t[\n     2\ta\n       b\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C nl -b 'p{pattern}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{pattern}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{pattern}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn nl_brackets_preserve_profile_refusals() {
    let mut shell = shell();
    for (pattern, diagnostic) in [
        ("[[.ab.]]", "invalid collation character"),
        ("[[=é=]]", "invalid collation character"),
        ("[[..]]", "invalid collation character"),
        ("[[.a]]", "invalid collation character"),
        ("[[=a=]-b]", "character class cannot be a range endpoint"),
        ("[a-[=b=]]", "character class cannot be a range endpoint"),
        ("[[.z.]-[.a.]]", "reversed character range"),
        ("[[.a.]", "unterminated bracket expression"),
        ("[[:unknown:]]", "unsupported character class 'unknown'"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C nl -b 'p{pattern}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, format!("nl: {diagnostic}\n"), "{pattern}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn nl_collation_applies_to_header_body_and_footer() {
    let mut shell = shell();
    let result = shell
        .exec_with_options(
            "LC_ALL=C nl -h 'p[[.a.]]' -b 'p[[=a=]]' -f 'p[[.a.]]'",
            ExecOptions {
                stdin: Some("\\:\\:\\:\na\nx\n\\:\\:\na\nx\n\\:\na\nx\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "\n     1\ta\n       x\n\n     1\ta\n       x\n\n     1\ta\n       x\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn shared_csplit_bre_accepts_the_same_single_character_elements() {
    let mut shell = shell();
    shell.exec("printf 'x\\na\\nb\\n' > input").unwrap();
    for pattern in ["[[.a.]]", "[[=a=]]"] {
        let result = shell
            .exec(&format!("LC_ALL=C csplit input '/{pattern}/'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "2\n4\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat xx00").unwrap().stdout, "x\n");
        assert_eq!(shell.exec("cat xx01").unwrap().stdout, "a\nb\n");
    }
}

#[test]
fn nl_collation_preserves_output_budget() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "LC_ALL=C nl -w100 -b 'p[[.a.]]'",
            ExecOptions {
                stdin: Some("a\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
