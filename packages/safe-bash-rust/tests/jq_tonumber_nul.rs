use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn tonumber_nul_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Recorded with jq 1.8.2; no reference process runs in tests.
    for (filter, expected) in [
        (
            r#""123\u0000456" | try tonumber catch ."#,
            "\"string (\\\"123\\\\u0000456\\\") cannot be parsed as a number\"\n",
        ),
        (
            r#""\u0000123" | try tonumber catch ."#,
            "\"string (\\\"\\\\u0000123\\\") cannot be parsed as a number\"\n",
        ),
        (
            r#""123\u0000" | try tonumber catch ."#,
            "\"string (\\\"123\\\\u0000\\\") cannot be parsed as a number\"\n",
        ),
        (
            r#""\u0000" | try tonumber catch ."#,
            "\"string (\\\"\\\\u0000\\\") cannot be parsed as a number\"\n",
        ),
        (
            r#""123456789012345\u0000" | try tonumber catch ."#,
            "\"string (\\\"123456789012345\\\\u0000\\\") cannot be parsed as a number\"\n",
        ),
        (
            r#"["0","123","-12.5","1e3",7] | map(tonumber)"#,
            "[0,123,-12.5,1E+3,7]\n",
        ),
        (r#"["12\u0000","13"] | map(tonumber?)"#, "[13]\n"),
        (r#""123\u0000456" | fromjson"#, "123\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
