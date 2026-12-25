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
fn repeated_delimiters_match_recorded_gnu_bytes() {
    // Recorded with GNU coreutils 9.7 and 9.10; no reference binary runs in CI.
    let input = "abcabcabc\nxbcxbcxbc\nxycxyc\nx:\nhead\n";
    let mut shell = shell();
    for (value, expected) in [
        (
            "x",
            "     1\tabcabcabc\n\n     1\txycxyc\n     2\tx:\n     3\thead\n",
        ),
        (
            "xy",
            "     1\tabcabcabc\n     2\txbcxbcxbc\n\n     1\tx:\n     2\thead\n",
        ),
    ] {
        for options in [
            format!("-d abc -d {value}"),
            format!("-dabc -d{value}"),
            format!("--section-delimiter=abc --section-delimiter={value}"),
            format!("--section-delimiter abc --section-delimiter {value}"),
        ] {
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C TZ=UTC0 nl -ba -ha -fa {options}"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}");
            assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{options}");
            assert_eq!(result.stderr, "", "{options}");
            assert!(!result.used_typescript_bridge, "{options}");
        }
    }
}

#[test]
fn delimiter_updates_preserve_section_and_option_controls() {
    let mut shell = shell();
    for (options, delimiter) in [
        ("", "\\:"),
        ("-d x", "x:"),
        ("-d xy -d z", "zy"),
        ("-d abc -d xy -d z", "zyc"),
        ("-d abc -d wxyz", "wxyz"),
        ("-d '' -d x", "x"),
        ("-d '' -d xy", "xy"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C nl -ba -ha -fa {options}"),
                ExecOptions {
                    stdin: Some(format!(
                        "A\n{delimiter}\nB\n{delimiter}{delimiter}\nC\n{delimiter}{delimiter}{delimiter}\nD\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}");
        assert_eq!(
            result.stdout, "     1\tA\n\n     1\tB\n\n     1\tC\n\n     1\tD\n",
            "{options}"
        );
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
    let result = shell
        .exec_with_options(
            "nl -ba -d abc -d ''",
            ExecOptions {
                stdin: Some("abc\n\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "     1\tabc\n     2\t\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let result = shell.exec("nl -d abc -d").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "nl: option requires an argument -- 'd'\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn repeated_delimiters_retain_output_budget() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl -d abc -d x -w100",
            ExecOptions {
                stdin: Some("A\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
