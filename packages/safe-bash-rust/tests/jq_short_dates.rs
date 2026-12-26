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
        (
            r#"strflocaltime("%Y-%m-%dT%H:%M:%SZ")"#,
            "[2024,2,15]",
            "\"2024-03-15T00:00:00Z\"\n",
        ),
        ("mktime", "[1970,0,1,0,0,0,4,0]", "0\n"),
        (
            r#"strftime("%Y-%m-%dT%H:%M:%SZ")"#,
            "[1970,0,1,0,0,0,4,0]",
            "\"1970-01-01T00:00:00Z\"\n",
        ),
        (
            r#"strflocaltime("%Y-%m-%dT%H:%M:%SZ")"#,
            "[1970,0,1,0,0,0,4,0]",
            "\"1970-01-01T00:00:00Z\"\n",
        ),
        ("mktime", r#"[1970,0,1,0,0,0,4,0,"ignored"]"#, "0\n"),
        (
            r#"strftime("%Y")"#,
            r#"[1970,0,1,0,0,0,4,0,"ignored"]"#,
            "\"1970\"\n",
        ),
        (
            r#"strflocaltime("%Y")"#,
            r#"[1970,0,1,0,0,0,4,0,"ignored"]"#,
            "\"1970\"\n",
        ),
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

#[test]
fn invalid_date_members_match_recorded_jq_1_8_2_without_fallback() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded jq 1.8.2 errors for ["x",0,1,0,0,0,0,0].
    for (filter, expected) in [
        (
            "try mktime catch .",
            "\"mktime requires parsed datetime inputs\"\n",
        ),
        (
            r#"try strftime("%Y") catch ."#,
            "\"strftime/1 requires parsed datetime inputs\"\n",
        ),
        (
            r#"try strflocaltime("%Y") catch ."#,
            "\"strflocaltime/1 requires parsed datetime inputs\"\n",
        ),
    ] {
        for index in 0..8 {
            for invalid in [r#""x""#, "null", "true", "[]", "{}"] {
                let mut members = ["1970", "0", "1", "0", "0", "0", "0", "0"];
                members[index] = invalid;
                let input = format!("[{}]", members.join(","));
                let result = shell
                    .exec_with_options(
                        &format!("jq -c '{filter}'"),
                        ExecOptions {
                            stdin: Some(input.clone().into()),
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
    }
}
