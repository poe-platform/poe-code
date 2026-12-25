use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn short_dates_match_recorded_jq_1_8_2_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded jq 1.8.2 jq.test:1851 and jq.test:1855.
    for (filter, input, expected) in [
        (
            r#"strftime("%Y-%m-%dT%H:%M:%SZ")"#,
            "[2024,2,15]",
            "\"2024-03-15T00:00:00Z\"\n",
        ),
        ("mktime", "[2024,8,21]", "1726876800\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge);
    }
}
