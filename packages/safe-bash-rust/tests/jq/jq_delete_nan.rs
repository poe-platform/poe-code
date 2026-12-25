use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_delete_nan_array_indexes() {
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (filter, expected) in [
        ("del(.[nan])", "[1,2,3]\n"),
        ("del(.[nan], .[nan])", "[1,2,3]\n"),
        ("del(.[nan], .[0], .[nan])", "[2,3]\n"),
        ("del(.[1], .[nan], .[1])", "[1,3]\n"),
        ("del(.[-1], .[nan], .[0])", "[2]\n"),
        ("del(.[1])", "[1,3]\n"),
        (".[nan] |= empty", "[1,2,3]\n"),
        ("[.] | del(.[0][nan])", "[[1,2,3]]\n"),
        ("del(.[nan].missing)", "[1,2,3]\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '[1,2,3]' | jq -c '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge);
    }
}
