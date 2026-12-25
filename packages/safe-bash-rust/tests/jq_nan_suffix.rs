use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fromjson_nan_suffix_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded jq 1.8.2 results; no reference process runs in tests.
    for (input, filter, expected) in [
        (
            "NaN1",
            r#"try (fromjson | isnan) catch "invalid""#,
            "\"invalid\"\n",
        ),
        (
            "sNaN1",
            r#"try (fromjson | isnan) catch "invalid""#,
            "\"invalid\"\n",
        ),
        (
            "nan10",
            r#"try (fromjson | isnan) catch "invalid""#,
            "\"invalid\"\n",
        ),
        ("NaN", "fromjson | isnan", "true\n"),
        ("-NaN", "fromjson | isnan", "true\n"),
        ("Infinity", "fromjson | isinfinite", "true\n"),
        ("-12.5", "fromjson", "-12.5\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("printf '%s' '\"{input}\"' | jq -c '{filter}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
