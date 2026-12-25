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
fn unique_long_prefixes_match_recorded_gnu_bytes() {
    // The first two outputs were recorded with GNU coreutils 9.7 and 9.10.
    // Reference executables are not required at test time.
    let mut shell = shell();
    for (options, input, expected) in [
        ("--body-num=a", "stdin\n", "     1\tstdin\n"),
        ("--number-f=rz", "stdin\n", "000001\tstdin\n"),
        ("--b a", "\nstdin\n", "     1\t\n     2\tstdin\n"),
        ("--number-f rz", "stdin\n", "000001\tstdin\n"),
        (
            "--hea=a --b=n --f=a",
            "\\:\\:\\:\nH\n\\:\\:\nB\n\\:\nF\n",
            "\n     1\tH\n\n       B\n\n     1\tF\n",
        ),
        (
            "--st=3 --l=2 --number-w=2 --number-s=: --number-f=rz",
            "A\nB\n",
            "03:A\n05:B\n",
        ),
        ("--b=a --j=2", "\n\nX\n", "       \n     1\t\n     2\tX\n"),
        (
            "--sec=xy --no-r",
            "A\nxyxy\nB\n",
            "     1\tA\n\n     2\tB\n",
        ),
        // Existing complete options, short options, regex styles and terminator.
        ("--body-numbering=a --number-format=rz", "\n", "000001\t\n"),
        ("-ba -nrz", "\n", "000001\t\n"),
        ("--b='p^A'", "A\nB\n", "     1\tA\n       B\n"),
        ("--b=a -- -", "stdin\n", "     1\tstdin\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C TZ=UTC0 nl {options}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{options}"
        );
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{options}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
}

#[test]
fn ambiguous_prefixes_match_recorded_gnu_diagnostics() {
    let mut shell = shell();
    for (option, choices) in [
        (
            "--n=a",
            "'--no-renumber' '--number-separator' '--number-width' '--number-format'",
        ),
        (
            "--number",
            "'--number-separator' '--number-width' '--number-format'",
        ),
        ("--s=x", "'--starting-line-number' '--section-delimiter'"),
        ("--h=a", "'--header-numbering' '--help'"),
        ("--he", "'--header-numbering' '--help'"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C nl {option}")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}");
        assert_eq!(result.stdout, "", "{option}");
        assert_eq!(
            result.stderr,
            format!(
                "nl: option '{option}' is ambiguous; possibilities: {choices}\nTry 'nl --help' for more information.\n"
            )
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn prefixes_preserve_information_and_refusal_controls() {
    let mut shell = shell();
    for (prefix, full) in [("--hel", "--help"), ("--v", "--version")] {
        let expected = shell.exec(&format!("nl {full}")).unwrap();
        let result = shell.exec(&format!("nl {prefix}")).unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, expected.stdout);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    for (options, stderr) in [
        ("--unknown", "nl: unrecognized option '--unknown'\n"),
        (
            "--body-numbering-extra=a",
            "nl: unrecognized option '--body-numbering-extra=a'\n",
        ),
        (
            "--body-num",
            "nl: option '--body-numbering' requires an argument\n",
        ),
        (
            "--no-r=x",
            "nl: option '--no-renumber' does not take an argument\n",
        ),
        ("--b=invalid", "nl: invalid numbering style: 'invalid'\n"),
        (
            "--number-w=9007199254740992",
            "nl: invalid number '9007199254740992'\n",
        ),
        (
            "--number-f=invalid",
            "nl: invalid line numbering format: 'invalid'\n",
        ),
    ] {
        let result = shell.exec(&format!("nl {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}");
        assert_eq!(result.stdout, "", "{options}");
        assert_eq!(result.stderr, stderr, "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn prefixes_retain_output_budget() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl --number-w=100",
            ExecOptions {
                stdin: Some("stdin\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
