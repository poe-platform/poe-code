use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dotted_iteration_matches_recorded_jq_1_8_2() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // jq 1.8.2 jq.test:200 plus comma, ordinary and optional iteration controls.
    for (filter, input, expected, exit_code) in [
        (
            r#"[try error("first") catch ., "after"]"#,
            "null",
            "[\"first\",\"after\"]\n",
            0,
        ),
        (r#"[try 1 catch "unused", 2]"#, "null", "[1,2]\n", 0),
        (
            r#"[try error("first") catch (., "handled"), "after"]"#,
            "null",
            "[\"first\",\"handled\",\"after\"]\n",
            0,
        ),
        (
            "map(try .a[] catch ., try .a.[] catch ., .a[]?, .a.[]?)",
            r#"[{"a":[1,2]},{"a":123}]"#,
            "[1,2,1,2,1,2,1,2,\"Cannot iterate over number (123)\",\"Cannot iterate over number (123)\"]\n",
            0,
        ),
        (".a[]", r#"{"a":[1,2]}"#, "1\n2\n", 0),
        (".a.[]", r#"{"a":[1,2]}"#, "1\n2\n", 0),
        (".a.[]", r#"{"a":{"x":1,"y":2}}"#, "1\n2\n", 0),
        (".a[]?", r#"{"a":123}"#, "", 0),
        (".a.[]?", r#"{"a":123}"#, "", 0),
        (".a[]", r#"{"a":123}"#, "", 5),
        (".a.[]", r#"{"a":123}"#, "", 5),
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
        assert_eq!(
            result.exit_code, exit_code,
            "{input} | {filter}: {result:?}"
        );
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        if exit_code == 0 {
            assert_eq!(result.stderr, "", "{input} | {filter}");
        } else {
            assert!(
                result.stderr.contains("Cannot iterate over number (123)"),
                "{result:?}"
            );
        }
        assert!(!result.used_typescript_bridge);
    }
}
