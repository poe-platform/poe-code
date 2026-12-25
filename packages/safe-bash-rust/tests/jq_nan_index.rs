use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn scalar_nan_index_matches_jq_without_fallback() {
    // Recorded jq 1.7 expectations; the nan regression also matches jq 1.8.2.
    // No reference process runs in tests.
    for (filter, expected) in [
        ("[range(3)] | .[nan]", "null\n"),
        ("[] | .[nan]", "null\n"),
        ("null | .[nan]", "null\n"),
        (
            "[0,1,2] | [.[nan], .[0], .[-1], .[1.5], .[9]]",
            "[null,0,2,1,null]\n",
        ),
        (
            "{} | try .[nan] catch .",
            "\"Cannot index object with number\"\n",
        ),
        (
            "[] | try .[true] catch .",
            "\"Cannot index array with boolean\"\n",
        ),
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
