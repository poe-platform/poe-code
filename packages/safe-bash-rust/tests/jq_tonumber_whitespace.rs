use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn tonumber_whitespace_matches_jq_1_8_2_without_the_typescript_bridge() {
    // Compact jq 1.8.2 expectations; no native reference process runs in tests.
    for (input, filter, expected) in [
        (
            r#"["1"," 1","1 ","\t1","1\n","+1",".5"]"#,
            r#"map(try tonumber catch "rejected")"#,
            "[1,\"rejected\",\"rejected\",\"rejected\",\"rejected\",1,0.5]\n",
        ),
        (
            r#"["\n1","1\t","\r1","1\r"," ","1 2","1x"]"#,
            r#"map(try tonumber catch "rejected")"#,
            "[\"rejected\",\"rejected\",\"rejected\",\"rejected\",\"rejected\",\"rejected\",\"rejected\"]\n",
        ),
        (r#"[" 1","1 ","\t1","1\n"]"#, "map(fromjson)", "[1,1,1,1]\n"),
        (r#"[" 1","2","3\n",".5"]"#, "map(tonumber?)", "[2,0.5]\n"),
        (
            "[12345678901234567890.125,-12345678901234567890.125]",
            "map(tonumber)",
            "[12345678901234567890.125,-12345678901234567890.125]\n",
        ),
        (
            r#"["12345678901234567890.125","-12345678901234567890.125"]"#,
            "map(tonumber)",
            "[12345678901234567890.125,-12345678901234567890.125]\n",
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
            .exec(&format!("printf '%s' '{input}' | jq -c '{filter}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} | {filter}");
        assert_eq!(result.stderr, "", "{input} | {filter}");
        assert!(!result.used_typescript_bridge, "{input} | {filter}");
    }
}
