use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn trim_matches_jq_unicode_whitespace_without_the_typescript_bridge() {
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (input, expected) in [
        (
            r#""\u0085\u00a0\u2000abc\u2000\u00a0\u0085""#,
            "\"abc\"\n\"abc\u{2000}\u{a0}\u{85}\"\n\"\u{85}\u{a0}\u{2000}abc\"\n",
        ),
        (
            r#""\ufeff\u0085abc\u0085\ufeff""#,
            "\"\u{feff}\u{85}abc\u{85}\u{feff}\"\n\"\u{feff}\u{85}abc\u{85}\u{feff}\"\n\"\u{feff}\u{85}abc\u{85}\u{feff}\"\n",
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
                &format!("printf %s '{input}' | jq -c 'trim, ltrim, rtrim'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}

#[test]
fn trim_family_matches_recorded_jq_errors_and_string_results() {
    // Recorded jq 1.8.2 expectations, including jq.test:1575.
    for input in ["123", "null", "false", "[]", "{}", r#""  hello  ""#] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!(
                    "jq -c 'try trim catch ., try ltrim catch ., try rtrim catch .' <<<'{input}'"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        let expected = if input.starts_with('"') {
            "\"hello\"\n\"hello  \"\n\"  hello\"\n".to_string()
        } else {
            "\"trim input must be a string\"\n".repeat(3)
        };
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
