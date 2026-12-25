use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn negative_assignment_caught_values_match_jq_without_fallback() {
    // Recorded jq 1.8.2 values, including jq.test:213 and jq.test:217.
    for (filter, input, expected) in [
        (
            "try (.foo[-1] = 0) catch .",
            "null",
            r#""Out of bounds negative array index""#,
        ),
        (
            "try (.foo[-2] = 0) catch .",
            "null",
            r#""Out of bounds negative array index""#,
        ),
        (
            "try (.foo[-2] = 0) catch .",
            r#"{"foo":[1]}"#,
            r#""Out of bounds negative array index""#,
        ),
        (
            "try (.foo[-1] = 0) catch .",
            r#"{"foo":[1]}"#,
            r#"{"foo":[0]}"#,
        ),
        (
            "try (.foo[-2] = 0) catch .",
            r#"{"foo":[1,2]}"#,
            r#"{"foo":[0,2]}"#,
        ),
        ("try (.foo[0] = 0) catch .", "null", r#"{"foo":[0]}"#),
        (
            r#"try setpath(["foo",-1];0) catch ."#,
            "null",
            r#""Out of bounds negative array index""#,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(
            result.stdout,
            format!("{expected}\n"),
            "{filter} on {input}"
        );
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
