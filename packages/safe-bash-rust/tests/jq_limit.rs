use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn limit_validates_negative_counts_before_evaluating_the_stream() {
    for (filter, expected) in [
        // Recorded jq 1.8.2 error; no reference process runs in tests.
        (
            r#"try limit(-1; error) catch ."#,
            "\"limit doesn't support negative count\"\n",
        ),
        (
            r#"try limit(-0.5; error("stream")) catch ."#,
            "\"limit doesn't support negative count\"\n",
        ),
        (r#"[limit(0; error("stream"))]"#, "[]\n"),
        (r#"[limit(2; (1,2,error("stream")))]"#, "[1,2]\n"),
        // Preserve the native implementation's existing fractional-count validation.
        (
            r#"try limit(1.5; error("stream")) catch ."#,
            "\"limit requires a nonnegative integer\"\n",
        ),
        (
            r#"try limit(error("count"); error("stream")) catch ."#,
            "\"count\"\n",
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
                &format!("jq -c '{filter}' <<<'null'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
