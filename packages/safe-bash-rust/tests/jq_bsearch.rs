use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bsearch_rejects_non_arrays_without_fallback() {
    // Recorded jq 1.8.2 error and nearby array/evaluation controls.
    for (filter, expected) in [
        (
            r#""aa" | try ["OK", bsearch(0)] catch ["KO",.]"#,
            r#"["KO","string (\"aa\") cannot be searched from"]"#,
        ),
        (
            r#"[null, false, 1, "", {}] | map(try bsearch(0) catch .)"#,
            r#"["null (null) cannot be searched from","boolean (false) cannot be searched from","number (1) cannot be searched from","string (\"\") cannot be searched from","object ({}) cannot be searched from"]"#,
        ),
        (
            "[1,3,5] | [bsearch((0,1,2,3,4,5,6))]",
            "[-1,0,-2,1,-3,2,-4]",
        ),
        ("[] | bsearch(0)", "-1"),
        (r#""aa" | [bsearch(empty)]"#, "[]"),
        (
            r#""aa" | try bsearch(error("argument error")) catch ."#,
            r#""argument error""#,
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
            .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
