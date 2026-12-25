use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const INPUT: &str = "\n\nX\n\n\n\nY\n\n";
const LARGE_GROUP_OUTPUT: &str =
    "       \n       \n     1\tX\n       \n       \n       \n     2\tY\n       \n";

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
fn large_blank_groups_match_recorded_gnu_bytes() {
    // Recorded GNU coreutils 9.7/9.10 output; no reference executable runs in CI.
    let mut shell = shell();
    for count in [
        "9007199254740991",
        "9007199254740992",
        "9223372036854775807",
        "9223372036854775808",
        "18446744073709551615",
        "18446744073709551616",
        "99999999999999999999999999999999999999999999999999",
        "+9223372036854775808",
    ] {
        for option in [format!("-l {count}"), format!("--join-blank-lines={count}")] {
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C TZ=UTC0 nl -ba {option}"),
                    ExecOptions {
                        stdin: Some(INPUT.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{option}"
            );
            assert_eq!(
                result.stdout.as_bytes(),
                LARGE_GROUP_OUTPUT.as_bytes(),
                "{option}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn blank_group_zero_and_small_counts_keep_numbering() {
    let mut shell = shell();
    for (count, expected) in [
        ("0", "     1\t\n     2\t\n     3\tX\n"),
        ("1", "     1\t\n     2\t\n     3\tX\n"),
        ("2", "       \n     1\t\n     2\tX\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("nl -ba -l{count}"),
                ExecOptions {
                    stdin: Some("\n\nX\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{count}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn invalid_blank_counts_and_width_overflow_still_fail_before_output() {
    let mut shell = shell();
    for option in ['l', 'w'] {
        for count in [
            "",
            "-1",
            "1x",
            "9223372036854775808x",
            "184467440737095516160x",
        ] {
            let result = shell
                .exec_with_options(
                    &format!("nl -ba -{option} '{count}'"),
                    ExecOptions {
                        stdin: Some(INPUT.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, format!("nl: invalid number '{count}'\n"));
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell.exec("nl -w9007199254740992").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "nl: invalid number '9007199254740992'\n");
}

#[test]
fn large_blank_groups_retain_output_budget() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 48,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "nl -ba -l9223372036854775808",
            ExecOptions {
                stdin: Some(INPUT.into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
