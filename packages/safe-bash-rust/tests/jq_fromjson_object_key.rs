use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fromjson_object_key_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded jq 1.8.2 error and a valid JSON control; no reference process.
    for (input, expected) in [
        (
            "{'a': 123}",
            serde_json::json!(
                "Invalid string literal; expected \", but got ' at line 1, column 5 (while parsing '{'a': 123}')"
            ),
        ),
        (r#"{"a":123}"#, serde_json::json!({"a": 123})),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let input = serde_json::to_string(input).unwrap().replace('\'', "'\\''");
        let result = shell
            .exec(&format!(
                "printf '%s' '{input}' | jq -c 'try fromjson catch .'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
